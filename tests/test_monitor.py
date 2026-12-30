import csv
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from monitor import DAY, Window, counters, resolve


class MonitorTests(unittest.TestCase):
    def test_sector_fields(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "stat"
            path.write_text("1 2 3 4 5 6 7 8 9 10 11 12")
            self.assertEqual(counters(path), (1536, 3584))
            for text in ("1 2", "1 2 3 4 5 6 -7 8 9 10 11"):
                path.write_text(text)
                with self.assertRaises(ValueError):
                    counters(path)

    def test_device(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            disk = root / "mmcblk0"
            (disk / "device").mkdir(parents=True)
            tag = disk / "device/type"
            tag.write_text("MMC\n")
            self.assertEqual(resolve(root, "mmcblk0"), disk.resolve() / "stat")
            tag.write_text("SD")
            with self.assertRaises(ValueError):
                resolve(root, "mmcblk0")

    def test_invalid_names(self):
        for name in ("../mmcblk0", "sda", "mmcblk0boot0", "mmcblk0/../stat"):
            with self.assertRaises(ValueError):
                resolve(Path("."), name)

    def test_incomplete(self):
        w = Window(600)
        self.assertEqual(w.update(0, 0, 10)[0], "baseline")
        self.assertEqual(w.update(600, 1, 30), ("sample", 600, 1, 20, 30, 20, None, None))

    def test_rolling(self):
        w = Window(3600)
        for i in range(30):
            result = w.update(i*3600, 0, i*10)
        self.assertEqual(result[-2:], (DAY, 240))
        self.assertEqual(len(w.history), 25)

    def test_irregular(self):
        w = Window(3600)
        for i in range(25):
            row = w.update(i*3601, 0, i*10)
        self.assertEqual(row[-2:], (86424, 240))

    def test_gap(self):
        w = Window(5)
        w.update(0, 1, 2)
        self.assertEqual(w.update(11, 1, 30), ("gap", None, None, None, 30, 0, None, None))

    def test_reset(self):
        w = Window(10)
        w.update(10, 100, 500)
        self.assertEqual(w.update(20, 10, 20)[0], "counter_reset")
        self.assertEqual(w.update(30, 20, 30)[5], 10)

    def test_clock(self):
        w = Window(1)
        w.update(1, 0, 0)
        with self.assertRaises(ValueError):
            w.update(1, 2, 3)

    def test_demo(self):
        with tempfile.TemporaryDirectory() as tmp:
            subprocess.run([sys.executable, "monitor.py", "--demo", "--output", tmp],
                           check=True, timeout=10, capture_output=True)
            with next(Path(tmp).glob("demo*.csv")).open(encoding="utf-8-sig") as stream:
                rows = list(csv.DictReader(stream))
            self.assertEqual(len(rows), 26)
            self.assertEqual(rows[23]["window_write_bytes"], "")
            self.assertEqual(rows[25]["window_write_bytes"], str(24*1048576))
