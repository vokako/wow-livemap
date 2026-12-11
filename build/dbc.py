"""WDBC reader (1.12.1): records as tuples of uint32 words; strings resolved on demand."""
import struct


class Dbc:
    def __init__(self, path):
        b = open(path, "rb").read()
        assert b[:4] == b"WDBC"
        self.n, self.nf, self.rs, self.ss = struct.unpack_from("<4I", b, 4)
        self.b, self.base = b, 20
        self.sbase = 20 + self.n * self.rs

    def rec(self, i):
        return struct.unpack_from("<%dI" % self.nf, self.b, self.base + i * self.rs)

    def f(self, i, k):
        return struct.unpack_from("<f", self.b, self.base + i * self.rs + 4 * k)[0]

    def s(self, off):
        e = self.b.index(b"\0", self.sbase + off)
        return self.b[self.sbase + off:e].decode("utf-8", "replace")

    def __iter__(self):
        return (self.rec(i) for i in range(self.n))
