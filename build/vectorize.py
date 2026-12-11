"""Step 2: grids -> vector layers (JSON) for the live map.
   base_<map>.json : coarse land, height bands, water, roads, zone borders, zone / subzone labels, flight paths
   blk_<map>_<bx>_<by>.json : 2x2 ADT tiles (1067 yd) in full detail: height bands, ocean, water, cliffs, roads, subzone borders
   Rings are flat int arrays [X0, Y0, dX1, dY1, ...] in world yards (X north, Y west), even-odd filled."""
import json, os, sys
import numpy as np, cv2
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "server"))
import zh  # noqa: E402
from dbc import Dbc  # noqa: E402

T = 1600.0 / 3.0; C = T / 16.0; O = 32 * T


def rings(mask, k, r0, c0, eps, min_px=4, step=1.0):
    """mask (rows=X, cols=Y) at k cells per chunk, top-left cell (r0, c0) -> list of delta-encoded rings."""
    m = np.ascontiguousarray(mask.astype("u1"))
    if not m.any(): return []
    cs, _ = cv2.findContours(m, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    res, out = C / k, []
    for c in cs:
        if cv2.contourArea(c) < min_px and len(c) < 6: continue
        a = cv2.approxPolyDP(c, eps, True)[:, 0, :].astype("f8")
        if len(a) < 3: continue
        X = np.round((O - (r0 + a[:, 1] + 0.5) * res) / step).astype(int); Y = np.round((O - (c0 + a[:, 0] + 0.5) * res) / step).astype(int)
        f = np.empty(2 * len(X), int); f[0::2] = X; f[1::2] = Y
        f[2:] = f[2:] - f[:-2]
        out.append(f.tolist())
    return out


def smooth(mask, s):
    return cv2.GaussianBlur(mask.astype("f4"), (0, 0), s) > 0.5


REF = -100   # height bands are absolute: thresholds REF + n*step everywhere, so blocks match their neighbours


def first_band(h, step):
    """The lowest threshold above the lowest point of h (the area below it is filled flat by the page)."""
    if np.isnan(h).all(): return REF
    return int(max(REF, np.floor(np.nanmin(h) / step) * step) + step)


def bands(h, step, k, r0, c0, eps, lo=None):
    if np.isnan(h).all(): return []
    hh = np.nan_to_num(h, nan=-9999)
    mx = np.nanmax(h)
    out = []
    for t in np.arange(first_band(h, step), mx, step):
        r = rings(hh >= t, k, r0, c0, eps, min_px=6)
        if r: out.append([int(t), r])
    return out


def names(dbcdir):
    d = Dbc(os.path.join(dbcdir, "AreaTable.dbc")); A = {}
    for i in range(d.n):
        r = d.rec(i); A[r[0]] = {"map": r[1], "parent": r[2], "level": r[10], "name": d.s(r[11])}
    return A


def zhname(en):
    z = zh.zone(en)
    if z and z != en: return z
    n = zh.name(en)
    return n[0] if n and n[0] else None


def label_at(mask):
    dt = cv2.distanceTransform(np.pad(mask.astype("u1"), 1), cv2.DIST_L2, 3)[1:-1, 1:-1]
    r, c = np.unravel_index(np.argmax(dt), dt.shape)
    return r, c, float(dt[r, c])


def taxi(dbcdir, mapid):
    n = Dbc(os.path.join(dbcdir, "TaxiNodes.dbc")); nodes = []
    for i in range(n.n):
        r = n.rec(i)
        if r[1] != mapid: continue
        nm = n.s(r[5]); side = "H" if r[15] == 0 and r[14] else ("A" if r[14] == 0 and r[15] else "")
        nodes.append({"id": r[0], "x": round(n.f(i, 2), 1), "y": round(n.f(i, 3), 1), "name": nm, "side": side})
    p = Dbc(os.path.join(dbcdir, "TaxiPathNode.dbc")); paths = {}
    for i in range(p.n):
        r = p.rec(i)
        if r[3] != mapid: continue
        paths.setdefault(r[1], []).append((r[2], p.f(i, 4), p.f(i, 5)))
    lines = []
    for pid, pts in paths.items():
        pts.sort(); a = np.array([[q[1], q[2]] for q in pts], "f4").reshape(-1, 1, 2)
        a = cv2.approxPolyDP(a, 15, False)[:, 0, :]
        lines.append(np.round(a).astype(int).ravel().tolist())
    return nodes, lines


def build(cache, dbcdir, mapid):
    g = np.load(os.path.join(cache, "grid_%d.npz" % mapid))
    area, H, W, R, have = g["area"], g["H"], g["W"], g["R"], g["have"]
    A = names(dbcdir)
    zone_of = np.vectorize(lambda a: (A.get(a, {}).get("parent") or a) if a else 0, otypes=["u4"])
    zid = zone_of(area)
    land_c = np.kron(have, np.ones((16, 16), bool))            # chunk res
    ocean8 = (W == 2) | ~np.kron(have, np.ones((128, 128), bool))
    base = {"map": mapid, "zones": [], "subs": [], "taxi": None}
    # coarse land (2 per chunk), height bands, water, roads
    o2 = ocean8.reshape(2048, 4, 2048, 4).mean((1, 3)) > 0.5
    base["land"] = rings(~o2, 2, 0, 0, 1.2, 4)
    h2 = np.nanmean(H.reshape(2048, 4, 2048, 4), (1, 3))
    h2[o2] = np.nan
    base["bands"] = bands(h2, 40, 2, 0, 0, 1.2); base["h0"] = first_band(h2, 40); base["ref"] = REF
    w2 = (W == 1).reshape(2048, 4, 2048, 4).mean((1, 3)) > 0.4
    base["water"] = rings(w2, 2, 0, 0, 1.0, 3)
    r4 = R.reshape(4096, 4, 4096, 4).max((1, 3)) > 110
    base["roads"] = rings(cv2.dilate(r4.astype("u1"), np.ones((2, 2), "u1")) > 0, 4, 0, 0, 1.0, 3)
    # zones: borders and labels
    landc = ocean8.reshape(1024, 8, 1024, 8).mean((1, 3)) < 0.85
    for z in [int(v) for v in np.unique(zid) if v]:
        m = (zid == z) & landc
        if m.sum() < 30: continue
        up = smooth(np.kron(m, np.ones((4, 4), bool)), 2.5)
        en = A.get(z, {}).get("name", "?")
        r, c, d = label_at(m)
        lv = [A[a]["level"] for a in A if A[a]["parent"] == z and A[a]["level"]] + ([A[z]["level"]] if A.get(z, {}).get("level") else [])
        base["zones"].append({"id": z, "en": en, "zh": zhname(en), "lv": [min(lv), max(lv)] if lv else None,
                              "x": round(O - (r + 0.5) * C), "y": round(O - (c + 0.5) * C), "rings": rings(up, 4, 0, 0, 1.5, 40)})
    for s in [int(v) for v in np.unique(area) if v and A.get(int(v), {}).get("parent")]:
        m = area == s
        r, c, d = label_at(m)
        en = A[s]["name"]
        base["subs"].append({"id": s, "zone": A[s]["parent"], "en": en, "zh": zhname(en), "lv": A[s]["level"] or None, "n": int(m.sum()),
                             "x": round(O - (r + 0.5) * C), "y": round(O - (c + 0.5) * C)})
    nodes, lines = taxi(dbcdir, mapid)
    for nd in nodes: nd["zh"] = zhname(nd["name"].split(",")[0])
    base["taxi"] = {"nodes": nodes, "paths": lines}
    rows, cols = np.nonzero(have)
    base["tiles"] = [int(rows.min()), int(rows.max()), int(cols.min()), int(cols.max())]
    with open(os.path.join(cache, "base_%d.json" % mapid), "w") as f: json.dump(base, f, ensure_ascii=False, separators=(",", ":"))
    # detail blocks of 2x2 tiles
    nb = 0
    sub_up = None
    for by in range(32):
        for bx in range(32):
            if not have[by * 2:by * 2 + 2, bx * 2:bx * 2 + 2].any(): continue
            P = 2
            r0, c0 = by * 256 - P, bx * 256 - P
            sl = (slice(max(0, r0), r0 + 256 + 2 * P), slice(max(0, c0), c0 + 256 + 2 * P))
            r0, c0 = sl[0].start, sl[1].start
            h = H[sl].copy(); oc = ocean8[sl]
            hs = cv2.GaussianBlur(np.nan_to_num(h, nan=float(np.nanmean(h)) if not np.isnan(h).all() else 0), (0, 0), 1.2)
            h = np.where(np.isnan(h) | oc, np.nan, hs)
            blk = {"bands": bands(h, 10, 8, r0, c0, 0.8), "h0": first_band(h, 10)}
            blk["ocean"] = rings(oc, 8, r0, c0, 0.8, 2)
            blk["water"] = rings(W[sl] == 1, 8, r0, c0, 0.7, 2)
            blk["magma"] = rings(W[sl] == 3, 8, r0, c0, 0.7, 2)
            blk["slime"] = rings(W[sl] == 4, 8, r0, c0, 0.7, 2)
            hz = np.nan_to_num(H[sl], nan=0); gy, gx = np.gradient(hz, C / 8)
            cl = (np.hypot(gx, gy) > 1.5) & ~oc
            cl = cv2.morphologyEx(cl.astype("u1"), cv2.MORPH_OPEN, np.ones((2, 2), "u1")) > 0
            blk["cliffs"] = rings(cl, 8, r0, c0, 0.8, 4)
            sr = (slice(sl[0].start * 2, sl[0].stop * 2), slice(sl[1].start * 2, sl[1].stop * 2))
            rd = cv2.morphologyEx((R[sr] > 100).astype("u1"), cv2.MORPH_CLOSE, np.ones((3, 3), "u1")) > 0
            blk["roads"] = rings(rd, 16, sr[0].start, sr[1].start, 0.8, 6)
            # subzone borders inside the block (chunk grid, smoothed)
            cr = (slice(max(0, by * 32 - 1), by * 32 + 33), slice(max(0, bx * 32 - 1), bx * 32 + 33))
            ac = area[cr]; edges = []
            for s in np.unique(ac):
                if not s: continue
                m = smooth(np.kron(ac == s, np.ones((8, 8), bool)), 3)
                edges += rings(m, 8, cr[0].start * 8, cr[1].start * 8, 1.2, 30)
            blk["subs"] = edges
            with open(os.path.join(cache, "blk_%d_%d_%d.json" % (mapid, bx, by)), "w") as f: json.dump(blk, f, separators=(",", ":"))
            nb += 1
    print(mapid, "zones", len(base["zones"]), "subs", len(base["subs"]), "taxi", len(nodes), "blocks", nb)


if __name__ == "__main__":
    cache, dbcdir = sys.argv[1], sys.argv[2]
    for m in (0, 1): build(cache, dbcdir, m)
