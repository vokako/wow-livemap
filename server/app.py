#!/usr/bin/env python3
"""livemap: a live 2D map of your party for the agent arena. HTTP server, read only, no LLM.

    cp config.example.json config.json   # then edit it (see README)
    python3 -u server/app.py

Routes (all GET):
    /                     the app (web/)
    /static/<file>        web assets
    /api/config           the party roster for the page (names, short letters, roles)
    /api/live             members, events, creatures around, info strip; also marks "a browser is watching"
    /api/trails           last 15 min of positions per member
    /vec/<file>           vector map layers (base_<map>.json, blk_<map>_<bx>_<by>.json, dng_<map>.json)
    /api/maps             image map areas (bounds, file, zh name)
    /img/<src>            an image map (cached on disk)
    /api/search?q=        zones, places, flight masters, dungeons, NPCs (zh or en)
    /api/segments         where the party was in the last 48 h (zone stays, deaths)
    /api/replay?t0=&t1=   replay frames (positions every step s) + recorded creatures + events
"""
import gzip
import json
import mimetypes
import os
import re
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
WEB = os.path.join(ROOT, "web")
sys.path.insert(0, HERE)
import catalog  # noqa: E402
import config  # noqa: E402
import lb as lbmod  # noqa: E402
import maps  # noqa: E402
import obs  # noqa: E402
import poller  # noqa: E402
import zh  # noqa: E402

CFG = config.load()


def load_ext():
    """--ext FILE.py (or LIVEMAP_EXT): your own additions, kept outside this repo. The module may define
    setup(cfg), info(now) -> dict merged into the info strip ("cells": [[label, value, up, wide]],
    "rows": {name: [[label, value]]}, or score fields), busy() -> True to slow the poller (your own busy signal),
    mobs(now) -> a list of mobs (the poller's own fields) from a source of your own, or None: while it gives
    a list, the poller makes no `look` call and asks it every `poll.ext_mobs_s` (default 1 s); and
    plan(now) -> {key: value} laid over the plan card (e.g. "engine": what an engine does now, "engine_marks");
    members(now) -> {name: {pos, hp, hpMax, pw, pwMax, level, ...}} fresher readings of your own, laid over each
    member's record (None or {} = keep the records)."""
    path = os.environ.get("LIVEMAP_EXT")
    if "--ext" in sys.argv:
        path = sys.argv[sys.argv.index("--ext") + 1]
    if not path:
        return None
    import importlib.util
    spec = importlib.util.spec_from_file_location("livemap_ext", os.path.abspath(os.path.expanduser(path)))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    if hasattr(mod, "setup"):
        mod.setup(CFG)
    print("livemap: extension", path, flush=True)
    return mod


EXT = load_ext()
PORT = int(os.environ.get("LIVEMAP_PORT", CFG["port"]))
CACHE = CFG["cache"]
os.makedirs(CACHE, exist_ok=True)
obs.NAMES[:] = [c["name"] for c in CFG["characters"]]
OBS_DIR = [d for d in (CFG["obs_dir"], os.path.join(CACHE, "rec")) if d]   # a spectator stream (optional) + our own records

LB = lbmod.Leaderboard(CFG["leaderboard"]) if CFG.get("leaderboard") else None
LIVE = obs.Live(OBS_DIR, CFG["obs_dir"])
MAPS = maps.Maps(LB, CACHE, zh)
LOOK = poller.Poller(CFG, LIVE, zh, busy=getattr(EXT, "busy", None), ext_mobs=getattr(EXT, "mobs", None))
CAT = catalog.Catalog(ROOT, CACHE, MAPS, zh)
INFO = catalog.Info(LB, CACHE)
# optional "label" per character: the page then never sees the real names (for screenshots and streams)
ALIAS = [(re.compile(r"\b%s\b" % re.escape(c["name"])), c["label"]) for c in CFG["characters"] if c.get("label")]
ROSTER = [{"name": c.get("label") or c["name"], "short": c["short"], "role": c.get("role")} for c in CFG["characters"]]
_seg = {"at": 0, "v": []}
_seg_lock = threading.Lock()


