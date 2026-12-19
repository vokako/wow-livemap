"""Party records in hourly files YYYYMMDD-HH.tsv, lines '<unix ms>\t<OBS|SYS|ADDON>\t<record>'.
Record format: benilla's addons/AgentCam/OBS_PROTOCOL.md (M position, U unit frame, X attackers, T target,
C/S/F casts). Two writers: an AgentCam spectator stream (optional, config `obs_dir`) and this app's own poller
(cache/rec), which writes the M and U records the game API can fill.

Live:    Live(dirs).poll() tails the newest files; .snapshot() is the current state.
History: frames(dirs, t0, t1, step) re-reads the files for a replay; segments(dirs) lists where the party was."""
import glob
import os
import threading
import time

NAMES = []          # the party, in display order (set from config.json before Live() is made); NAMES[0] leads
TRAIL_S = 900


def files(dirs):
    dirs = [dirs] if isinstance(dirs, str) else [d for d in dirs if d]
    # only the party's own hourly files (YYYYMMDD-HH.tsv); other .tsv files in the same folder are ignored
    return sorted((f for d in dirs for f in glob.glob(os.path.join(d, "[0-9]" * 8 + "-[0-9][0-9].tsv"))),
                  key=lambda f: (os.path.basename(f), f))


def file_span(fn):
    """(start, end) unix s of the UTC hour a file holds, from its name YYYYMMDD-HH.tsv."""
    b = os.path.basename(fn)[:11]
    try:
        t = time.mktime(time.strptime(b, "%Y%m%d-%H")) - time.timezone
    except ValueError:
        return 0, 0
    return t, t + 3600


def records(fn, start=0):
    """(t, fields) for every OBS record of one file from byte `start`; also yields the end offset last as (None, off)."""
    with open(fn, "rb") as fh:
        fh.seek(start)
        data = fh.read()
    cut = data.rfind(b"\n") + 1
    for ln in data[:cut].decode("utf-8", "replace").splitlines():
        p = ln.split("\t", 2)
        if len(p) < 3 or p[1] != "OBS":
            continue
        try:
            yield int(p[0]) / 1000.0, p[2].split(";")
        except ValueError:
            continue
    yield None, start + cut


class Member(dict):
    pass


def new_member(n):
    return {"name": n, "trail": [], "flags": "", "corpse": None, "attackers": [], "tgt": None, "cast": None, "last": None}


def apply(m, t, f, events=None):
    """Apply one record to a member dict. Returns True when it changed something drawable."""
    k = f[0]
    if k == "M" and len(f) >= 7:
        try:
            p = {"map": int(f[2]), "x": float(f[3]), "y": float(f[4]), "z": float(f[5]), "o": float(f[6] or 0)}
        except ValueError:
            return False
        m["pos"] = p
        tr = m["trail"]
        if not tr or abs(tr[-1][1] - p["x"]) + abs(tr[-1][2] - p["y"]) > 2 or tr[-1][3] != p["map"]:
            tr.append((t, p["x"], p["y"], p["map"]))
        while tr and tr[0][0] < t - TRAIL_S:
            tr.pop(0)
        return True
    if k == "U" and len(f) >= 11:
        old = m.get("flags", "")
        try:
            m.update({"cls": f[2], "level": int(f[3] or 0), "hp": int(f[4] or 0), "hpMax": int(f[5] or 1),
                      "pw": int(f[6] or 0), "pwMax": int(f[7] or 0), "pwType": int(f[8] or 0), "zone": f[9],
                      "flags": f[10], "xp": int(f[13]) if len(f) > 13 and f[13] else None,
                      "xpMax": int(f[14]) if len(f) > 14 and f[14] else None})
        except ValueError:
            return False
        new, n = m["flags"], m["name"]
        if events is not None:
            if "d" in new and "d" not in old:
                m["corpse"] = dict(m.get("pos") or {}) or None
                events.append((t, n, "死亡", "Died", "bad"))
            if "g" in new and "g" not in old:
                events.append((t, n, "释放灵魂，开始跑尸", "Released spirit", "warn"))
            if ("d" in old or "g" in old) and "d" not in new and "g" not in new:
                m["corpse"] = None
                events.append((t, n, "复活", "Resurrected", "good"))
            if "o" in new and "o" not in old:
                events.append((t, n, "离线", "Offline", "warn"))
            if old and m.get("_zone") and m["_zone"] != f[9]:
                events.append((t, n, "进入 " + f[9], "Entered " + f[9], "info")) if NAMES and n == NAMES[0] else None
        m["_zone"] = f[9]
        return True
    if k == "X" and len(f) >= 3:
        at = []
        for it in (f[3] if len(f) > 3 else "").split(","):
            p = it.split(":")
            if len(p) >= 4 and p[0]:
                at.append({"name": p[0], "level": p[1], "hp": p[2], "hpMax": p[3], "flags": p[4] if len(p) > 4 else ""})
        m["attackers"] = at
        return True
    if k == "T":
        m["tgt"] = ({"name": f[2], "level": f[3], "rank": f[4], "reaction": f[6], "hp": f[7], "hpMax": f[8]}
                    if len(f) >= 9 and f[2] else None)
        return True
    if k == "C" and len(f) >= 7:
        try:
            ms = int(f[6] or 0)
        except ValueError:
            ms = 0
        if ms > 0:
            m["cast"] = {"spell": f[3], "target": f[5], "end": t + ms / 1000.0, "total": ms / 1000.0}
        return True
    if k in ("S", "F"):
        c = m.get("cast")
        if c and (k == "F" or (len(f) > 3 and f[3] == c["spell"])):
            m["cast"] = None
        if k == "S" and len(f) > 3:
            m["last"] = {"spell": f[3], "target": f[5] if len(f) > 5 else "", "t": t}
        return True
    return False


