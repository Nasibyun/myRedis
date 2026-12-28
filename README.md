# myRedis

A Redis-inspired in-memory database written in C++17. Try the browser playground, inspect the RESP2 frames behind a command, or connect two TCP clients to the same database and test optimistic locking.

[![Build and test](https://github.com/Nasibyun/myRedis/actions/workflows/ci.yml/badge.svg)](https://github.com/Nasibyun/myRedis/actions/workflows/ci.yml)
[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Nasibyun/myRedis)

The deploy button uses the default branch of **Nasibyun/myRedis**. Publish this version there first. See the [Windows and Render walkthrough](DEPLOY.md) for a safe branch update, hosting, and a private database with a persistent volume.

## Try it in a browser

With Docker Desktop or Docker Engine and Compose v2, run this in the project root.

```sh
docker compose up --build
```

Open [localhost:8080](http://localhost:8080). Choose **Transaction**, expand the new `events` list, then select **View protocol**. Each result comes from the compiled engine. The time in the console measures the gateway's TCP round trip for the command batch, excluding the browser request and key refresh.

Enter runs a command. Shift + Enter adds a line. Run the entire block together.

```text
MULTI
SET cart:42 open EX 90
RPUSH items:42 keyboard cable
INCR orders
EXEC
```

Each session has its own temporary database. Resetting, losing the server process, or leaving it idle for 20 minutes drops that session. Use sample data only.

## Build from source

Install a C++17 compiler and CMake 3.20+. Node.js 24 runs the optional playground without npm dependencies. Python 3.10+ enables integration tests and the benchmark. Configure CMake after installing these tools.

```sh
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release --parallel 4
ctest --test-dir build -C Release --output-on-failure
node web/server.mjs
```

The last command starts its own isolated C++ process. To use a **shared** database instead, run the following executables in separate terminals.

| Platform | Terminal 1 | Terminal 2 |
|---|---|---|
| Linux / macOS | `./build/myredis-server` | `./build/myredis-cli` |
| Windows, Visual Studio generator | `.\build\Release\myredis-server.exe` | `.\build\Release\myredis-cli.exe` |

The default address is `127.0.0.1:6399`. Supply a different port as the server's positional argument. The CLI accepts host then port. A RESP2 client such as `redis-cli -h 127.0.0.1 -p 6399` can also send the supported commands. Use a client with asynchronous message support for Pub/Sub.

## What the engine supports

| Area | Commands and semantics |
|---|---|
| Strings | `SET key value [EX seconds]`, `GET`, `ECHO`, `TYPE` |
| Signed 64-bit counters | `INCR`, `DECR`, `INCRBY`. Updates preserve expiry and reject overflow. |
| Keys | `EXISTS`, `DEL`, `DBSIZE`, `KEYS` with a literal key, a trailing wildcard or `*` |
| Expiry | `EXPIRE`, `PERSIST`, `TTL`. A TTL of −1 means permanent and −2 means missing. |
| Lists | `LPUSH`, `RPUSH`, `LPOP`, `RPOP`, `LLEN`, `LRANGE`, `LINDEX` |
| Transactions | `MULTI`, `EXEC`, `DISCARD`, `WATCH`, `UNWATCH` |
| Messaging | `SUBSCRIBE`, `UNSUBSCRIBE`, `PUBLISH` on the shared server |
| Server | `PING`, `QUIT`, `AUTH`, `SAVE`, `INFO`, `CONFIG GET port\|bind\|save`, `FLUSHDB` |

The browser allows the data commands, transactions, and PING. It blocks admin, authentication and messaging commands. A web session is limited to 128 write commands that can add data and 32 KiB of cumulative encoded writes, including the seed. Each run accepts up to 12 lines. The server allows 48 simultaneous web sessions per instance. The limits are for a small portfolio demo.

### A transaction you can test with two clients

Connect two CLIs to the shared server and enter these commands in order.

| Step | Client A | Client B |
|---|---|---|
| 1 | `SET seats 1` | |
| 2 | `WATCH seats` | |
| 3 | `MULTI` | |
| 4 | `DECR seats` | |
| 5 | | `DECR seats` |
| 6 | `EXEC` | |

Client A receives a null array. The value stays at 0. A key revision changes even if another client restores the original value. Commands in EXEC run without another client's commands interleaving. Runtime errors appear as individual replies and do not roll back successful commands.

## How it works

```mermaid
flowchart TD
    UI["Browser console"] -->|"HTTP JSON"| GW["Node gateway"]
    GW -->|"Authenticated loopback RESP2"| Demo["C++ sandbox server"]
    Demo --> Private["One database per session"]
    CLI["CLI or RESP2 client"] --> Shared["C++ shared server"]
    Shared --> DB["Strings, lists and deadlines"]
    Shared --> Bus["Pub/Sub channels"]
    DB -->|"SAVE or timer"| Snap["CRC32 snapshot"]
```

The same executable runs in both modes. The native server uses a nonblocking select loop, a per-connection input buffer, a command handler and an output queue. Slow readers pause at 256 KiB of queued output. The server disconnects a client above 8 MiB. RESP2 accepts bulk arguments up to 1 MiB, up to 4,096 array elements and a 2 MiB receive buffer. The CLI uses the inline format.

Read [design decisions](docs/design_decisions.md) for the implementation history and [deployment notes](DEPLOY.md) for configuration and recovery.

## Test and measure

The eight C++ test suites run even in Release mode. CMake adds a real TCP suite when it finds Python, and a browser API suite when it finds both Python and Node. The TCP suite covers fragmented requests, pipelining, concurrent counters, subscriber delivery, transactions, authentication, offline expiry and legacy snapshots. The API suite checks isolation, quota boundaries, Unicode, protocol frames and reset.

```sh
python3 tools/benchmark.py ./build/myredis-server --clients 4 --requests 5000 --pipeline 1
python3 tools/benchmark.py ./build/myredis-server --clients 4 --requests 5000 --pipeline 16
```

On Windows substitute `py` and `.\build\Release\myredis-server.exe`. The script starts a temporary server, warms up each connection and checks the final counter. Compare repeated runs on the same machine. Throughput counts individual commands, while p50 and p95 measure **batches** and include the Python client.

## Scope

This is a single-node learning project implementing a subset of Redis commands. The engine has no TLS, replication, eviction policy, ACLs or append-only log. Shared database memory is limited by the host. Large reads and snapshots can stall the event loop. TCP client capacity depends on FD_SETSIZE. Use a private network for shared data and avoid storing secrets or irreplaceable data.

[MIT License](LICENSE)
