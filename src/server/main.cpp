#include "networking/server.h"
#include "config/config.h"
#include "persistence/persistence.h"
#include <charconv>
#include <cstdlib>
#include <filesystem>
#include <iostream>

namespace {
volatile std::sig_atomic_t stopping = 0;
void stop(int) {
    stopping = 1;
}

int parse_int(const std::string& s) {
    int n;
    auto end = s.data() + s.size();
    auto result = std::from_chars(s.data(), end, n);
    return result.ec == std::errc{} && result.ptr == end ? n : -1;
}

int run(int argc, char** argv) {
    myredis::Config config;
    bool sandbox = false;
    std::string override_port;
    for (int i = 1; i < argc; ++i) {
        std::string arg = argv[i];
        if (arg == "--sandbox")
            sandbox = true;
        else if (arg == "--config") {
            if (++i >= argc || !config.load_file(argv[i])) {
                std::cerr << "Cannot read configuration\n";
                return 1;
            }
        } else if (arg == "--help") {
            std::cout << "myredis-server [port] [--config path] [--sandbox]\n";
            return 0;
        } else if (!override_port.empty() || arg.empty())
            return 1;
        else
            override_port = arg;
    }
    auto port = parse_int(override_port.empty() ? config.get("port") : override_port);
    auto interval = sandbox ? 0 : parse_int(config.get("save"));
    auto host = sandbox ? "127.0.0.1" : config.bind_addr();
    auto password = config.password();
    if (const auto* env = std::getenv("MYREDIS_PASSWORD")) {
        if (!*env) {
            std::cerr << "Empty MYREDIS_PASSWORD\n";
            return 1;
        }
        password = env;
    }
    if (port < 1 || port > 65535 || interval < 0) {
        std::cerr << "Invalid port or save interval\n";
        return 1;
    }
    if (host != "127.0.0.1" && password.empty()) {
        std::cerr << "Set MYREDIS_PASSWORD for a non-loopback bind\n";
        return 1;
    }
    std::signal(SIGINT, stop);
    std::signal(SIGTERM, stop);
    myredis::Database db;
    if (!sandbox && std::filesystem::exists("dump.mrdb") &&
        !myredis::Persistence::load("dump.mrdb", db)) {
        std::cerr << "Refusing to overwrite unreadable snapshot\n";
        return 1;
    }
    myredis::Server server(host, port, db, sandbox, interval);
    server.set_password(password);
    if (!sandbox)
        db.start_expiry_thread();
    if (!server.start(stopping)) {
        std::cerr << "Server failed on " << host << ":" << port << " "
                  << myredis::platform::last_error() << "\n";
        return 1;
    }
    db.stop_expiry_thread();
    if (interval && !myredis::Persistence::save("dump.mrdb", db))
        return 1;
    return 0;
}
} // namespace

int main(int argc, char** argv) {
    if (!myredis::platform::init())
        return 1;
    int result = 1;
    try {
        result = run(argc, argv);
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
    }
    myredis::platform::cleanup();
    return result;
}