class Live:
    def __init__(self, obs_dir, real_dir=None):
        self.dir = obs_dir
        self.real_dir = real_dir      # the spectator stream's directory (records there are 'obs', not ours)
        self.real_at = 0.0
        self.lock = threading.Lock()
        self.members = {n: new_member(n) for n in NAMES}
        self.events = []            # (t, who, zh, en, kind)
        self.obs_at = 0.0
        self.pos = {}
        self.version = 0
        self.fb_at = 0.0

    def poll(self):
        now = time.time()
        fs = files(self.dir)[-4:]
        for fn in fs:
            start = self.pos.get(fn, 0)
            changed = False
            with self.lock:
                for t, f in records(fn, start):
                    if t is None:
                        self.pos[fn] = f
                        break
                    if t < now - TRAIL_S or len(f) < 2:
                        continue
                    m = self.members.get(f[1])
                    if m is not None and apply(m, t, f, self.events):
                        changed = True
                        self.obs_at = max(self.obs_at, t)
                        if self.real_dir and fn.startswith(self.real_dir):
                            self.real_at = max(self.real_at, t)
                del self.events[:-200]
                if changed:
                    self.version += 1
        for fn in list(self.pos):
            if fn not in fs:
                self.pos.pop(fn)

    def run(self):
        while True:
            try:
                self.poll()
            except Exception as e:  # noqa: BLE001 - keep serving
                print("obs poll:", repr(e)[:160], flush=True)
            time.sleep(0.5)

    def snapshot(self, now):
        with self.lock:
            out = []
            for n in NAMES:
                m = {k: v for k, v in self.members[n].items() if k not in ("trail",) and not k.startswith("_")}
                tr = [p for p in self.members[n]["trail"] if p[0] >= now - 6]
                m["speed"] = (round(((tr[-1][1] - tr[0][1]) ** 2 + (tr[-1][2] - tr[0][2]) ** 2) ** .5 / (tr[-1][0] - tr[0][0]), 1)
                              if len(tr) >= 2 and tr[-1][0] > tr[0][0] and tr[-1][3] == tr[0][3] else 0)
                if m.get("cast") and m["cast"]["end"] < now - 1:
                    m["cast"] = None
                out.append(m)
            return out, list(self.events[-60:]), max(self.obs_at, self.fb_at), self.version

    def fallback(self, party, map_id, zone, t):
        """Not used by the poller (it writes records instead); kept for tests."""
        with self.lock:
            for pm in party:
                m = self.members.get(pm.get("name"))
                if m is None or not pm.get("pos"):
                    continue
                x, y = pm["pos"][0], pm["pos"][1]
                old = m.get("pos") or {}
                m["pos"] = {"map": map_id if map_id is not None else old.get("map", 0), "x": x, "y": y,
                            "z": pm["pos"][2] if len(pm["pos"]) > 2 else 0, "o": old.get("o", 0)}
                hpm = m.get("hpMax") or 100
                m["hp"], m["hpMax"] = round((pm.get("hp_pct") or 0) * hpm / 100), hpm
                pwm = m.get("pwMax") or 100
                m["pw"], m["pwMax"] = round((pm.get("power_pct") or 0) * pwm / 100), pwm
                m["level"] = pm.get("level") or m.get("level")
                if zone:
                    m["zone"] = zone
                if not pm.get("online", True):
                    m["flags"] = "o"
                elif "o" in (m.get("flags") or ""):
                    m["flags"] = ""
                tr = m["trail"]
                if not tr or abs(tr[-1][1] - x) + abs(tr[-1][2] - y) > 2 or tr[-1][3] != m["pos"]["map"]:
                    tr.append((t, x, y, m["pos"]["map"]))
                while tr and tr[0][0] < t - TRAIL_S:
                    tr.pop(0)
            self.fb_at = t
            self.version += 1

    def trails(self):
        with self.lock:
            return {n: [[round(x, 1), round(y, 1), mp] for t, x, y, mp in self.members[n]["trail"]] for n in NAMES}


