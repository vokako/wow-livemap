"""Minimal WoW 1.12.1 ADT reader: per chunk area id, heights (MCVT), holes, texture layers + alpha (MCLY/MCAL),
old-style liquid (MCLQ). Only what the vector map needs."""
import struct
import numpy as np

TILE = 1600.0 / 3.0          # yards per ADT tile
CHUNK = TILE / 16.0


def chunks(b, off=0, end=None):
    end = len(b) if end is None else end
    while off + 8 <= end:
        tag = b[off:off + 4][::-1].decode("latin1"); n = struct.unpack_from("<I", b, off + 4)[0]
        yield tag, off + 8, n
        off += 8 + n


class Adt:
    def __init__(self, path):
        b = open(path, "rb").read()
        self.tex, self.mcnk = [], []
        for tag, o, n in chunks(b):
            if tag == "MTEX":
                self.tex = [t.decode("latin1") for t in b[o:o + n].split(b"\0") if t]
            elif tag == "MCNK":
                self.mcnk.append(self._mcnk(b, o, n))

    @staticmethod
    def _mcnk(b, o, n):
        h = struct.unpack_from("<IIIIIIIIIIIIIIII", b, o)
        flags, ix, iy, nlay = h[0], h[1], h[2], h[3]
        ofs_h, ofs_lay, ofs_alpha, size_alpha = h[5], h[7], h[9], h[10]
        area = h[13]; holes = struct.unpack_from("<I", b, o + 0x3C)[0] & 0xFFFF
        ofs_liq, size_liq = struct.unpack_from("<II", b, o + 0x60)
        px, py, pz = struct.unpack_from("<fff", b, o + 0x68)
        base = o - 8                                     # offsets are from the MCNK chunk start (incl. header)
        c = {"ix": ix, "iy": iy, "area": area, "holes": holes, "pos": (px, py, pz), "flags": flags}
        hv = np.frombuffer(b, "<f4", 145, base + ofs_h + 8) + pz
        c["outer"] = np.array([hv[r * 17:r * 17 + 9] for r in range(9)])        # 9x9
        lay = []
        for i in range(nlay):
            tid, fl, oa, eff = struct.unpack_from("<IIII", b, base + ofs_lay + 8 + 16 * i)
            lay.append((tid, fl, oa))
        c["layers"] = lay
        c["alpha_at"] = base + ofs_alpha + 8; c["b"] = b
        if flags & 0x3C and size_liq > 8:
            q = base + ofs_liq + 8
            hmin, hmax = struct.unpack_from("<ff", b, q)
            hts = np.frombuffer(b, "<f4", 81 * 2, q + 8).reshape(81, 2)[:, 1].reshape(9, 9)
            tiles = np.frombuffer(b, "u1", 64, q + 8 + 81 * 8).reshape(8, 8)
            kind = "ocean" if flags & 0x10 == 0 and flags & 0x8 else ("magma" if flags & 0x10 else ("slime" if flags & 0x20 else "water"))
            # flags: 0x4 river, 0x8 ocean, 0x10 magma, 0x20 slime
            kind = {0x4: "water", 0x8: "ocean", 0x10: "magma", 0x20: "slime"}.get(flags & 0x3C, "water")
            c["liquid"] = (kind, (tiles & 0x0F) != 0x0F, hmax)
        return c

    def alpha(self, c, li):
        """64x64 uint8 alpha (0..255) of layer li (>0) of chunk c."""
        tid, fl, oa = c["layers"][li]
        raw = np.frombuffer(c["b"], "u1", 2048, c["alpha_at"] + oa)
        a = np.empty(4096, "u1"); a[0::2] = (raw & 0x0F) * 17; a[1::2] = (raw >> 4) * 17
        return a.reshape(64, 64)
