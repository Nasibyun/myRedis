"""Exercise the compiled server over actual TCP and the optional HTTP gateway."""

import concurrent.futures
import contextlib
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import sys
import tempfile
import time
from urllib.request import Request, urlopen
from urllib.error import HTTPError
import zlib

SERVER = str(Path(sys.argv[1]).resolve())
ROOT = Path(__file__).resolve().parent.parent
HOST = "127.0.0.1"


def port():
    with socket.socket() as sock:
        sock.bind((HOST, 0))
        return sock.getsockname()[1]


@contextlib.contextmanager
def launch(directory, listen, args, **extra):
    env = dict(os.environ)
    env.pop("MYREDIS_PASSWORD", None)
    env.update(extra)
    p = subprocess.Popen(args, cwd=directory, env=env)
    try:
        for _ in range(120):
            if p.poll() is not None:
                raise RuntimeError("startup failed")
            try:
                with socket.create_connection((HOST, listen), timeout=0.3):
                    break
            except OSError:
                time.sleep(0.05)
        else:
            raise RuntimeError("startup timeout")
        yield p
        assert p.poll() is None
    finally:
        if p.poll() is None:
            if os.name == "nt" and args[0] != SERVER:
                subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], check=True)
            else:
                p.terminate()
        p.wait(timeout=5)


def frame(*args):
    data = [s if isinstance(s, bytes) else str(s).encode() for s in args]
    return b"*%d\r\n" % len(data) + b"".join(
        b"$%d\r\n" % len(s) + s + b"\r\n" for s in data
    )


class Client:
    def __init__(self, listen):
        self.sock = socket.create_connection((HOST, listen), timeout=5)
        self.file = self.sock.makefile("rb")

    def read(self):
        line = self.file.readline()
        assert line.endswith(b"\r\n"), line
        kind, value = line[:1], line[1:-2]
        if kind == b"$":
            if value == b"-1":
                return None
            data = self.file.read(int(value))
            assert self.file.read(2) == b"\r\n"
            return data
        if kind == b"*":
            return None if value == b"-1" else [self.read() for _ in range(int(value))]
        if kind == b":":
            return int(value)
        return line[:-2]

    def __call__(self, *args):
        self.sock.sendall(frame(*args))
        return self.read()

    def close(self):
        self.file.close()
        self.sock.close()


def network(directory):
    listen = port()
    config = Path(directory, "test.conf")
    config.write_text("save 60\n")
    args = [SERVER, "--config", str(config), str(listen)]
    env = dict(os.environ)
    env.pop("MYREDIS_PASSWORD", None)
    for bad in [
        [SERVER, "--config", str(ROOT / "deploy/database.conf"), str(listen)],
        [SERVER, "--config", "missing.conf"],
        [SERVER, "0"],
        [SERVER, "65536"],
    ]:
        assert subprocess.run(bad, cwd=directory, env=env, timeout=4).returncode != 0
    with launch(directory, listen, args, MYREDIS_PASSWORD="local-test"):
        a, b = Client(listen), Client(listen)
        assert a("GET", "k").startswith(b"-NOAUTH")
        assert a("AUTH", "no").startswith(b"-ERR")
        assert a("AUTH", "local-test") == b"+OK" == b("AUTH", "local-test")
        assert a("CONFIG", "GET", "port") == [b"port", str(listen).encode()]
        assert a("CONFIG", "GET", "requirepass") == []
        assert a("CONFIG", "SET", "port", "1").startswith(b"-ERR")
        assert a("SET", "k", "old") == b"+OK"
        for option in (("EX", "4abc"), ("EX", "0"), ("EX",), ("ZZ", "4")):
            assert a("SET", "k", "new", *option).startswith(b"-ERR")
            assert a("GET", "k") == b"old"
        assert a("GET", "absent") is None
        assert a("SET", "short", "ok", "EX", 15) == b"+OK"
        assert a("SET", "short", "bad", "EX", 0).startswith(b"-ERR")
        assert a("TTL", "short") > 0 and a("GET", "short") == b"ok"
        assert a("EXPIRE", "short", 0) == 1 and a("DEL", "short") == 0
        assert a("LPOP", "k").startswith(b"-WRONGTYPE")
        assert a("SET", "max", 2**63 - 1, "EX", 60) == b"+OK"
        assert a("INCR", "max").startswith(b"-ERR")
        assert a("DECR", "max") == 2**63 - 2 and a("TTL", "max") > 0
        assert a("INCRBY", "max", "-23") == 2**63 - 25
        special = b'line1\r\n2) "xyz"\x00\n'
        assert a("RPUSH", "list", special) == 1
        assert a("GET", "list").startswith(b"-WRONGTYPE")
        for key, changes in [
            ("k", [("SET", "k", "new"), ("SET", "k", "old")]),
            ("list", [("LPOP", "list"), ("RPUSH", "list", special)]),
            ("nothing", [("SET", "nothing", "1"), ("DEL", "nothing")]),
            ("k", [("EXPIRE", "k", 200)]),
        ]:
            assert a("WATCH", key) == b"+OK"
            assert a("MULTI") == b"+OK"
            assert a("SET", "wrong", "1") == b"+QUEUED"
            for change in changes:
                b(*change)
            assert a("EXEC") is None and b("GET", "wrong") is None
        a("WATCH", "k")
        a("MULTI")
        a("DISCARD")
        b("SET", "k", "fresh")
        a.sock.sendall(
            frame("MULTI")
            + frame("LRANGE", "list", 0, -1)
            + frame("GET", "k")
            + frame("EXEC")
        )
        assert [a.read() for _ in range(4)] == [
            b"+OK",
            b"+QUEUED",
            b"+QUEUED",
            [[special], b"fresh"],
        ]
        a("MULTI")
        a("SET", "wrong", "1")
        assert a("INVALID").startswith(b"-ERR")
        assert a("EXEC").startswith(b"-EXECABORT")
        assert a("GET", "wrong") is None
        assert b("SUBSCRIBE", "a b") == [b"subscribe", b"a b", 1]
        assert a("PUBLISH", "a b", special) == 1
        assert b.read() == [b"message", b"a b", special]
        assert b("UNSUBSCRIBE") == [b"unsubscribe", b"a b", 0]
        large = b"x" * 350000
        data = frame("ECHO", large)
        a.sock.sendall(data[:9])
        time.sleep(0.01)
        a.sock.sendall(data[9:] + b"PING\nPING\r\n")
        assert a.read() == large and a.read() == b"+PONG" and a.read() == b"+PONG"
        b.sock.sendall(b"*1z\r\n$4\r\nPING\r\n")
        assert b.read().startswith(b"-ERR")
        b.close()

        def counter(_):
            c = Client(listen)
            assert c("AUTH", "local-test") == b"+OK"
            c.sock.sendall(frame("INCR", "parallel") * 100)
            result = [c.read() for _ in range(100)]
            c.close()
            return result

        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            assert sorted(sum(pool.map(counter, range(8)), [])) == list(range(1, 801))
        assert a("SET", "temp", "x", "EX", 1) == b"+OK"
        assert a("EXPIRE", "list", 1) == 1
        assert a("SAVE") == b"+OK"
        assert a("SET", "shutdown", "saved") == b"+OK"
        a.close()

    time.sleep(1.1)
    with launch(directory, listen, args):
        c = Client(listen)
        assert c("GET", "k") == b"fresh"
        if os.name != "nt":  # Windows TerminateProcess does not deliver SIGTERM
            assert c("GET", "shutdown") == b"saved"
        assert c("EXISTS", "temp", "list") == 0
        c.close()
    dump = Path(directory, "dump.mrdb")
    dump.write_bytes(b"corrupt")
    assert subprocess.run(args, cwd=directory, timeout=4).returncode != 0
    assert dump.read_bytes() == b"corrupt"
    legacy = (
        b"MYREDIS01"
        + struct.pack(">IBBI", 1, 0, 1, 1)
        + b"k"
        + struct.pack(">I", 1)
        + b"v"
        + struct.pack(">q", 30000)
    )
    dump.write_bytes(legacy + struct.pack(">I", zlib.crc32(legacy)))
    with launch(directory, listen, args):
        c = Client(listen)
        assert c("GET", "k") == b"v" and c("TTL", "k") > 0
        c.close()
    print("TCP integration passed")


