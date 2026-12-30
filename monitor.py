"""Read Linux eMMC block counters without opening the device."""
import argparse
import csv
import re
import signal
import threading
import time
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

DAY = 86400
HEADER = ("timestamp_utc", "device", "status", "seconds", "read_bytes", "write_bytes",
          "total_write_bytes", "session_write_bytes", "window_seconds", "window_write_bytes")


def resolve(root, name):
    if not re.fullmatch(r"mmcblk[0-9]+(?:p[0-9]+)?", name):
        raise ValueError("expected mmcblkN or mmcblkNpM")
    disk = (root / name.split("p")[0]).resolve(strict=True)
    if (disk / "device/type").read_text("ascii").strip() != "MMC":
        raise ValueError("not an MMC device")
    part = (root / name).resolve(strict=True)
    if disk != part and part.parent != disk:
        raise ValueError("partition does not belong to this disk")
    return part / "stat"


def counters(path):
    fields = path.read_text("ascii").split()
    if len(fields) < 11 or not all(x.isdigit() for x in fields[:11]):
        raise ValueError("invalid block stat")
    return int(fields[2]) * 512, int(fields[6]) * 512


class Window:
    def __init__(self, interval):
        self.interval = interval
        self.history = deque()
        self.base = 0

    def update(self, now, read, written):
        h = self.history
        status = "baseline"
        if h:
            t, r, w = h[-1]
            if now <= t:
                raise ValueError("clock did not advance")
            if read < r or written < w:
                status = "counter_reset"
            elif now - t > self.interval * 2:
                status = "gap"
            else:
                status = "sample"
        if status != "sample":
            h.clear()
            self.base = written
        row = (status, round(now-t, 3), read-r, written-w) if h else (status, None, None, None)
        h.append((now, read, written))
        while len(h) > 1 and h[1][0] <= now - DAY:
            h.popleft()
        duration = now - h[0][0]
        window = (round(duration, 3), written - h[0][2]) if duration >= DAY else (None, None)
        return (*row, written, written-self.base, *window)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--device", action="append", help="repeat for partitions")
    p.add_argument("--interval", type=int, default=600)
    p.add_argument("--count", type=int, default=0, help="0 means continuously")
    p.add_argument("--output", type=Path, default=Path("data"))
    p.add_argument("--demo", action="store_true", help="simulate 26 hourly samples without hardware")
    args = p.parse_args()
    names = args.device or ["mmcblk0"]
    if len(set(names)) != len(names) or not 1 <= args.interval <= DAY or args.count < 0:
        p.error("use unique devices, 1..86400 seconds and nonnegative count")
    if args.demo and args.device:
        p.error("demo cannot sample devices")
    interval = 3600 if args.demo else args.interval
    count = (args.count or 26) if args.demo else args.count
    windows = {name: Window(interval) for name in names}
    paths = {} if args.demo else {name: resolve(Path("/sys/class/block"), name) for name in names}
    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    args.output.mkdir(parents=True, exist_ok=True)
    prefix = "demo" if args.demo else "emmc"
    path = args.output / f"{prefix}-{datetime.now(timezone.utc):%Y%m%dT%H%M%S%fZ}.csv"
    print(path, flush=True)
    with path.open("x", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(HEADER)
        i = 0
        while not stop.is_set():
            now = i * interval if args.demo else time.monotonic()
            stamp = (datetime.fromtimestamp(1767225600+now, timezone.utc) if args.demo
                     else datetime.now(timezone.utc))
            for name, window in windows.items():
                values = (i*1024, i*1048576) if args.demo else counters(paths[name])
                writer.writerow((stamp.isoformat(), name, *window.update(now, *values)))
            stream.flush()
            i += 1
            if i == count:
                break
            if not args.demo:
                stop.wait(max(0, now+interval-time.monotonic()))


if __name__ == "__main__":
    main()
