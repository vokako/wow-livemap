"""The only part that talks to the game server. Read tools only, one keep-alive connection per character used.

Each round (every poll.watched_s while a browser has the page open, poll.idle_s otherwise):
  - `party` of one character: position, hp %, power %, level, online for the whole party (skipped while an
    AgentCam spectator stream in obs_dir is fresh, which has more: deaths, ghosts, targets, casts);
  - `status` of that character every poll.status_s: the map id and zone the party is in;
  - `look` of the first living character that has a token: the creatures and objects around.
The party data is written as M / U records to cache/rec/YYYYMMDD-HH.tsv (same format as a spectator stream), so
live view, replay and the zone list work the same either way. Looks go to cache/looks/ (48 h) for replays.
A 'server busy' answer (or HTTP 429/502/503/504) slows every call to poll.busy_s for 15 min."""
import glob
import json
import os
import threading
import time

import game
from config import token

KEEP_H = 48
PW = {"mana": 0, "rage": 1, "focus": 2, "energy": 3}


class Poller:
    def __init__(self, cfg, live, zh, busy=None, ext_mobs=None):
        self.cfg, self.live, self.zh = cfg, live, zh
        self.poll = cfg["poll"]
        self.looks = os.path.join(cfg["cache"], "looks")
        self.rec = os.path.join(cfg["cache"], "rec")
        for d in (self.looks, self.rec):
            os.makedirs(d, exist_ok=True)
        self.chars = cfg["characters"]
        self.names = {c["name"] for c in self.chars}
        self.clients = {}
        for c in self.chars:
            t = token(c)
            if t:
                self.clients[c["name"]] = game.Client(cfg["api_url"], t, c.get("client_id"))
        if not self.clients:
            raise SystemExit("config: no character has a token (token_file or token_env)")
        self.lead = next(c["name"] for c in self.chars if c["name"] in self.clients)
        self.lock = threading.Lock()
        self.mobs, self.at, self.who, self.err = [], 0.0, None, None
        self.watched, self.busy_until = 0.0, 0.0
        self.ext_busy, self.ext_busy_t, self.ext_busy_v = busy, 0.0, False   # an --ext busy() signal, checked once a minute
        self.st_at, self.st_map, self.st_zone = 0.0, None, None
        self.cls = {c["name"]: (c.get("class") or "").upper() for c in self.chars}
        self.ext_mobs, self.ext_on, self.ext_src, self.look_logged = ext_mobs, False, None, 0.0

    @property
    def calls(self):
        return sum(c.calls for c in self.clients.values())

    def period(self):
        if self.ext_on:
            return float(self.poll.get("ext_mobs_s", 1.0))
        if self.ext_busy and time.time() - self.ext_busy_t > 60:
            self.ext_busy_t = time.time()
            try:
                self.ext_busy_v = bool(self.ext_busy())
            except Exception:  # noqa: BLE001
                self.ext_busy_v = False
        if time.time() < self.busy_until or self.ext_busy_v:
            return float(self.poll["busy_s"])
        return float(self.poll["watched_s"] if time.time() - self.watched < 60 else self.poll["idle_s"])

    def _write(self, t, recs):
        fn = os.path.join(self.rec, time.strftime("%Y%m%d-%H.tsv", time.gmtime(t)))
        with open(fn, "a") as f:
            for r in recs:
                f.write("%d\tOBS\t%s\n" % (int(t * 1000), r))

    def party_round(self, now):
        c = self.clients[self.lead]
        if now - self.st_at > self.poll["status_s"] or self.st_map is None:
            st = c.call("status", {})
            self.st_at = now
            self.st_map, self.st_zone = st.get("map", self.st_map), st.get("zone") or self.st_zone
        recs = []
        for m in (c.call("party", {}) or {}).get("members") or []:
            n = m.get("name")
            if n not in self.names or not m.get("pos"):
                continue
            x, y = m["pos"][0], m["pos"][1]
            z = m["pos"][2] if len(m["pos"]) > 2 else 0
            hp = m.get("hp_pct") or 0
            fl = "o" if not m.get("online", True) else ("d" if hp == 0 else "")
            if not self.cls.get(n):        # no class in `party`: a guess from the power type until config says
                self.cls[n] = {"rage": "WARRIOR", "energy": "ROGUE"}.get(m.get("power") or "", "")
            recs.append("M;%s;%s;%.2f;%.2f;%.2f;0;1;0;0" % (n, self.st_map if self.st_map is not None else 0, x, y, z))
            recs.append("U;%s;%s;%s;%d;100;%d;100;%d;%s;%s;;;;" % (
                n, self.cls.get(n, ""), m.get("level") or "", hp, m.get("power_pct") or 0,
                PW.get(m.get("power") or "", 0), (self.st_zone or "").replace(";", ","), fl))
        if recs:
            self._write(now, recs)

    def look_round(self, now):
        snap, _, _, _ = self.live.snapshot(now)
        alive = [m["name"] for m in snap if m.get("pos") and not set(m.get("flags") or "") & set("dgo")]
        who = next((c["name"] for c in self.chars if c["name"] in alive and c["name"] in self.clients), None)
        if who is None:
            return
        r = self.clients[who].call("look", {})
        self.publish(now, self.parse_look(r), who)

    def parse_look(self, r):
        mobs = []
        for e in r.get("entities") or []:
            nm = e.get("name") or ""
            if (e.get("kind") == "player" and nm in self.names) or "Trigger" in nm or nm.startswith("["):
                continue
            p = e.get("pos") or [0, 0, 0]
            zh, hint = self.zh.name(nm)
            mobs.append({"id": e.get("id"), "name": nm, "zh": zh, "hint": hint, "kind": e.get("kind"), "level": e.get("level"),
                         "x": round(p[0], 1), "y": round(p[1], 1), "alive": bool(e.get("alive")),
                         "hp": (e.get("hp") or {}).get("pct"), "reaction": e.get("reaction"),
                         "elite": "elite" in (e.get("roles") or []) or bool(e.get("elite")),
                         "target": (e.get("target") or {}).get("name"), "dist": e.get("distance"),
                         "ours": e.get("loot_owner") in self.names, "looted": bool(e.get("looted")),
                         "loot": "loot" in (e.get("can") or [])})
        return mobs

    def publish(self, now, mobs, who):
        with self.lock:
            self.mobs, self.at, self.who, self.err = mobs, time.time(), who, None
        if now - self.look_logged < 5:        # the replay file: one picture per 5 s is enough (an --ext source may give 1 a second)
            return
        self.look_logged = now
        fn = os.path.join(self.looks, time.strftime("%Y%m%d-%H.jsonl", time.gmtime(now)))
        with open(fn, "a") as f:
            f.write(json.dumps({"t": round(now, 1), "m": [[o["name"], o["x"], o["y"], o["alive"], o["reaction"], o["elite"], o["level"]]
                                                           for o in mobs]}, separators=(",", ":")) + "\n")

    def obs_fresh(self, now):
        return bool(self.cfg.get("obs_dir")) and now - self.live.real_at < 20

    def once(self):
        now = time.time()
        if not self.obs_fresh(now):
            self.party_round(now)
            self.live.poll()                  # read what we just wrote, so look knows who is alive this round
        if self.ext_mobs:
            try:
                got = self.ext_mobs(now)
            except Exception:  # noqa: BLE001
                got = None
            self.ext_on = isinstance(got, (list, tuple))
            if self.ext_on:
                src = getattr(self.ext_mobs, "source", None)
                self.publish(now, [dict(m, **dict(zip(("zh", "hint"), self.zh.name(m.get("name") or "")))) if "zh" not in m else m
                                   for m in got], src() if callable(src) else "ext")
                return
        self.look_round(now)

    def run(self):
        last_prune = 0
        while True:
            t0 = time.time()
            try:
                self.once()
            except game.Busy as e:
                self.busy_until = time.time() + 900
                with self.lock:
                    self.err = "server busy: slowing down to one call per %d s" % self.poll["busy_s"]
            except Exception as e:  # noqa: BLE001
                with self.lock:
                    self.err = repr(e)[:160]
            if t0 - last_prune > 3600:
                last_prune = t0
                for d in (self.looks, self.rec):
                    for fn in glob.glob(os.path.join(d, "*")):
                        if os.path.getmtime(fn) < t0 - KEEP_H * 3600:
                            os.remove(fn)
            while time.time() - t0 < self.period():   # re-checked: a browser opening the page wakes it at once
                time.sleep(0.5)

    def state(self):
        with self.lock:
            return {"mobs": self.mobs, "at": self.at, "from": self.who, "err": self.err, "calls": self.calls,
                    "source": "obs" if self.obs_fresh(time.time()) else "api", "period": self.period(),
                    "mob_source": "ext" if self.ext_on else "look",
                    "busy": time.time() < self.busy_until or self.ext_busy_v}


def history(cache, t0, t1, every=6.0):
    """Recorded looks between t0 and t1, at most one per `every` s: [[t, [[name,x,y,alive,reaction,elite,level],..]],..]"""
    out, last = [], -1e9
    for fn in sorted(glob.glob(os.path.join(cache, "looks", "*.jsonl"))):
        try:
            a = time.mktime(time.strptime(os.path.basename(fn)[:11], "%Y%m%d-%H")) - time.timezone
        except ValueError:
            continue
        if a + 3600 < t0 or a > t1:
            continue
        for ln in open(fn):
            try:
                r = json.loads(ln)
            except ValueError:
                continue
            if t0 <= r["t"] <= t1 and r["t"] - last >= every:
                out.append([r["t"], r["m"]])
                last = r["t"]
    return out