def live_payload():
    now = time.time()
    LOOK.watched = now
    ms, evs, obs_at, ver = LIVE.snapshot(now)
    over = {}
    if EXT and hasattr(EXT, "members"):
        try:
            over = EXT.members(now) or {}
        except Exception:  # noqa: BLE001
            over = {}
    for m in ms:
        o = over.get(m.get("name"))
        if o:
            o = dict(o)
            pct = o.pop("hp_pct", None)
            if pct is not None and "hp" not in o and m.get("hpMax"):
                o["hp"] = round(pct * m["hpMax"] / 100)
            m.update(o)
            m["src"] = "ext"
        m["zone_zh"] = zh.zone(m.get("zone"))
        for k in ("tgt",):
            if m.get(k):
                m[k]["zh"], m[k]["hint"] = zh.name(m[k]["name"])
        for a in m.get("attackers") or []:
            a["zh"], a["hint"] = zh.name(a["name"])
    lk = LOOK.state()
    return {"now": now, "members": ms, "events": [list(e) for e in evs], "obs_at": obs_at, "version": ver,
            "mobs": lk["mobs"], "mobs_at": lk["at"], "mobs_from": lk["from"], "look_err": lk["err"],
            "look_period": lk["period"], "source": lk["source"], "mob_source": lk.get("mob_source"), "info": ext_info(),
            "plan": plan_payload(now)}


# ---- the plan: what the party is doing and what comes next, in words the viewer reads; set by whoever plans
# (POST /api/plan from this machine only), plus what an --ext plan(now) adds (e.g. an engine's own goal).
PLAN_FILE = os.path.join(CACHE, "plan.json")
PLAN_KEYS = ("stage", "now", "next", "goal", "why", "by", "marks")
try:
    PLAN = json.load(open(PLAN_FILE))
except (OSError, ValueError):
    PLAN = {}


def set_plan(d):
    """merge: a key with null clears it; 'next' is a list of short steps; 'marks' [{x, y, r, map, label}]"""
    for k in PLAN_KEYS:
        if k in d:
            if d[k] in (None, "", []):
                PLAN.pop(k, None)
            else:
                PLAN[k] = d[k]
    PLAN["t"] = time.time()
    tmp = PLAN_FILE + ".tmp"
    with open(tmp, "w") as f:
        json.dump(PLAN, f, ensure_ascii=False)
    os.replace(tmp, PLAN_FILE)
    return PLAN


# a hand-set plan goes stale when nobody re-posts it: older than LIVEMAP_PLAN_STALE_H hours (default 3) its words are
# not shown (an engine's own lines from --ext still are), so the card never shows a stage long left behind
PLAN_STALE_S = float(os.environ.get("LIVEMAP_PLAN_STALE_H", "3")) * 3600


def plan_payload(now):
    out = dict(PLAN)
    if now - float(out.get("t") or 0) > PLAN_STALE_S:
        out = {"plan_old_h": round((now - float(out.get("t") or 0)) / 3600, 1)} if out.get("t") else {}
    if EXT and hasattr(EXT, "plan"):
        try:
            out.update(EXT.plan(now) or {})
        except Exception:  # noqa: BLE001
            pass
    return out


def ext_info():
    out = dict(INFO.get())
    if EXT and hasattr(EXT, "info"):
        try:
            out.update(EXT.info(time.time()) or {})
        except Exception as e:  # noqa: BLE001
            out["ext_err"] = repr(e)[:160]
    return out


def segments():
    with _seg_lock:
        if time.time() - _seg["at"] > 30:
            raw = obs.segments(OBS_DIR)
            segs = []
            for s in raw:      # zones crossed in under 3 min (flights, roads) fold into one "途经 A → B" row
                s["zone_zh"] = zh.zone(s["zone"])
                short = s["t1"] - s["t0"] < 180 and not s["deaths"]
                if short and segs and segs[-1].get("via"):
                    v = segs[-1]
                    v["t1"] = s["t1"]
                    v["via"].append(s)
                elif short:
                    segs.append({"t0": s["t0"], "t1": s["t1"], "deaths": 0, "via": [s]})
                else:
                    segs.append(s)
            for v in segs:
                if v.get("via"):
                    ps = v.pop("via")
                    if len(ps) == 1:
                        v.update(zone=ps[0]["zone"], zone_zh=ps[0]["zone_zh"])
                    else:
                        v["zone"] = "via " + ps[0]["zone"] + " → " + ps[-1]["zone"]
                        v["zone_zh"] = "途经 " + (ps[0]["zone_zh"] or ps[0]["zone"]) + " → " + (ps[-1]["zone_zh"] or ps[-1]["zone"])
            _seg.update(at=time.time(), v=segs)
        return _seg["v"]


