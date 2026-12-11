"""A small read-only client for the arena's game API (MCP tools/call over HTTPS, JSON-RPC).

One persistent keep-alive connection per character, never a new TLS handshake per call. Errors that carry the
server's code (`ERR server_busy`, `ERR sidecar_unavailable`) raise Busy with the suggested wait, so the poller can
back off instead of adding load."""
import http.client
import itertools
import json
import ssl
import threading
import urllib.parse


class ApiError(Exception):
    pass


class Busy(ApiError):
    def __init__(self, msg, retry_s):
        super().__init__(msg)
        self.retry_s = retry_s


READ_ONLY = {"status", "party", "look", "server_info", "changelog"}


class Client:
    def __init__(self, url, token, client_id=None):
        self.u = urllib.parse.urlsplit(url)
        self.token, self.client_id = token, client_id
        self.conn = None
        self.ids = itertools.count(1)
        self.lock = threading.Lock()
        self.calls = 0

    def _post(self, payload):
        body = json.dumps(payload).encode()
        h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream",
             "Authorization": "Bearer " + self.token, "Connection": "keep-alive"}
        if self.client_id:
            h["X-Client-Id"] = self.client_id
        for attempt in (0, 1):
            try:
                if self.conn is None:
                    cls = http.client.HTTPSConnection if self.u.scheme == "https" else http.client.HTTPConnection
                    kw = {"context": ssl.create_default_context()} if self.u.scheme == "https" else {}
                    self.conn = cls(self.u.hostname, self.u.port, timeout=30, **kw)
                self.conn.request("POST", self.u.path or "/", body, h)
                r = self.conn.getresponse()
                text = r.read().decode("utf-8", "replace")
                ctype = r.getheader("Content-Type", "")
                if r.status in (429, 502, 503, 504):
                    raise Busy("HTTP %d" % r.status, 30.0 if r.status != 429 else 5.0)
                if r.status >= 400:
                    raise ApiError("HTTP %d" % r.status)
                break
            except (http.client.HTTPException, OSError):
                try:
                    self.conn.close()
                except Exception:  # noqa: BLE001
                    pass
                self.conn = None
                if attempt:
                    raise
        if "event-stream" in ctype:
            for line in text.splitlines():
                if line.startswith("data:"):
                    try:
                        m = json.loads(line[5:].strip())
                    except ValueError:
                        continue
                    if m.get("id") == payload["id"]:
                        return m
            return {}
        return json.loads(text) if text.strip() else {}

    def call(self, tool, args=None):
        if tool not in READ_ONLY:
            raise ValueError("livemap only reads: %s is not a read tool here" % tool)
        with self.lock:
            msg = self._post({"jsonrpc": "2.0", "id": next(self.ids), "method": "tools/call",
                              "params": {"name": tool, "arguments": args or {}}})
            self.calls += 1
        if msg.get("error"):
            raise ApiError(str(msg["error"])[:200])
        res = msg.get("result") or {}
        data = res.get("structuredContent")
        if data is None:
            text = "".join(c.get("text", "") for c in res.get("content", []) if c.get("type") == "text")
            try:
                data = json.loads(text)
            except ValueError:
                data = {"text": text}
        if res.get("isError"):
            err = data.get("error") or data.get("text") or str(data)
            code = data.get("code") or (err[4:].split(":")[0] if str(err).startswith("ERR ") else "")
            if code in ("server_busy", "sidecar_unavailable"):
                raise Busy(err[:200], (data.get("retry_after_ms") or (1000 if code == "server_busy" else 30000)) / 1000.0)
            raise ApiError(str(err)[:200])
        return data
