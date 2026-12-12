"""Vector floor plans for instance maps (dungeons, raids), from the client's WMO and ADT files.

For every instance in Map.dbc: the WMOs it places (WDT global MODF, or each ADT's MODF), their walkable triangles
(upward normal) moved into world coordinates, plus ADT terrain if the map has any. The floors are cut into height
slices of SLICE yd; each slice is rasterised at RES yd and traced to rings. The page draws the slices bottom up and
fades the ones above the party, so the level you stand on is the clear one.
    python3 dungeons.py <benilla-extract> <Data dir> <work dir> <out dir>
Output: dng_<map>.json = {"map", "name", "slices": [[z, rings], ...], "box": [xmin, xmax, ymin, ymax], "zmin", "zmax"}."""
import json, math, os, struct, subprocess, sys
import numpy as np, cv2
from adt import chunks, Adt
from dbc import Dbc

O = 32 * 1600.0 / 3.0
RES, SLICE = 1.0, 6.0


class Mpq:
    def __init__(self, exe, data, work):
        self.exe, self.data, self.work = exe, data, work
        lst = subprocess.run([exe, data, "list"], capture_output=True, text=True).stdout.splitlines()
        self.names = {}
        for ln in lst:
            p = ln.strip().split(None, 1)
            if len(p) == 2: self.names[p[1].lower()] = p[1]

    def get(self, path):
        real = self.names.get(path.lower().replace("/", "\\"))
        if not real: return None
        out = os.path.join(self.work, real.replace("\\", "_"))
        if not os.path.exists(out):
            subprocess.run([self.exe, self.data, "extract", real, out], capture_output=True)
        return open(out, "rb").read() if os.path.exists(out) else None


def sub(b, o, n):
    return {t: (oo, nn) for t, oo, nn in chunks(b, o, o + n)}