def replay(q):
    now = time.time()
    t1 = min(float(q.get("t1", [now])[0]), now)
    t0 = max(float(q.get("t0", [t1 - 1800])[0]), t1 - 6 * 3600)
    step = max(1.0, round((t1 - t0) / 2400, 1))          # at most about 2,400 frames
    fr = obs.frames(OBS_DIR, t0, t1, step)
    fr["looks"] = poller.history(CACHE, t0, t1, every=max(6.0, step))
    fr["zones_zh"] = [zh.zone(z) for z in fr["zones"]]
    return fr


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def send(self, code, body, ctype, cache="no-store"):
        gz = "gzip" in (self.headers.get("Accept-Encoding") or "") and len(body) > 1400 and not ctype.startswith("image/")
        if gz:
            body = gzip.compress(body, 5)
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        if gz:
            self.send_header("Content-Encoding", "gzip")
        self.end_headers()
        self.wfile.write(body)

    def json(self, obj):
        text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
        for rx, label in ALIAS:
            text = rx.sub(label, text)
        self.send(200, text.encode(), "application/json; charset=utf-8")

    def do_POST(self):
        # the plan, from this machine only: a request that came through a proxy (X-Forwarded-For) is refused too
        if urllib.parse.urlsplit(self.path).path != "/api/plan":
            return self.send(404, b"not found", "text/plain")
        if self.client_address[0] not in ("127.0.0.1", "::1") or self.headers.get("X-Forwarded-For") or self.headers.get("Via"):
            return self.send(403, b"local only", "text/plain")
        try:
            n = min(int(self.headers.get("Content-Length") or 0), 20000)
            d = json.loads(self.rfile.read(n) or b"{}")
            if not isinstance(d, dict):
                raise ValueError("an object")
        except ValueError as e:
            return self.send(400, ("bad plan: %s" % e).encode(), "text/plain")
        self.json(set_plan(d))

    def do_GET(self):
        u = urllib.parse.urlsplit(self.path)
        p, q = u.path, urllib.parse.parse_qs(u.query)
        try:
            if p in ("/", "/index.html"):
                self.send(200, open(os.path.join(WEB, "index.html"), "rb").read(), "text/html; charset=utf-8")
            elif p.startswith("/static/"):
                fn = os.path.normpath(os.path.join(WEB, p[len("/static/"):]))
                if not fn.startswith(WEB + os.sep) or not os.path.isfile(fn):
                    return self.send(404, b"not found", "text/plain")
                ct = mimetypes.guess_type(fn)[0] or "application/octet-stream"
                if fn.endswith(".js"):
                    ct = "text/javascript; charset=utf-8"
                self.send(200, open(fn, "rb").read(), ct, "no-cache")
            elif p == "/api/config":
                self.json({"roster": ROSTER, "title": CFG.get("title") or ""})
            elif p == "/api/live":
                self.json(live_payload())
            elif p == "/api/plan":
                self.json(plan_payload(time.time()))
            elif p == "/api/trails":
                self.json(LIVE.trails())
            elif p.startswith("/vec/"):            # vector map layers built by livemap/build/ (cached gzip in memory)
                fn = os.path.basename(p[5:])
                if not re.fullmatch(r"(base_\d|blk_\d_\d+_\d+|dng_\d+)\.json", fn):
                    return self.send(404, b"bad name", "text/plain")
                path = os.path.join(CACHE, "vec", fn)
                if not os.path.exists(path):
                    return self.send(404, b"no block", "text/plain")
                self.send(200, open(path, "rb").read(), "application/json", "no-cache")
            elif p == "/api/maps":
                self.json(MAPS.areas)
            elif p.startswith("/img/"):
                data = MAPS.image(p[5:])
                if data is None:
                    return self.send(404, b"no such map", "text/plain")
                self.send(200, data, "image/webp", "max-age=604800, immutable")
            elif p == "/api/search":
                self.json(CAT.search(q.get("q", [""])[0]))
            elif p == "/api/segments":
                self.json(segments())
            elif p == "/api/replay":
                self.json(replay(q))
            elif p == "/favicon.ico":
                self.send(204, b"", "image/x-icon", "max-age=86400")
            else:
                self.send(404, b"not found", "text/plain")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:  # noqa: BLE001
            try:
                self.send(500, repr(e)[:300].encode(), "text/plain")
            except OSError:
                pass


def main():
    threading.Thread(target=LIVE.run, daemon=True).start()
    threading.Thread(target=LOOK.run, daemon=True).start()
    print("livemap on http://127.0.0.1:%d/  (%d map areas, %d search items)" % (PORT, len(MAPS.areas), len(CAT.items)), flush=True)
    srv = ThreadingHTTPServer((CFG["bind"], PORT), H)
    srv.daemon_threads = True
    srv.serve_forever()


if __name__ == "__main__":
    main()
