"""Search index and the info strip. All local files, except the optional leaderboard (one request per 5 min)."""
import glob
import json
import os
import threading
import time


class Catalog:
    """Zones, subzones, flight masters, dungeons (image and vector maps), NPCs with their services."""

    def __init__(self, root, cache, maps, zh):
        self.items = []
        for a in maps.areas:
            if not a.get("area") and not a.get("dungeon"):
                continue
            self.items.append({"type": "dungeon" if a.get("dungeon") else "zone", "en": a["name"], "zh": a.get("name_zh"),
                               "map": a["map"], "x": (a["top"] + a["bottom"]) / 2, "y": (a["left"] + a["right"]) / 2,
                               "box": [a["top"], a["bottom"], a["left"], a["right"]]})
        have = {(i["type"], i["en"]) for i in self.items}
        for fn in sorted(glob.glob(os.path.join(cache, "vec", "base_*.json"))):
            try:
                d = json.load(open(fn))
            except (OSError, ValueError):
                continue
            m = d["map"]
            for z in d.get("zones") or []:
                if ("zone", z["en"]) not in have:
                    self.items.append({"type": "zone", "en": z["en"], "zh": z.get("zh"), "map": m, "x": z["x"], "y": z["y"]})
            for z in d.get("subs") or []:
                self.items.append({"type": "place", "en": z["en"], "zh": z.get("zh"), "map": m, "x": z["x"], "y": z["y"],
                                   "lvl": z.get("lv")})
            for n in (d.get("taxi") or {}).get("nodes") or []:
                self.items.append({"type": "npc", "en": n["name"], "zh": n.get("zh"), "svc": ["飞行点"], "map": m, "x": n["x"], "y": n["y"]})
        for fn in sorted(glob.glob(os.path.join(cache, "vec", "dng_*.json"))):
            try:
                d = json.load(open(fn))
            except (OSError, ValueError):
                continue
            box = d["box"]
            if not any(i["type"] == "dungeon" and i["map"] == d["map"] for i in self.items):
                self.items.append({"type": "dungeon", "en": d["name"], "zh": zh.zone(d["name"]), "map": d["map"],
                                   "x": (box[0] + box[1]) / 2, "y": (box[2] + box[3]) / 2, "box": [box[1], box[0], box[3], box[2]]})
        try:
            npcs = json.load(open(os.path.join(root, "data", "npcs.json")))["npcs"]
        except (OSError, ValueError, KeyError):
            npcs = {}
        for e, v in npcs.items():
            fl = v.get("npcflags") or 0
            svc = [s for b, s in ((8, "飞行点"), (128, "旅店"), (16, "训练师"), (4, "商人"), (16384, "修理"), (2, "任务")) if fl & b]
            for sp in (v.get("spawns") or [])[:1]:
                zhn, hint = zh.name(v.get("name"))
                self.items.append({"type": "npc", "en": v.get("name") + (" <%s>" % v["sub"] if v.get("sub") else ""),
                                   "zh": zhn or zh.sub(v.get("sub")) or hint, "svc": svc, "map": sp[0], "x": sp[1], "y": sp[2],
                                   "lvl": v.get("lvl"), "n": v.get("n_spawns")})

    def search(self, q, limit=20):
        q = (q or "").strip().lower()
        if not q:
            return []
        out = []
        for it in self.items:
            hay = (it["en"] + " " + (it.get("zh") or "") + " " + " ".join(it.get("svc") or [])).lower()
            if q in hay:
                rank = ({"zone": 0, "dungeon": 0, "place": 1}.get(it["type"], 2), 0 if hay.startswith(q) else 1, len(it["en"]))
                out.append((rank, it))
        out.sort(key=lambda r: r[0])
        return [it for _, it in out[:limit]]


class Info:
    """Your team's score, rank and the gap to the next team (leaderboard, every 5 min), points per hour from
    the samples this app keeps (cache/score.jsonl)."""

    def __init__(self, lb, cache):
        self.lb, self.fn = lb, os.path.join(cache, "score.jsonl")
        self.cur, self.at = {}, 0.0
        if lb and lb.team:
            threading.Thread(target=self.run, daemon=True).start()

    def run(self):
        while True:
            try:
                d = self.lb.get("api/leaderboard")
                rows = d.get("attendees") or []
                me = next((r for r in rows if r.get("attendee", "").upper() == self.lb.team.upper()), None)
                if me:
                    up = next((r for r in rows if r.get("rank") == me["rank"] - 1), None)
                    now = time.time()
                    with open(self.fn, "a") as f:
                        f.write(json.dumps({"t": now, "s": me["total_score"]}) + "\n")
                    self.cur = {"score": me["total_score"], "rank": me["rank"], "of": d.get("count", len(rows)),
                                "next_gap": (up["total_score"] - me["total_score"]) if up else None, "score_at": now}
                    self.cur.update(self.rates(now))
            except Exception as e:  # noqa: BLE001
                print("leaderboard:", repr(e)[:160], flush=True)
            time.sleep(300)

    def rates(self, now):
        pts = []
        try:
            for ln in open(self.fn):
                r = json.loads(ln)
                if r["t"] > now - 7 * 3600:
                    pts.append((r["t"], r["s"]))
        except (OSError, ValueError):
            pass
        out = {}
        for h in (1, 6):
            old = [p for p in pts if p[0] <= now - h * 3600 + 600]
            if old and pts:
                a, b = old[-1], pts[-1]
                if b[0] > a[0]:
                    out["pts_h%d" % h] = round((b[1] - a[1]) / ((b[0] - a[0]) / 3600))
        return out

    def get(self):
        return dict(self.cur)