# ---------------- history ----------------
_seg_cache = {}


def frames(obs_dir, t0, t1, step):
    """Replay frames between t0 and t1 (unix s), one per `step` s:
    {"t": [..], "m": {name: [[x, y, map, o, hp%, flags, level, zone_i], ...]}, "zones": [..], "events": [...]}"""
    ms = {n: new_member(n) for n in NAMES}
    evs = []
    out_t, out_m, zones = [], {n: [] for n in NAMES}, []
    zi = {}
    nxt = t0
    for fn in files(obs_dir):
        a, b = file_span(fn)
        if b <= t0 - 600 or a >= t1:
            continue
        for t, f in records(fn):
            if t is None or len(f) < 2:
                continue
            if t > t1:
                break
            while t >= nxt and nxt <= t1:
                if nxt >= t0:
                    out_t.append(round(nxt, 1))
                    for n in NAMES:
                        m = ms[n]
                        p = m.get("pos")
                        if not p:
                            out_m[n].append(None)
                            continue
                        z = m.get("zone") or ""
                        if z not in zi:
                            zi[z] = len(zones)
                            zones.append(z)
                        hp = round(100 * m.get("hp", 0) / max(1, m.get("hpMax") or 1))
                        out_m[n].append([round(p["x"], 1), round(p["y"], 1), p["map"], round(p["o"], 2), hp,
                                         m.get("flags", ""), m.get("level"), zi[z],
                                         len(m.get("attackers") or []), (m.get("tgt") or {}).get("name")])
                nxt += step
            m = ms.get(f[1])
            if m is not None:
                apply(m, t, f, evs if t >= t0 else None)
    return {"t": out_t, "m": out_m, "zones": zones,
            "events": [e for e in evs if t0 <= e[0] <= t1][-300:], "step": step}


def segments(obs_dir, limit_h=48):
    """Where the party (its first member) was: [{t0, t1, zone, map, deaths}] merged per zone stay,
    built per finished hour file and cached."""
    out = []
    for fn in files(obs_dir)[-limit_h:]:
        a, b = file_span(fn)
        st = os.stat(fn)
        key = (fn, st.st_size if b > time.time() - 60 else -1)
        segs = _seg_cache.get(key)
        if segs is None:
            segs = []
            cur = None
            flags = {}
            for t, f in records(fn):
                if t is None or len(f) < 11 or f[0] != "U":
                    continue
                n, z, fl = f[1], f[9], f[10]
                old = flags.get(n, "")
                flags[n] = fl
                if not NAMES or n != NAMES[0]:
                    if cur and "d" in fl and "d" not in old:
                        cur["deaths"] += 1
                    continue
                if cur and cur["zone"] == z and t - cur["t1"] < 300:
                    cur["t1"] = t
                else:
                    cur = {"t0": t, "t1": t, "zone": z, "deaths": 0}
                    segs.append(cur)
                if "d" in fl and "d" not in old:
                    cur["deaths"] += 1
            for k in [k for k in _seg_cache if k[0] == fn]:
                _seg_cache.pop(k)
            _seg_cache[key] = segs
        for s in segs:
            if out and out[-1]["zone"] == s["zone"] and s["t0"] - out[-1]["t1"] < 300:
                out[-1]["t1"] = s["t1"]
                out[-1]["deaths"] += s["deaths"]
            else:
                out.append(dict(s))
    return out
