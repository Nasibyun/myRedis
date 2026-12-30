# myRedis

**A Redis-inspired, high-performance in-memory database built from scratch in C++17.**

myRedis explores the internal architecture of modern in-memory databases through custom storage engines, non-blocking TCP networking, protocol implementation, transaction management, and binary persistence.

It also includes an interactive web playground that allows users to execute database commands directly from their browser.

<p align="left">
  <img src="https://img.shields.io/badge/C++-17-00599C?style=for-the-badge&logo=cplusplus&logoColor=white"/>
  <img src="https://img.shields.io/badge/CMake-064F8C?style=for-the-badge&logo=cmake&logoColor=white"/>
  <img src="https://img.shields.io/badge/Docker-2496ED?style=for-the-badge&logo=docker&logoColor=white"/>
  <img src="https://img.shields.io/badge/Node.js-339933?style=for-the-badge&logo=nodedotjs&logoColor=white"/>
  <img src="https://img.shields.io/badge/Protocol-RESP2-DC382D?style=for-the-badge"/>
  <img src="https://img.shields.io/badge/License-MIT-22C55E?style=for-the-badge"/>
</p>

[GitHub Repository](https://github.com/Nasibyun/myRedis) · [Deployment Guide](DEPLOY.md) · [Design Decisions](docs/design_decisions.md)

---
## Live Demo

Vercel : [https://myredis-playground.onrender.com/](https://myredis-playground.onrender.com/)

## Overview

What happens internally when you execute `SET user:name Nasib`?

How does a database handle multiple clients, expire keys automatically, recover after a restart, or execute transactions without interference from other clients?

myRedis was built to answer these questions by implementing the underlying database components from the ground up.

The core database engine is written entirely in C++17 using the standard library and native socket APIs, without relying on an external database engine.

---

## Key Features

| Feature | Implementation |
|---|---|
| In-Memory Storage | Hash-based key-value storage with average O(1) lookups |
| Non-blocking Networking | Event-driven TCP server using `select()` |
| Protocol Support | RESP2 serialization, parsing and command pipelining |
| Data Structures | Strings, lists and signed 64-bit counters |
| Key Expiration | Lazy expiration and background cleanup |
| Transactions | MULTI, EXEC, DISCARD and optimistic locking |
| Pub/Sub Messaging | Real-time channel-based communication |
| Persistence | Binary snapshots with CRC32 integrity verification |
| Authentication | Password-based client authentication |
| Web Playground | Interactive browser-based database console |
| Containerization | Multi-stage Docker builds and Docker Compose |
| Testing | 10 automated unit and integration test suites |

---

## System Architecture

```mermaid
flowchart TD
    A[Web Playground] --> B[Node.js Gateway]
    B --> C[C++ Sandbox Server]

    D[CLI Client] --> E[Shared TCP Server]
    F[RESP2 Clients] --> E

    C --> G[RESP2 Protocol Parser]
    E --> G

    G --> H[Command Handler]

    H --> I[Storage Engine]
    H --> J[Transaction Manager]
    H --> K[Pub/Sub Manager]

    I --> L[String Store]
    I --> M[List Store]
    I --> N[Expiration Manager]

    I --> O[Persistence Engine]
    O --> P[Binary Snapshot]
```

The database supports two execution modes.

- **Shared Database** — Multiple TCP clients interact with the same database instance, supporting persistence, transactions and Pub/Sub.
- **Sandbox Database** — Each web session receives an isolated in-memory database for interactive experimentation.

Both modes use the same C++ database engine.

---

## Web Playground

The interactive playground provides a visual interface for exploring database operations without installing a local client.

- Interactive command-line console
- Real-time key explorer
- Live TTL countdowns
- String and list inspection
- Command execution history
- RESP2 request and response visualization
- Transaction demonstrations
- Isolated temporary sessions

Every command is executed by the underlying C++ engine through a TCP connection.

### Deploy on Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/Nasibyun/myRedis)

The public playground uses temporary, isolated sessions. Persistent database deployment is available separately through Docker Compose.

---

## Supported Commands

### String Operations

```redis
SET user:name "Nasib"
GET user:name
SET session active EX 60
ECHO "Hello World"
TYPE user:name
```

### Key Management

```redis
EXISTS user:name
DEL user:name
KEYS *
DBSIZE
FLUSHDB
```

### Numeric Operations

```redis
SET views 100
INCR views
INCRBY views 50
DECR views
GET views
```

### List Operations

```redis
LPUSH tasks "Design"
RPUSH tasks "Build" "Test" "Deploy"

LRANGE tasks 0 -1
LINDEX tasks 1
LLEN tasks
LPOP tasks
RPOP tasks
```

### Key Expiration

```redis
SET token "active"
EXPIRE token 30
TTL token
PERSIST token
```

| TTL Result | Meaning |
|---|---|
| Positive integer | Remaining lifetime in seconds |
| `0` | Less than one second remaining |
| `-1` | Key exists without expiration |
| `-2` | Key does not exist |

### Server Operations

```redis
PING
AUTH password
INFO
CONFIG GET port
SAVE
QUIT
```

---

## Transactions

myRedis maintains transaction state independently for every connected client.

Commands issued after `MULTI` are queued and executed sequentially when `EXEC` is received.

```redis
MULTI
SET account:1001 active
SET balance 5000
INCRBY balance 1000
GET balance
EXEC
```

**Output**

```text
1) OK
2) OK
3) (integer) 6000
4) "6000"
```

### Optimistic Locking

`WATCH` detects modifications made to monitored keys before a transaction executes.

| Step | Client A | Client B |
|---|---|---|
| 1 | SET stock 10 | |
| 2 | WATCH stock | |
| 3 | MULTI | |
| 4 | DECR stock | |
| 5 | | SET stock 5 |
| 6 | EXEC | |

Client A's transaction is aborted because Client B modified the watched key.

The implementation uses per-key revision tracking to detect changes, including cases where a value is modified and subsequently restored.

---

## Publish / Subscribe

The Pub/Sub system enables real-time communication between connected clients through named channels.

**Subscriber**

```redis
SUBSCRIBE notifications
```

**Publisher**

```redis
PUBLISH notifications "Order successfully placed"
```

**Subscriber receives**

```text
1) "message"
2) "notifications"
3) "Order successfully placed"
```

Subscriptions are automatically cleaned up when a client disconnects.

---

## Internal Implementation

### Storage Engine

The storage layer uses standard C++ data structures selected according to their access patterns.

| Component | Data Structure |
|---|---|
| String storage | `std::unordered_map` |
| List storage | `std::deque` |
| Expiration tracking | `std::unordered_map` |
| Transaction queue | `std::vector` |
| Channel subscriptions | `std::set` |
| Client connections | `std::unordered_map` |

### Time Complexity

| Operation | Average Complexity |
|---|---|
| GET / SET | O(1) |
| INCR / DECR | O(1) |
| EXPIRE / TTL | O(1) |
| LPUSH / RPUSH | O(1) per element |
| LPOP / RPOP | O(1) |
| LINDEX | O(1) |
| LRANGE | O(k) |
| DEL / EXISTS | O(k) |
| KEYS | O(n log n) |
| DBSIZE | O(n) |
| PUBLISH | O(s + delivery costs) |

Here, `n` represents the total number of keys, `k` represents the number of elements processed, and `s` represents the number of subscribers. Complexity excludes variable-length string processing and network transmission.

### Networking

The TCP server uses a single-threaded, non-blocking event loop to manage concurrent client connections.

The networking layer handles:

- Socket creation and connection management
- Partial reads and writes
- Per-client input and output buffers
- Multiple commands within a single TCP request
- Backpressure for slow clients
- Connection cleanup and resource management

A separate background thread handles active key expiration in the shared database.

### RESP2 Protocol

myRedis implements a subset of the Redis Serialization Protocol.

A command such as

```redis
SET name Nasib
```

is transmitted over TCP as

```text
*3\r\n
$3\r\n
SET\r\n
$4\r\n
name\r\n
$5\r\n
Nasib\r\n
```

The server responds with

```text
+OK\r\n
```

The protocol supports simple strings, bulk strings, integers, errors, arrays and null responses.

---

## Persistence and Recovery

myRedis implements a custom RDB-style binary persistence mechanism.

The database state can be saved manually using `SAVE` or automatically through a configurable snapshot interval.

### Snapshot Format

| Field | Description |
|---|---|
| Magic Header | File identification and format version |
| Entry Count | Number of stored keys |
| Type Tag | String or list |
| Flags | Expiration metadata |
| Key | Length-prefixed key data |
| Value | Serialized string or list |
| Expiration | Absolute expiration timestamp |
| CRC32 | File integrity checksum |

### Recovery Process

1. Locate the existing `dump.mrdb` snapshot.
2. Validate the file header and CRC32 checksum.
3. Deserialize stored keys and values.
4. Discard keys that expired while the server was offline.
5. Restore valid entries into memory.

Snapshots are written to a temporary file before replacing the previous snapshot, reducing the risk of incomplete writes corrupting existing data.

---

## Getting Started

### Prerequisites

- C++17-compatible compiler
- CMake 3.20+
- Node.js 24 for the web playground
- Python 3.10+ for integration tests and benchmarking
- Docker Desktop for containerized deployment (optional)

### Clone the Repository

```bash
git clone https://github.com/Nasibyun/myRedis.git
cd myRedis
```

### Build

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release --parallel 4
```

### Start the Database Server

**Linux / macOS**

```bash
./build/myredis-server
```

**Windows**

```powershell
.\build\Release\myredis-server.exe
```

### Start the CLI Client

Open another terminal.

**Linux / macOS**

```bash
./build/myredis-cli
```

**Windows**

```powershell
.\build\Release\myredis-cli.exe
```

The server listens on `127.0.0.1:6399` by default.

### Start the Web Playground

```bash
node web/server.mjs
```

Open [http://localhost:8080](http://localhost:8080).

---

## Docker Deployment

Build and launch the playground using a single command.

```bash
docker compose up --build
```

Run in detached mode.

```bash
docker compose up --build -d
```

Stop the application.

```bash
docker compose down
```

### Health Check

```bash
curl http://localhost:8080/healthz
```

```json
{
  "status": "ok"
}
```

The health endpoint verifies connectivity between the web gateway and the underlying C++ database engine.

For private database deployment, authentication and persistent storage configuration, refer to the [Deployment Guide](DEPLOY.md).

---

## Testing

The project includes eight C++ unit test suites and two integration test suites.

| Test Suite | Coverage |
|---|---|
| Database | Storage operations, lists and expiration |
| Parser | Tokenization and command parsing |
| Protocol | Legacy message framing and transport |
| Persistence | Serialization, recovery and corruption detection |
| Pub/Sub | Subscription management and cleanup |
| Transactions | Command queuing and optimistic locking |
| Configuration | Configuration loading and defaults |
| RESP2 | Protocol parsing and serialization |
| TCP Integration | Networking, concurrency and recovery |
| Web Integration | Session isolation and API behavior |

Run all available tests using

```bash
ctest --test-dir build -C Release --output-on-failure
```

### Integration Testing

The integration tests exercise the compiled database through real TCP connections, including concurrent operations, fragmented requests, transaction conflicts, authentication and restart recovery.

GitHub Actions is configured to build and test the project on Linux and Windows, alongside Docker deployment checks.

---

## Performance Benchmarking

A dedicated benchmarking utility measures command throughput and batch latency under configurable client concurrency and pipelining.

```bash
python3 tools/benchmark.py ./build/myredis-server \
  --clients 4 \
  --requests 5000 \
  --pipeline 16
```

The benchmark reports:

- Commands processed per second
- Median batch latency (P50)
- 95th percentile batch latency (P95)
- Total execution time
- Final counter correctness

### Sample Benchmark Results

| Metric | Pipeline 1 | Pipeline 16 |
|---|---:|---:|
| Concurrent clients | 4 | 4 |
| Total operations | 20,000 | 20,000 |
| Throughput | 15,515 ops/sec | 264,459 ops/sec |
| P50 batch latency | 0.117 ms | 0.144 ms |
| P95 batch latency | 0.829 ms | 0.648 ms |
| Execution time | 1.289 s | 0.076 s |

Measured using a Linux Release build, local loopback TCP connections and an INCR workload. Both runs verified the final counter value.

These results represent individual local benchmark runs. Performance varies with hardware, workload, network conditions and pipeline depth.

---

## Project Structure

```text
myRedis/
├── .github/
│   └── workflows/         # Continuous integration
├── include/               # C++ header files
├── src/
│   ├── client/            # CLI entry point
│   ├── commands/          # Command execution and transactions
│   ├── config/            # Configuration management
│   ├── database/          # Storage engine and expiration
│   ├── networking/        # TCP server and client
│   ├── parser/            # Command tokenization
│   ├── persistence/       # Binary snapshots and CRC32
│   ├── protocol/          # Legacy framing implementation
│   ├── pubsub/            # Publish/Subscribe system
│   ├── resp/              # RESP2 protocol implementation
│   └── server/            # Database server entry point
├── web/
│   ├── public/            # Playground interface
│   ├── resp.mjs           # RESP2 client
│   └── server.mjs         # HTTP gateway
├── tests/                 # Unit and integration tests
├── tools/                 # Performance benchmarking
├── deploy/                # Deployment configuration
├── docs/                  # Architecture and design decisions
├── CMakeLists.txt
├── Dockerfile
├── compose.yaml
├── render.yaml
├── DEPLOY.md
└── README.md
```

---

## Technology Stack

| Category | Technologies |
|---|---|
| Core Engine | C++17, STL |
| Networking | POSIX Sockets, Winsock2, select() |
| Concurrency | Threads, Shared Mutexes, Atomics |
| Communication | TCP, RESP2, HTTP, JSON |
| Persistence | Binary Serialization, CRC32 |
| Web Gateway | Node.js |
| Frontend | HTML5, CSS3, JavaScript |
| Build System | CMake |
| Deployment | Docker, Docker Compose, Render |
| Automation | GitHub Actions |
| Testing | CTest, Python |

---

## Roadmap

- [x] In-memory key-value storage
- [x] Concurrent TCP client handling
- [x] RESP2 protocol implementation
- [x] Automatic key expiration
- [x] Binary snapshot persistence
- [x] Publish/Subscribe messaging
- [x] Transactions and optimistic locking
- [x] Interactive web playground
- [x] Docker deployment configuration
- [x] Automated testing and benchmarking
- [ ] Hashes, sets and sorted sets
- [ ] LRU and LFU memory eviction policies
- [ ] Append-Only File (AOF) persistence
- [ ] Primary-replica replication
- [ ] Linux epoll-based networking
- [ ] TLS encryption
- [ ] Distributed sharding

---

## Author

**Nasib**

B.Tech Information Technology  
National Institute of Technology, Kurukshetra

[GitHub](https://github.com/Nasibyun) · [LinkedIn](https://www.linkedin.com/in/nasibyun/) · [LeetCode](https://leetcode.com/u/naseeb_yun/)

---

## License

Distributed under the [MIT License](LICENSE).
