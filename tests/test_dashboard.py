import csv
import io
import json
import tempfile
import threading
import unittest
from http.client import HTTPConnection
from pathlib import Path

from dashboard import Sampler, health, serve


class Panel(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.disk = self.root / "mmcblk0"
        dev = self.disk / "device"
        dev.mkdir(parents=True)
        (dev / "type").write_text("MMC")
        (dev / "life_time").write_text("0x09 0x0a")
        (dev / "pre_eol_info").write_text("0x01")
        (self.disk / "stat").write_text("0 0 1 0 0 0 2 0 0 0 0")
        self.s = Sampler(["mmcblk0"], 10, self.root, self.root)
        self.s.file = io.StringIO()
        self.s.writer = csv.writer(self.s.file)

    def test_health(self):
        result = health(self.disk)
        self.assertEqual((result["a"], result["b"], result["eol"]), (9, 10, 1))
        self.assertIsNone(health(self.root)["a"])

    def test_pause(self):
        self.s.sample()
        self.s.configure(False, 10)
        self.s.configure(True, 30)
        self.s.sample()
        self.assertEqual(len(self.s.rows), 2)
        self.assertEqual(self.s.rows[-1][0][2], "baseline")
        self.assertEqual(self.s.interval, 30)

    def test_config(self):
        for value in (True, -1, 0, 4, 3601, 15.5):
            with self.assertRaises(ValueError):
                self.s.configure(True, value)

    def test_refresh(self):
        self.s.sample()
        tag, data = self.s.snapshot()
        self.assertTrue(data["active"])
        self.assertIsNone(self.s.snapshot(tag)[1])
        self.s.configure(False, 10)
        self.assertFalse(self.s.snapshot(tag)[1]["active"])

    def test_http(self):
        self.s.sample()
        with serve(self.s, 0) as server:
            t = threading.Thread(target=server.serve_forever, daemon=True)
            t.start()
            try:
                def query(method, route, headers=None):
                    client = HTTPConnection(server.address, timeout=4)
                    try:
                        client.request(method, route, '{"active":false,"interval":60}', headers or {})
                        resp = client.getresponse()
                        return resp.status, resp.read()
                    finally:
                        client.close()

                self.assertEqual(query("GET", "/")[0], 200)
                self.assertEqual(query("GET", "/../monitor.py")[0], 404)
                self.assertEqual(query("GET", "/api", {"Host": "example.org"})[0], 403)
                data = json.loads(query("GET", "/api")[1])
                self.assertEqual(data["groups"][0][0][6], 1024)
                headers = {"Origin": "http://" + server.address}
                self.assertEqual(query("POST", "/api", headers)[0], 403)
                headers["X-Panel-Key"] = data["token"]
                self.assertEqual(query("POST", "/api", headers)[0], 200)
                self.assertFalse(self.s.active)
                headers["Origin"] = "https://example.org"
                self.assertEqual(query("POST", "/api", headers)[0], 403)
            finally:
                server.shutdown()
                t.join()
