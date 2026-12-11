"""Optional: the arena's leaderboard site (map images + your team's score / rank). Login body from a local file
(never printed); cookies in memory only; at most one request per second."""
import http.cookiejar
import json
import threading
import time
import urllib.request

HDR = {"X-Requested-With": "wowwebapps", "Content-Type": "application/json", "Accept": "application/json"}


class Leaderboard:
    def __init__(self, cfg):
        self.base = cfg["base"].rstrip("/") + "/"
        self.login_file, self.team = cfg.get("login_file"), cfg.get("team")
        self.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.lock, self.last, self.logged = threading.Lock(), 0.0, False

    def _open(self, path, body=None, raw=False):
        wait = 1.1 - (time.time() - self.last)
        if wait > 0:
            time.sleep(wait)
        self.last = time.time()
        r = urllib.request.Request(self.base + path, data=body, headers=HDR, method="POST" if body else "GET")
        with self.op.open(r, timeout=30) as resp:
            data = resp.read()
        return data if raw else json.loads(data)

    def get(self, path, raw=False):
        with self.lock:
            if not self.logged and self.login_file:
                self._open("api/login", open(self.login_file, "rb").read())
                self.logged = True
            try:
                return self._open(path, raw=raw)
            except urllib.error.HTTPError as e:
                if e.code in (401, 403) and self.login_file:
                    self._open("api/login", open(self.login_file, "rb").read())
                    return self._open(path, raw=raw)
                raise
