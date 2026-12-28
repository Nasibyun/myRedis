"""Reproducible loopback INCR benchmark against a disposable MyRedis process."""

import argparse
import concurrent.futures
import os
from pathlib import Path
import socket
import statistics
import subprocess
import tempfile
import threading
import time


def measure(port, clients, requests, pipeline):
    ready = threading.Barrier(clients, timeout=15)
    frame = b"*2\r\n$4\r\nINCR\r\n$7\r\ncounter\r\n"

    def worker(_):
        with (
            socket.create_connection(("127.0.0.1", port), timeout=15) as sock,
            sock.makefile("rb") as reader,
        ):
            sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            sock.sendall(b"PING\r\n")
            if reader.readline() != b"+PONG\r\n":
                raise RuntimeError("Warm-up failed")
            ready.wait()
            start = time.perf_counter_ns()
            samples = []
            for offset in range(0, requests, pipeline):
                n = min(pipeline, requests - offset)
                batch = frame * n
                before = time.perf_counter_ns()
                sock.sendall(batch)
                for _ in range(n):
                    if not reader.readline().startswith(b":"):
                        raise RuntimeError("Unexpected INCR reply")
                samples.append((time.perf_counter_ns() - before) / 1e6)
            return start, time.perf_counter_ns(), samples

    with concurrent.futures.ThreadPoolExecutor(clients) as pool:
        measurements = list(pool.map(worker, range(clients)))
    elapsed = (max(t[1] for t in measurements) - min(t[0] for t in measurements)) / 1e9
    durations = sorted(ms for _, _, samples in measurements for ms in samples)
    count = requests * clients
    with (
        socket.create_connection(("127.0.0.1", port), timeout=5) as check,
        check.makefile("rb") as reply,
    ):
        check.sendall(b"GET counter\r\n")
        if (
            reply.readline() != b"$%d\r\n" % len(str(count))
            or reply.readline() != b"%d\r\n" % count
        ):
            raise RuntimeError("Final count mismatch")
    print(
        f"{clients} clients, pipeline {pipeline}, verified {count:,} increments in {elapsed:.3f}s"
    )
    print(
        f"{count / elapsed:,.0f} commands/s | batch p50 {statistics.median(durations):.3f} ms"
        f" | batch p95 {durations[int((len(durations) - 1) * 0.95)]:.3f} ms"
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("server", type=Path)
    parser.add_argument("--clients", type=int, default=4)
    parser.add_argument("--requests", type=int, default=5000, help="per client")
    parser.add_argument("--pipeline", type=int, default=16)
    args = parser.parse_args()
    if not (
        1 <= args.clients <= 48 and args.requests > 0 and 1 <= args.pipeline <= 256
    ):
        parser.error("Choose 1–48 clients, positive requests and a pipeline of 1–256")
    with socket.socket() as tmp:
        tmp.bind(("127.0.0.1", 0))
        port = tmp.getsockname()[1]
    with tempfile.TemporaryDirectory() as directory:
        env = os.environ.copy()
        env.pop("MYREDIS_PASSWORD", None)
        server = subprocess.Popen(
            [str(args.server.resolve()), str(port)], cwd=directory, env=env
        )
        try:
            for _ in range(100):
                if server.poll() is not None:
                    raise RuntimeError("Server failed to start")
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.25):
                        break
                except OSError:
                    time.sleep(0.05)
            else:
                raise TimeoutError("Server startup timed out")
            measure(port, args.clients, args.requests, args.pipeline)
        finally:
            server.terminate()
            server.wait(timeout=5)


if __name__ == "__main__":
    main()
