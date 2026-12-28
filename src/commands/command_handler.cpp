#include "commands/command_handler.h"
#include "networking/server.h"
#include "persistence/persistence.h"
#include "resp/resp.h"
#include <algorithm>
#include <charconv>
#include <cctype>
#include <sstream>

namespace myredis {
namespace {
const auto ok = Resp::simple_string("OK");
const auto wrong_type =
    Resp::error("WRONGTYPE Operation against a key holding the wrong kind of value");
const auto bad_integer = Resp::error("ERR value is not an integer or out of range");
struct Arity {
    size_t min, max;
};
const std::unordered_map<std::string, Arity> commands = {{"PING", {0, 1}},
                                                         {"ECHO", {1, 1}},
                                                         {"GET", {1, 1}},
                                                         {"SET", {2, 4}},
                                                         {"TYPE", {1, 1}},
                                                         {"DEL", {1, 4096}},
                                                         {"EXISTS", {1, 4096}},
                                                         {"KEYS", {0, 1}},
                                                         {"DBSIZE", {0, 0}},
                                                         {"FLUSHDB", {0, 0}},
                                                         {"TTL", {1, 1}},
                                                         {"EXPIRE", {2, 2}},
                                                         {"PERSIST", {1, 1}},
                                                         {"INCR", {1, 1}},
                                                         {"DECR", {1, 1}},
                                                         {"INCRBY", {2, 2}},
                                                         {"LPUSH", {2, 4096}},
                                                         {"RPUSH", {2, 4096}},
                                                         {"LPOP", {1, 1}},
                                                         {"RPOP", {1, 1}},
                                                         {"LRANGE", {3, 3}},
                                                         {"LLEN", {1, 1}},
                                                         {"LINDEX", {2, 2}},
                                                         {"MULTI", {0, 0}},
                                                         {"EXEC", {0, 0}},
                                                         {"DISCARD", {0, 0}},
                                                         {"WATCH", {1, 256}},
                                                         {"UNWATCH", {0, 0}},
                                                         {"PUBLISH", {2, 2}},
                                                         {"SUBSCRIBE", {1, 4096}},
                                                         {"UNSUBSCRIBE", {0, 4096}},
                                                         {"INFO", {0, 1}},
                                                         {"SAVE", {0, 0}},
                                                         {"CONFIG", {1, 3}}};
std::string upper(std::string value) {
    for (char& c : value)
        c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
    return value;
}
template <typename T> bool number(const std::string& text, T& value) {
    auto end = text.data() + text.size();
    auto parsed = std::from_chars(text.data(), end, value);
    return parsed.ec == std::errc{} && parsed.ptr == end;
}
std::string bulk(const std::optional<std::string>& value) {
    return value ? Resp::bulk_string(*value) : Resp::null_bulk_string();
}
std::string strings(std::vector<std::string> values) {
    for (auto& v : values)
        v = Resp::bulk_string(v);
    return Resp::array(values);
}
} // namespace

void CommandHandler::clear_watches() {
    for (const auto& w : watched_)
        db_.unwatch(w.first);
    watched_.clear();
}

std::string CommandHandler::finish(bool discard) {
    bool conflict = false;
    for (const auto& [key, revision] : watched_) {
        if (db_.changed(key, revision)) {
            conflict = true;
            break;
        }
    }
    clear_watches();
    multi_ = false;
    queued_bytes_ = 0;
    std::vector<Command> pending;
    pending.swap(queue_);
    if (discard)
        return ok;
    if (aborted_)
        return Resp::error("EXECABORT Transaction discarded because of previous errors.");
    if (conflict)
        return Resp::null_array();
    std::vector<std::string> replies;
    size_t size = 0;
    for (const auto& command : pending) {
        auto reply = run(command);
        size += reply.size();
        if (size <= 8 * 1024 * 1024)
            replies.push_back(std::move(reply));
    }
    if (size > 8 * 1024 * 1024)
        return Resp::error("ERR transaction ran but reply exceeded output limit");
    return Resp::array(replies);
}

std::string CommandHandler::execute(const Command& cmd) {
    const auto& name = cmd.name;
    const auto& args = cmd.args;
    auto reject = [&](const std::string& message) {
        if (multi_)
            aborted_ = true;
        return Resp::error("ERR " + message);
    };
    const auto it = commands.find(name);
    if (it == commands.end())
        return reject("unknown command '" + name.substr(0, 64) + "'");
    if (args.size() < it->second.min || args.size() > it->second.max)
        return reject("wrong number of arguments for '" + name + "' command");
    if (in_subscription_mode() && name != "SUBSCRIBE" && name != "UNSUBSCRIBE" && name != "PING")
        return reject("only SUBSCRIBE, UNSUBSCRIBE, PING and QUIT allowed while subscribed");
    if (server_ && server_->sandbox() &&
        (name == "SAVE" || name == "SUBSCRIBE" || name == "UNSUBSCRIBE" || name == "PUBLISH" ||
         name == "CONFIG"))
        return reject("disabled in sandbox");

    if (name == "MULTI") {
        if (multi_)
            return Resp::error("ERR MULTI calls can not be nested");
        multi_ = true;
        aborted_ = false;
        return ok;
    }
    if (name == "EXEC" || name == "DISCARD") {
        if (!multi_)
            return reject(name + " without MULTI");
        return finish(name == "DISCARD");
    }
    if (name == "WATCH") {
        if (multi_)
            return Resp::error("ERR WATCH inside MULTI is not allowed");
        size_t total = 0;
        for (const auto& entry : watched_)
            total += entry.first.size();
        for (const auto& key : args)
            total += key.size();
        if (watched_.size() + args.size() > 256 || total > 1024 * 1024)
            return reject("watch limit reached");
        for (const auto& key : args)
            if (!watched_.count(key))
                watched_.emplace(key, db_.watch(key));
        return ok;
    }
    if (multi_) {
        if (name == "SUBSCRIBE" || name == "UNSUBSCRIBE")
            return reject("cannot subscribe inside MULTI");
        size_t cost = name.size() + args.size() * sizeof(std::string);
        for (const auto& arg : args)
            cost += arg.size();
        if (queue_.size() >= 256 || cost + queued_bytes_ > 1024 * 1024)
            return reject("transaction limit reached");
        queue_.push_back(cmd);
        queued_bytes_ += cost;
        return Resp::simple_string("QUEUED");
    }
    return run(cmd);
}

std::string CommandHandler::run(const Command& cmd) {
    const auto& n = cmd.name;
    const auto& a = cmd.args;
    if (n == "UNWATCH") {
        clear_watches();
        return ok;
    }
    if (n == "PING" && in_subscription_mode())
        return strings({"pong", a.empty() ? "" : a[0]});
    if (n == "PING" || n == "ECHO")
        return a.empty() ? Resp::simple_string("PONG") : Resp::bulk_string(a[0]);
    if (n == "DBSIZE")
        return Resp::integer(db_.dbsize());
    if (n == "FLUSHDB") {
        db_.flushdb();
        return ok;
    }
    if (n == "SAVE")
        return Persistence::save("dump.mrdb", db_) ? ok : Resp::error("ERR snapshot failed");
    if (n == "INFO")
        return info();
    if (n == "CONFIG") {
        if (a.size() != 2 || upper(a[0]) != "GET")
            return Resp::error("ERR only CONFIG GET is supported");
        if (!server_)
            return Resp::empty_array();
        if (a[1] == "port")
            return strings({"port", std::to_string(server_->port())});
        if (a[1] == "bind")
            return strings({"bind", server_->host()});
        if (a[1] == "save")
            return strings({"save", std::to_string(server_->interval())});
        return Resp::empty_array();
    }
    if (n == "KEYS") {
        auto keys = db_.keys();
        if (!a.empty() && a[0] != "*") {
            const auto star = a[0].find('*');
            if (star != std::string::npos && star + 1 != a[0].size())
                return Resp::error("ERR use a literal key or a trailing *");
            const auto prefix = a[0].substr(0, star);
            keys.erase(std::remove_if(keys.begin(), keys.end(),
                                      [&](const auto& k) {
                                          return star == std::string::npos
                                                     ? k != prefix
                                                     : k.compare(0, prefix.size(), prefix) != 0;
                                      }),
                       keys.end());
        }
        std::sort(keys.begin(), keys.end());
        return strings(std::move(keys));
    }
    if (n == "SUBSCRIBE" || n == "UNSUBSCRIBE") {
        bool sub = n == "SUBSCRIBE";
        auto results = sub ? pubsub_.subscribe(fd_, a) : pubsub_.unsubscribe(fd_, a);
        std::string out;
        for (const auto& [channel, count] : results)
            out += Resp::array({Resp::bulk_string(sub ? "subscribe" : "unsubscribe"),
                                Resp::bulk_string(channel), Resp::integer(count)});
        return out;
    }

    const auto& key = a[0];
    if (n == "PUBLISH")
        return Resp::integer(pubsub_.publish(key, a[1]));
    if (n == "DEL")
        return Resp::integer(db_.del(a));
    if (n == "EXISTS")
        return Resp::integer(db_.exists(a));
    if (n == "SET") {
        int seconds = 0;
        if (a.size() != 2) {
            if (a.size() != 4 || upper(a[2]) != "EX")
                return Resp::error("ERR syntax error");
            if (!number(a[3], seconds))
                return bad_integer;
            if (seconds <= 0)
                return Resp::error("ERR invalid expire time in 'SET' command");
        }
        db_.set(key, a[1], seconds);
        return ok;
    }
    if (n == "TTL")
        return Resp::integer(db_.ttl(key));
    if (n == "PERSIST")
        return Resp::integer(db_.persist(key));
    if (n == "EXPIRE") {
        int seconds;
        if (!number(a[1], seconds))
            return bad_integer;
        return Resp::integer(seconds <= 0 ? db_.del({key}) : db_.expire(key, seconds));
    }
    const auto type = db_.type(key);
    if (n == "TYPE")
        return Resp::simple_string(type == KeyType::LIST     ? "list"
                                   : type == KeyType::STRING ? "string"
                                                             : "none");
    if (n == "GET")
        return type == KeyType::LIST ? wrong_type : bulk(db_.get(key));
    if (n == "INCR" || n == "DECR" || n == "INCRBY") {
        int64_t delta = n == "DECR" ? -1 : 1;
        if (n == "INCRBY" && !number(a[1], delta))
            return bad_integer;
        if (type == KeyType::LIST)
            return wrong_type;
        auto value = db_.increment(key, delta);
        return value ? Resp::integer(*value) : bad_integer;
    }
    if (type == KeyType::STRING)
        return wrong_type;
    if (n == "LPUSH" || n == "RPUSH") {
        std::vector<std::string> items(a.begin() + 1, a.end());
        return Resp::integer(n == "LPUSH" ? db_.lpush(key, items) : db_.rpush(key, items));
    }
    if (n == "LLEN")
        return Resp::integer(db_.llen(key));
    if (n == "LPOP")
        return bulk(db_.lpop(key));
    if (n == "RPOP")
        return bulk(db_.rpop(key));
    int first, last;
    if (!number(a[1], first))
        return bad_integer;
    if (n == "LINDEX")
        return bulk(db_.lindex(key, first));
    if (!number(a[2], last))
        return bad_integer;
    return strings(db_.lrange(key, first, last));
}

std::string CommandHandler::info() {
    std::ostringstream out;
    out << "# Server\r\nmyredis_version:2.0.0\r\n";
    if (server_) {
        auto elapsed = std::chrono::steady_clock::now() - server_->start_time();
        out << "tcp_port:" << server_->port() << "\r\nuptime_in_seconds:"
            << std::chrono::duration_cast<std::chrono::seconds>(elapsed).count()
            << "\r\nconnected_clients:" << server_->client_count()
            << "\r\ntotal_commands_processed:" << server_->processed() << "\r\n";
    }
    out << "# Keyspace\r\ndb0:keys=" << db_.dbsize() << "\r\n";
    return Resp::bulk_string(out.str());
}
} // namespace myredis
