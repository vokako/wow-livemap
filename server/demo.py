"""Offline demo: a made-up party of five west of Refuge Pointe in the Arathi Highlands. No game API, no token.
    python3 -u server/demo.py          # then open http://127.0.0.1:8790/
Uses the vector maps in cache/vec if you built them. Records go to a temporary cache, not yours."""
import math
import os
import random
import sys
import tempfile
import threading
import time

TMP = tempfile.mkdtemp(prefix="livemap-demo-")
REAL = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "cache")
os.makedirs(os.path.join(TMP, "rec"))
if os.path.isdir(os.path.join(REAL, "vec")):
    os.symlink(os.path.join(REAL, "vec"), os.path.join(TMP, "vec"))
CFG = os.path.join(TMP, "config.json")
PARTY = [("Thorn", "warrior", "tank", 34, 1), ("Willow", "druid", "healer", 33, 0), ("Ash", "hunter", "ranged", 34, 0),
         ("Ember", "warlock", "ranged", 33, 0), ("Rook", "rogue", "melee", 34, 3)]
with open(CFG, "w") as f:
    import json
    json.dump({"title": "demo", "api_url": "http://127.0.0.1:9/none", "cache": TMP, "port": int(os.environ.get("LIVEMAP_PORT", 8790)),
               "characters": [{"name": n, "class": c, "role": r, "token_env": "LIVEMAP_DEMO_NO_TOKEN"} for n, c, r, _, _ in PARTY]}, f)
os.environ["LIVEMAP_CONFIG"] = CFG
os.environ.setdefault("LIVEMAP_DEMO_NO_TOKEN", "demo-no-real-token")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import app  # noqa: E402

CX, CY, ZONE = -1450.0, -2300.0, "Arathi Highlands"
MOBS = [("Highland Strider", 31), ("Mountain Lion", 32), ("Highland Thrasher", 33), ("Boulderfist Ogre", 34),
        ("Witherbark Troll", 33), ("Highland Fleshstalker", 35)]
rnd = random.Random(7)
mobs = [{"id": str(i), "name": nm, "level": lv, "x": CX + rnd.uniform(-70, 70), "y": CY + rnd.uniform(-70, 70)}
        for i, (nm, lv) in enumerate(MOBS * 3)]


def run():
    t0 = time.time()
    while True:
        t = time.time() - t0
        recs = []
        for i, (n, c, _, lv, pt) in enumerate(PARTY):
            a = t / 40 + i * 1.25
            x, y = CX + 30 * math.cos(t / 60) + 9 * math.cos(a), CY + 30 * math.sin(t / 60) + 9 * math.sin(a)
            hp = 0.55 + 0.45 * abs(math.sin(t / 9 + i))
            recs.append("M;%s;0;%.1f;%.1f;40;%.2f;1;0;0" % (n, x, y, a))
            recs.append("U;%s;%s;%d;%d;1000;%d;100;%d;%s;;;;1;2" % (n, c.upper(), lv, hp * 1000, 40 + 50 * abs(math.cos(t / 7 + i)), pt, ZONE))
        fn = os.path.join(TMP, "rec", time.strftime("%Y%m%d-%H.tsv", time.gmtime()))
        with open(fn, "a") as f:
            for r in recs:
                f.write("%d\tOBS\t%s\n" % (int(time.time() * 1000), r))
        out = []
        for k, m in enumerate(mobs):
            dead = k % 5 == 0
            fight = k in (1, 7)
            zh, hint = app.zh.name(m["name"])
            out.append({"id": m["id"], "name": m["name"], "zh": zh, "hint": hint, "kind": "creature", "level": m["level"],
                        "x": round(m["x"], 1), "y": round(m["y"], 1), "alive": not dead, "hp": 0 if dead else (60 if fight else 100),
                        "reaction": "hostile" if k % 3 else "neutral", "elite": k == 4, "target": PARTY[0][0] if fight else None,
                        "dist": None, "ours": dead, "looted": k == 10, "loot": dead and k != 10})
        with app.LOOK.lock:
            app.LOOK.mobs, app.LOOK.at, app.LOOK.who, app.LOOK.err = out, time.time(), PARTY[0][0], None
        time.sleep(1)


app.LOOK.run = run
app.LOOK.obs_fresh = lambda now: False
if __name__ == "__main__":
    app.main()