def playground(directory):
    http, tcp = port(), port()
    while tcp == http:
        tcp = port()
    base = f"http://{HOST}:{http}"

    def api(path, token="", command="", expected=200):
        req = Request(
            base + "/api/" + path,
            json.dumps(dict(command=command)).encode(),
            {"Content-Type": "application/json", "X-Session": token},
        )
        try:
            with urlopen(req, timeout=6) as response:
                assert response.status == expected
                return json.load(response)
        except HTTPError as error:
            assert error.code == expected, (error.code, error.read())
            return json.load(error)

    with launch(
        directory,
        http,
        [sys.argv[3], str(ROOT / "web/server.mjs")],
        PORT=str(http),
        HOST=HOST,
        MYREDIS_INTERNAL_PORT=str(tcp),
        MYREDIS_BIN=SERVER,
    ):
        assert json.load(urlopen(base + "/healthz", timeout=5)) == {"status": "ok"}
        assert b"Key explorer" in urlopen(base, timeout=5).read()
        a, b = api("open")["id"], api("open")["id"]
        assert a != b
        reply = api("run", a, 'MULTI\nSET user:name "नसीब 🌱"\nLRANGE tasks 0 -1\nEXEC')
        assert reply["results"][-1]["value"][1]["value"][2]["value"] == "deploy"
        assert api("run", a, "GET user:name")["results"][0]["value"] == "नसीब 🌱"
        assert api("run", b, "GET user:name")["results"][0]["value"] == "Nasib"
        assert (
            api("run", a, 'ECHO "a\\r\\nb"')["results"][0]["reply"]
            == "$4\r\na\r\nb\r\n"
        )
        for bad in [
            "SAVE",
            "FLUSHDB",
            "CONFIG GET bind",
            "MULTI\nSET x 2",
            "PING\n" * 13,
        ]:
            api("run", b, bad, 400)
        api("run", a, "SET temp data EX 1")
        time.sleep(1.1)
        assert api("run", a, "GET temp")["results"][0]["value"] is None
        assert api("reset", a)["id"] != a
        api("run", a, "PING", 410)
        assert api("run", b, "INCR page:views")["results"][0]["value"] == "128"
        limit = api("open")["id"]
        for _ in range(10):
            api("run", limit, "INCR hits\n" * 12)
            time.sleep(0.04)
        api("run", limit, "INCR hits\n" * 4)
        time.sleep(0.15)
        api("run", limit, "INCR hits", 429)
        time.sleep(0.15)
        assert api("run", limit, "GET hits")["results"][0]["value"] == "124"
        c = Client(tcp)
        assert c("PING").startswith(b"-NOAUTH")
        c.close()
        assert not Path(directory, "dump.mrdb").exists()
    print("Playground integration passed")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        (network if sys.argv[2] == "tcp" else playground)(directory)
