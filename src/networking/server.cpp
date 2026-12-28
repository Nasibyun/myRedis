#include "networking/server.h"
#include "persistence/persistence.h"
#include "resp/resp.h"
#include <algorithm>
#include <iostream>
#ifndef _WIN32
#include <fcntl.h>
#endif

namespace myredis {
namespace {
bool nonblocking(socket_t fd) {
#ifdef _WIN32
    u_long mode = 1;
    return ioctlsocket(fd, FIONBIO, &mode) == 0;
#else
    int flags = fcntl(fd, F_GETFL, 0);
    return flags >= 0 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0;
#endif
}
bool retryable() {
#ifdef _WIN32
    auto err = WSAGetLastError();
    return err == WSAEWOULDBLOCK || err == WSAEINTR;
#else
    return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR;
#endif
}
bool fits_select(socket_t fd) {
#ifdef _WIN32
    return platform::is_valid(fd);
#else
    return fd >= 0 && fd < FD_SETSIZE;
#endif
}
} // namespace

Server::Server(std::string host, int port, Database& db, bool sandbox, int interval)
    : host_(std::move(host)), port_(port), db_(db), sandbox_(sandbox), interval_(interval) {
    pubsub_.set_sender([this](socket_t fd, const std::string& data) { return enqueue(fd, data); });
}

Server::~Server() {
    for (const auto& entry : clients_)
        platform::close_socket(entry.first);
    if (platform::is_valid(listener_))
        platform::close_socket(listener_);
}

bool Server::start(const volatile std::sig_atomic_t& stopping) {
    listener_ = socket(AF_INET, SOCK_STREAM, 0);
    if (!fits_select(listener_) || !nonblocking(listener_))
        return false;
    int opt = 1;
#ifndef _WIN32
    setsockopt(listener_, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof opt);
#else
    setsockopt(listener_, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<const char*>(&opt),
               sizeof opt);
#endif
    sockaddr_in addr{};
    addr.sin_family = AF_INET;
    addr.sin_port = htons(static_cast<uint16_t>(port_));
    if (inet_pton(AF_INET, host_.c_str(), &addr.sin_addr) != 1 ||
        bind(listener_, reinterpret_cast<sockaddr*>(&addr), sizeof addr) != 0 ||
        listen(listener_, 128) != 0)
        return false;
    std::cout << "MyRedis 2.0.0 listening on " << host_ << ":" << port_
              << (sandbox_ ? " (isolated sessions)" : "") << std::endl;
    start_time_ = std::chrono::steady_clock::now();
    auto next_save = start_time_ + std::chrono::seconds(interval_);
    while (!stopping) {
        if (interval_ && std::chrono::steady_clock::now() >= next_save) {
            if (!Persistence::save("dump.mrdb", db_))
                std::cerr << "Scheduled snapshot failed\n";
            next_save = std::chrono::steady_clock::now() + std::chrono::seconds(interval_);
        }
        fd_set reads, writes;
        FD_ZERO(&reads);
        FD_ZERO(&writes);
        FD_SET(listener_, &reads);
        socket_t highest = listener_;
        for (const auto& [fd, c] : clients_) {
            if (!c.closing && c.output.size() - c.sent < 256 * 1024)
                FD_SET(fd, &reads);
            if (c.sent < c.output.size())
                FD_SET(fd, &writes);
            highest = std::max(highest, fd);
        }
        timeval timeout{0, 100000};
        int ready = select(static_cast<int>(highest + 1), &reads, &writes, nullptr, &timeout);
        if (ready < 0) {
            if (retryable() || stopping)
                continue;
            return false;
        }
        if (!ready)
            continue;
        for (auto& [fd, c] : clients_) {
            if (FD_ISSET(fd, &writes) && !flush(fd, c))
                c.dropped = true;
            if (!c.dropped && FD_ISSET(fd, &reads) && !receive(fd, c))
                c.dropped = true;
        }
        for (auto it = clients_.begin(); it != clients_.end();) {
            auto& c = it->second;
            if (c.dropped || (c.closing && c.output.empty())) {
                pubsub_.client_disconnected(it->first);
                platform::close_socket(it->first);
                it = clients_.erase(it);
            } else
                ++it;
        }
        if (FD_ISSET(listener_, &reads))
            accept_client();
    }
    return true;
}

void Server::accept_client() {
    auto fd = accept(listener_, nullptr, nullptr);
    if (!platform::is_valid(fd))
        return;
    if (!fits_select(fd) || clients_.size() + 1 >= FD_SETSIZE || !nonblocking(fd)) {
        platform::close_socket(fd);
        return;
    }
    auto it = clients_.try_emplace(fd, db_, pubsub_, fd, sandbox_).first;
    it->second.handler.set_server(this);
}

bool Server::enqueue(socket_t fd, const std::string& data) {
    auto& c = clients_.at(fd);
    if (c.dropped || c.closing)
        return false;
    if (c.output.size() - c.sent + data.size() > 8 * 1024 * 1024) {
        c.dropped = true;
        return false;
    }
    if (c.sent >= 65536) {
        c.output.erase(0, c.sent);
        c.sent = 0;
    }
    c.output += data;
    return true;
}

bool Server::flush(socket_t fd, ClientState& c) {
    auto bytes = platform::socket_write(fd, c.output.data() + c.sent, c.output.size() - c.sent);
    if (bytes < 0)
        return retryable();
    if (!bytes)
        return false;
    c.sent += static_cast<size_t>(bytes);
    if (c.sent == c.output.size()) {
        c.output.clear();
        c.sent = 0;
    }
    return true;
}

bool Server::receive(socket_t fd, ClientState& c) {
    char buffer[8192];
    auto bytes = platform::socket_read(fd, buffer, sizeof buffer);
    if (bytes < 0)
        return retryable();
    if (!bytes) {
        c.closing = true;
        return true;
    }
    c.input.append(buffer, static_cast<size_t>(bytes));
    if (c.input.size() > 2 * 1024 * 1024)
        return false;
    while (!c.input.empty()) {
        auto parsed = Resp::parse_command(c.input);
        if (parsed.protocol_error) {
            enqueue(fd, Resp::error("ERR Protocol error"));
            c.closing = true;
            break;
        }
        if (!parsed.bytes_consumed)
            break;
        c.input.erase(0, parsed.bytes_consumed);
        if (!parsed.ok)
            continue;
        auto& cmd = parsed.command;
        ++processed_;
        if (cmd.name == "QUIT") {
            enqueue(fd, Resp::simple_string("OK"));
            c.closing = true;
            break;
        }
        std::string reply;
        if (cmd.name == "AUTH") {
            c.authenticated =
                !password_.empty() && cmd.args.size() == 1 && cmd.args[0] == password_;
            reply =
                c.authenticated ? Resp::simple_string("OK") : Resp::error("ERR invalid password");
        } else if (!password_.empty() && !c.authenticated) {
            reply = Resp::error("NOAUTH Authentication required.");
        } else {
            reply = c.handler.execute(cmd);
        }
        if (!enqueue(fd, reply))
            return false;
    }
    return true;
}
} // namespace myredis
