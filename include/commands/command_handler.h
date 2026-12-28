#pragma once
#include "database/database.h"
#include "parser/parser.h"
#include "pubsub/pubsub.h"

namespace myredis {
class Server;

// One handler per connection. Results are encoded RESP2 frames, including
// nested arrays, so arbitrary user bytes never pass through a display parser.
class CommandHandler {
  public:
    CommandHandler(Database& db, PubSubManager& pubsub, socket_t fd)
        : db_(db), pubsub_(pubsub), fd_(fd) {}
    CommandHandler(const CommandHandler&) = delete;
    CommandHandler& operator=(const CommandHandler&) = delete;
    ~CommandHandler() { clear_watches(); }
    void set_server(Server* server) { server_ = server; }
    std::string execute(const Command& cmd);
    bool in_transaction() const { return multi_; }
    bool in_subscription_mode() const { return pubsub_.is_subscribed(fd_); }

  private:
    Database& db_;
    PubSubManager& pubsub_;
    socket_t fd_;
    Server* server_ = nullptr;
    bool multi_ = false, aborted_ = false;
    size_t queued_bytes_ = 0;
    std::vector<Command> queue_;
    std::unordered_map<std::string, uint64_t> watched_;
    void clear_watches();
    std::string finish(bool discard);
    std::string run(const Command& cmd);
    std::string info();
};
} // namespace myredis
