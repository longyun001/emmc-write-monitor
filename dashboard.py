"""Loopback dashboard. Only an explicitly selected MMC device can be sampled."""
import argparse
import csv
import json
import secrets
import threading
import time
from collections import deque
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from monitor import HEADER, Window, counters, resolve

WEB = Path(__file__).resolve().parent / "web"
BLOCK = Path("/sys/class/block")


def health(disk):
    def read(name):
        try:
            return (disk / "device" / name).read_text("ascii").strip()
        except (ValueError, OSError):
            return ""

    def code(s):
        try:
            return int(s, 16)
        except ValueError:
            return None

    values = read("life_time").split() + ["", ""]
    return dict(model=read("name"), a=code(values[0]), b=code(values[1]),
                eol=code(read("pre_eol_info")), at=time.time(), source="sysfs")


class Sampler:
    def __init__(self, devices, interval, output, root=BLOCK):
        self.devices = devices
        self.paths = [resolve(root, d) for d in devices]
        self.disk = self.paths[0].parent
        if any(p.parent.parent != self.disk for p in self.paths[1:]):
            raise ValueError("expected partitions of the first disk")
        self.output = output
        self.interval = interval
        self.lock = threading.Condition()
        self.rows = deque(maxlen=50000)
        self.version = 0
        self.active = True
        self.error = ""
        self.reset()

    def reset(self):
        self.version += 1
        self.windows = [Window(self.interval) for _ in self.devices]
        self.next = 0

    def configure(self, active, interval):
        if type(active) is not bool or type(interval) is not int or not 5 <= interval <= 3600:
            raise ValueError("invalid settings")
        with self.lock:
            if self.active != active or interval != self.interval or self.error:
                self.active, self.interval, self.error = active, interval, ""
                self.reset()
                self.lock.notify_all()

    def sample(self):
        now = time.monotonic()
        stamp = datetime.now(timezone.utc).isoformat()
        values = [counters(p) for p in self.paths]
        rows = [(stamp, name, *window.update(now, *value))
                for name, window, value in zip(self.devices, self.windows, values)]
        self.writer.writerows(rows)
        self.file.flush()
        self.rows.append(rows)
        self.version += 1
        self.next = now + self.interval

    def run(self):
        with self.lock:
            while True:
                if not self.active:
                    self.lock.wait()
                    continue
                delay = self.next - time.monotonic()
                if delay > 0:
                    self.lock.wait(delay)
                    continue
                try:
                    self.sample()
                except (OSError, ValueError) as exc:
                    self.active = False
                    self.version += 1
                    self.error = type(exc).__name__

    def snapshot(self, previous=None):
        with self.lock:
            tag = f'"{self.version}-{int(time.monotonic() // 600)}"'
            if previous == tag:
                return tag, None
            return tag, dict(health=health(self.disk), interval=self.interval, active=self.active,
                        error=self.error, groups=list(self.rows), devices=self.devices)


class Handler(BaseHTTPRequestHandler):
    def valid(self):
        return self.headers.get("Host") == self.server.address

    def reply(self, body, mime="application/json", status=200, tag=None):
        self.send_response(status)
        if tag:
            self.send_header("ETag", tag)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; style-src 'self' 'unsafe-inline'")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if not self.valid():
            return self.send_error(403)
        if self.path == "/api":
            previous = self.headers.get("If-None-Match") if self.headers.get("X-Panel-Key") == self.server.token else None
            tag, data = self.server.sampler.snapshot(previous)
            if data is None:
                self.send_response(304)
                self.send_header("ETag", tag)
                self.end_headers()
                return
            return self.reply(json.dumps(dict(data, token=self.server.token)).encode(), tag=tag)
        assets = {"/": ("index.html", "text/html"), "/style.css": ("style.css", "text/css"),
                  "/app.js": ("app.js", "text/javascript")}
        if self.path not in assets:
            return self.send_error(404)
        file, mime = assets[self.path]
        self.reply((WEB / file).read_bytes(), mime)

    def do_POST(self):
        if (not self.valid() or self.path != "/api" or
                self.headers.get("Origin") != "http://" + self.server.address or
                self.headers.get("X-Panel-Key") != self.server.token):
            return self.send_error(403)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length < 256:
                raise ValueError()
            data = json.loads(self.rfile.read(length))
            self.server.sampler.configure(data["active"], data["interval"])
        except (KeyError, ValueError, TypeError):
            return self.send_error(400)
        self.reply(b"{}")

    def log_message(self, *args):
        pass


def serve(sampler, port):
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.address = f"127.0.0.1:{server.server_port}"
    server.token = secrets.token_urlsafe(24)
    server.sampler = sampler
    return server


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device", action="append")
    parser.add_argument("--interval", type=int, default=600)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--output", type=Path, default=Path("data"))
    args = parser.parse_args()
    devices = args.device or ["mmcblk0"]
    if len(set(devices)) != len(devices) or "p" in devices[0] or not 5 <= args.interval <= 3600:
        parser.error("provide disk first, unique partitions and interval 5..3600")
    sampler = Sampler(devices, args.interval, args.output)
    args.output.mkdir(parents=True, exist_ok=True)
    path = args.output / f"emmc-{datetime.now(timezone.utc):%Y%m%dT%H%M%S%fZ}.csv"
    with serve(sampler, args.port) as server, path.open("x", encoding="utf-8-sig", newline="") as f:
        sampler.file = f
        sampler.writer = csv.writer(f)
        sampler.writer.writerow(HEADER)
        threading.Thread(target=sampler.run, daemon=True).start()
        print("http://" + server.address, path, flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            sampler.configure(False, sampler.interval)


if __name__ == "__main__":
    main()