def wmo_tris(mpq, path):
    """Walkable triangles of one WMO in its local frame: array (n, 3, 3)."""
    root = mpq.get(path)
    if root is None: return np.zeros((0, 3, 3), "f4")
    ng = 0
    for t, o, n in chunks(root):
        if t == "MOHD": ng = struct.unpack_from("<5I", root, o)[1]
    out = []
    for g in range(ng):
        gb = mpq.get(path[:-4] + "_%03d.wmo" % g)
        if gb is None: continue
        for t, o, n in chunks(gb):
            if t != "MOGP": continue
            s = sub(gb, o + 68, n - 68)
            if "MOVT" not in s or "MOVI" not in s: continue
            v = np.frombuffer(gb, "<f4", s["MOVT"][1] // 4, s["MOVT"][0]).reshape(-1, 3)
            ix = np.frombuffer(gb, "<u2", s["MOVI"][1] // 2, s["MOVI"][0]).reshape(-1, 3)
            py = np.frombuffer(gb, "u1", s["MOPY"][1], s["MOPY"][0]).reshape(-1, 2) if "MOPY" in s else None
            tri = v[ix]
            nrm = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
            ln = np.linalg.norm(nrm, axis=1) + 1e-9
            up = np.abs(nrm[:, 2]) / ln > 0.55
            if py is not None and len(py) == len(tri):
                coll = (py[:, 0] & 0x08) | (py[:, 1] != 0xFF) | (py[:, 0] & 0x20)
                up &= coll.astype(bool) | True
            out.append(tri[up])
    return np.concatenate(out) if out else np.zeros((0, 3, 3), "f4")


def place(tri, pos, rot, global_):
    """WMO local -> world. A global WMO of a WMO-only map placed at the origin is turned by the same 180 degrees as
    every other placement (checked on the Stockade, map 34: 4,137 spectator positions of five members all on its
    floors; without the turn they all lay outside, mirrored through the origin)."""
    if global_ and not any(pos):
        return np.stack([-tri[..., 0], -tri[..., 1], tri[..., 2]], -1)
    a = math.radians(rot[1] + 180)             # yaw: checked on 9 Deadmines spawn points (9 of 9 on a floor)
    c, s_ = math.cos(a), math.sin(a)
    x, y, z = tri[..., 0], tri[..., 1], tri[..., 2]
    wx = O - pos[2] + (c * x - s_ * y)
    wy = O - pos[0] + (s_ * x + c * y)
    return np.stack([wx, wy, z + pos[1]], -1)


def modf(b):
    names, out, mwid, raw = [], [], None, b""
    for t, o, n in chunks(b):
        if t == "MWMO": raw = b[o:o + n]; names = [x.decode("latin1") for x in raw.split(b"\0")]
        if t == "MWID": mwid = list(struct.unpack_from("<%dI" % (n // 4), b, o))
        if t == "MODF":
            for i in range(n // 64):
                v = struct.unpack_from("<II3f3f", b, o + 64 * i)
                out.append((v[0], v[2:5], v[5:8]))
    # MODF name ids index MWID, whose entries are byte offsets into MWMO (a WDT has one name and no MWID)
    def name(i):
        if mwid is None: return names[0] if names else ""
        off = mwid[i] if i < len(mwid) else 0
        return raw[off:raw.index(b"\0", off)].decode("latin1")
    return [(name(i), p, r) for i, p, r in out]


def terrain_tris(mpq, mapname):
    out = []
    for ty in range(64):
        for tx in range(64):
            b = mpq.get("World\\Maps\\%s\\%s_%d_%d.adt" % (mapname, mapname, tx, ty))
            if b is None: continue
            p = os.path.join(mpq.work, "World_Maps_%s_%s_%d_%d.adt" % (mapname, mapname, tx, ty))
            a = Adt(p)
            for c in a.mcnk:
                px, py, _ = c["pos"]; h = c["outer"]; st = 1600.0 / 3.0 / 16 / 8
                for r in range(8):
                    for q in range(8):
                        if c["holes"] and c["holes"] & (1 << ((r // 2) * 4 + q // 2)): continue
                        X0, Y0 = px - r * st, py - q * st
                        z = float(h[r:r + 2, q:q + 2].mean())
                        out.append([[X0, Y0, z], [X0 - st, Y0, z], [X0 - st, Y0 - st, z]])
                        out.append([[X0, Y0, z], [X0, Y0 - st, z], [X0 - st, Y0 - st, z]])
    return np.array(out, "f4").reshape(-1, 3, 3)


def wmos_of(mpq, mapname):
    w = mpq.get("World\\Maps\\%s\\%s.wdt" % (mapname, mapname))
    found = []
    if w:
        for nm, p, r in modf(w): found.append((nm, p, r, True))
    for ty in range(64):
        for tx in range(64):
            b = mpq.get("World\\Maps\\%s\\%s_%d_%d.adt" % (mapname, mapname, tx, ty)) if w and _has_tile(w, tx, ty) else None
            if b:
                for nm, p, r in modf(b): found.append((nm, p, r, False))
    return found


def _has_tile(w, tx, ty):
    for t, o, n in chunks(w):
        if t == "MAIN": return bool(struct.unpack_from("<I", w, o + 8 * (ty * 64 + tx))[0] & 1)
    return False


def enc(cs, x0, y0):
    out = []
    for c in cs:
        a = cv2.approxPolyDP(c, 0.6, True)[:, 0, :].astype("f8")
        if len(a) < 3 or cv2.contourArea(a.astype("f4")) < 2: continue
        X = np.round(x0 - a[:, 1] * RES).astype(int); Y = np.round(y0 - a[:, 0] * RES).astype(int)
        f = np.empty(2 * len(X), int); f[0::2] = X; f[1::2] = Y; f[2:] = f[2:] - f[:-2]
        out.append(f.tolist())
    return out


def build(mpq, mapid, mapname, outdir):
    tris = []
    seen = set()
    for nm, p, r, gl in wmos_of(mpq, mapname):
        key = (nm.lower(), tuple(round(v, 1) for v in p))
        if key in seen: continue
        seen.add(key)
        t = wmo_tris(mpq, nm)
        if len(t): tris.append(place(t, p, r, gl))
    tt = terrain_tris(mpq, mapname)
    if len(tt) and tris:          # terrain only around the buildings (an instance's ADTs often hold a whole copied zone)
        W_ = np.concatenate(tris).reshape(-1, 3)
        bx0, bx1, by0, by1 = W_[:, 0].min() - 80, W_[:, 0].max() + 80, W_[:, 1].min() - 80, W_[:, 1].max() + 80
        c = tt.mean(1)
        ztop = np.percentile(W_[:, 2], 99) + 5     # not the ground ABOVE the buildings (the hill over the mines)
        tt = tt[(c[:, 0] > bx0) & (c[:, 0] < bx1) & (c[:, 1] > by0) & (c[:, 1] < by1) & (c[:, 2] < ztop)]
    if not tris and not len(tt): return None
    T = np.concatenate(tris + ([tt] if len(tt) else []))
    T = T[np.isfinite(T).all((1, 2))]
    x0, x1 = float(T[..., 0].max()) + 2, float(T[..., 0].min()) - 2
    y0, y1 = float(T[..., 1].max()) + 2, float(T[..., 1].min()) - 2
    H, W = int((x0 - x1) / RES) + 2, int((y0 - y1) / RES) + 2
    if H * W > 6e7: return None
    # terrain: one flat, smoothed "ground" layer under the buildings (height slices of a slope draw as stairs)
    ground = []
    if len(tt) and tris:
        m = np.zeros((H, W), "u1")
        pts = np.stack([(y0 - tt[..., 1]) / RES, (x0 - tt[..., 0]) / RES], -1)
        cv2.fillPoly(m, [np.round(p * 4).astype(np.int32) for p in pts], 1, shift=2)
        m = (cv2.GaussianBlur(m.astype("f4"), (0, 0), 2.0) > 0.5).astype("u1")
        cs, _ = cv2.findContours(m, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        ground = enc(cs, x0, y0)
        T = np.concatenate(tris)
    zc = T[..., 2].mean(1)
    zmin, zmax = float(np.percentile(zc, 0.5)), float(np.percentile(zc, 99.5))
    slices, union = [], np.zeros((H, W), "u1")
    for z in np.arange(math.floor(zmin / SLICE) * SLICE, zmax + SLICE, SLICE):
        sel = T[(zc >= z) & (zc < z + SLICE)]
        if len(sel) < 3: continue
        m = np.zeros((H, W), "u1")
        pts = np.stack([(y0 - sel[..., 1]) / RES, (x0 - sel[..., 0]) / RES], -1)
        cv2.fillPoly(m, [np.round(p * 4).astype(np.int32) for p in pts], 1, lineType=cv2.LINE_8, shift=2)
        m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((3, 3), "u1"))
        m = (cv2.GaussianBlur(m.astype("f4"), (0, 0), 1.0) > 0.5).astype("u1")
        union |= m
        cs, _ = cv2.findContours(m, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        r = enc(cs, x0, y0)
        if r: slices.append([round(float(z), 1), r])
    cs, _ = cv2.findContours(union, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    d = {"map": mapid, "name": mapname, "slices": slices, "ground": ground, "walls": enc(cs, x0, y0), "box": [round(x1), round(x0), round(y1), round(y0)],
         "zmin": round(zmin, 1), "zmax": round(zmax, 1), "slice": SLICE}
    with open(os.path.join(outdir, "dng_%d.json" % mapid), "w") as f: json.dump(d, f, separators=(",", ":"))
    return d


if __name__ == "__main__":
    exe, data, work, out = sys.argv[1:5]
    only = set(map(int, sys.argv[5].split(","))) if len(sys.argv) > 5 else None
    os.makedirs(work, exist_ok=True)
    mpq = Mpq(exe, data, work)
    md = Dbc(os.path.join(os.path.dirname(work.rstrip("/")), "Map.dbc"))
    for i in range(md.n):
        r = md.rec(i)
        if r[2] not in (1, 2) or (only and r[0] not in only): continue
        d = build(mpq, r[0], md.s(r[1]), out)
        print(r[0], md.s(r[1]), "-" if not d else "%d slices, z %.0f..%.0f, box %s, %d KB" % (
            len(d["slices"]), d["zmin"], d["zmax"], d["box"], os.path.getsize(os.path.join(out, "dng_%d.json" % r[0])) // 1024), flush=True)
