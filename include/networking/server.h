#pragma once
#include "commands/command_handler.h"
#include <memory>
#include <csignal>

namespace myredis {
struct ClientState {
    // Declared first so the private store outlives its command handler.
    std::unique_ptr<Database> isolated;
    CommandHandler handler;
    std::string input, output;
    size_t sent = 0;
    bool authenticated = false, closing = false, dropped = false;
    ClientState(Database& shared, PubSubManager& bus, socket_t fd, bool sandbox)
        : isolated(sandbox ? std::make_unique<Database>() : nullptr),
          handler(isolated ? *isolated : shared, bus, fd) {}
};

class Server {
  public:
    Server(std::string host, int port, Database& db, bool sandbox = false, int interval = 0);
    ~Server();
    bool start(const volatile std::sig_atomic_t& stopping);
    void set_password(std::string value) { password_ = std::move(value); }
    auto start_time() const { return start_time_; }
    size_t client_count() const { return clients_.size(); }
    int port() const { return port_; }
    int interval() const { return interval_; }
    const std::string& host() const { return host_; }
    bool sandbox() const { return sandbox_; }
    uint64_t processed() const { return processed_; }

  private:
    std::string host_, password_;
    int port_;
    Database& db_;
    bool sandbox_;
    int interval_;
    socket_t listener_ = INVALID_SOCKET_VAL;
    PubSubManager pubsub_;
    uint64_t processed_ = 0;
    std::chrono::steady_clock::time_point start_time_;
    std::unordered_map<socket_t, ClientState> clients_;
    void accept_client();
    bool receive(socket_t fd, ClientState& client);
    bool flush(socket_t fd, ClientState& client);
    bool enqueue(socket_t fd, const std::string& data);
};
} // namespace myredis
