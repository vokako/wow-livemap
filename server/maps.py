"""Map images and their world bounds from the leaderboard site (maps/index.json, maps/dungeons/index.json).
Fetched once and kept on disk: after the first start no request is made. Without a leaderboard in config.json
there are no image maps (the vector map does not need them)."""
import json
import os
import sys
import threading
import urllib.request


class Maps:
    def __init__(self, lb, cache, zh):
        self.lb, self.cache, self.zh = lb, cache, zh
        self.img_dir = os.path.join(cache, "img")
        os.makedirs(self.img_dir, exist_ok=True)
        self.client = None
        self.lock = threading.Lock()
        self.areas = self._load()

    def _load(self):
        areas = []
        for path, sub in (("maps/index.json", ""), ("maps/dungeons/index.json", "dungeons/")):
            cp = os.path.join(self.cache, path.replace("/", "_"))
            if not os.path.exists(cp):
                if self.lb is None:
                    continue
                try:
                    d = self.lb.get(path)
                except Exception as e:  # noqa: BLE001
                    print("maps: %s: %r" % (path, e), flush=True)
                    continue
                json.dump(d, open(cp, "w"))
            d = json.load(open(cp))
            for a in d.get("areas") or []:
                f = a.get("file") or ""
                a = {k: a.get(k) for k in ("map", "area", "name", "name_zh", "left", "right", "top", "bottom", "dungeon", "floor")}
                a["src"] = sub + f
                if not a.get("name_zh"):
                    a["name_zh"] = self.zh.zone(a["name"])
                areas.append(a)
        return areas

    def image(self, src):
        if src not in {a["src"] for a in self.areas}:
            return None
        fn = os.path.join(self.img_dir, src.replace("/", "_"))
        if not os.path.exists(fn):
            if self.lb is None:
                return None
            data = self.lb.get("maps/" + src, raw=True)
            with open(fn + ".part", "wb") as f:
                f.write(data)
            os.replace(fn + ".part", fn)
        return open(fn, "rb").read()

