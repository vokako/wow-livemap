import os, sys, tempfile, time, unittest
sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "server"))
import obs, zh  # noqa: E402
obs.NAMES[:] = ["Testone"]


class T(unittest.TestCase):
    def test_apply_death_and_corpse(self):
        m, ev = obs.new_member("Testone"), []
        obs.apply(m, 1.0, "M;Testone;0;10;20;5;0;1;0.1;0.2".split(";"), ev)
        obs.apply(m, 2.0, "U;Testone;WARRIOR;20;0;600;0;1000;1;Redridge Mountains;d;;;1;2".split(";"), ev)
        self.assertEqual(m["corpse"]["x"], 10.0)
        obs.apply(m, 3.0, "U;Testone;WARRIOR;20;1;600;0;1000;1;Redridge Mountains;g;;;1;2".split(";"), ev)
        obs.apply(m, 4.0, "U;Testone;WARRIOR;20;300;600;0;1000;1;Redridge Mountains;;;;1;2".split(";"), ev)
        self.assertIsNone(m["corpse"])
        self.assertEqual([e[2] for e in ev], ["死亡", "释放灵魂，开始跑尸", "复活"])

    def test_frames(self):
        d = tempfile.mkdtemp()
        t0 = int(time.time()) // 3600 * 3600
        fn = os.path.join(d, time.strftime("%Y%m%d-%H.tsv", time.gmtime(t0)))
        with open(fn, "w") as f:
            for i in range(10):
                f.write("%d\tOBS\tM;Testone;0;%d;0;0;0;1;0;0\n" % ((t0 + i) * 1000, i))
        fr = obs.frames(d, t0, t0 + 9, 1)
        self.assertEqual(len(fr["t"]), 10)
        self.assertEqual(fr["m"]["Testone"][-1][0], 8.0)

    def test_zh(self):
        self.assertEqual(zh.zone("Redridge Mountains"), "赤脊山")
        self.assertEqual(zh.zone("SearingGorge"), "灼热峡谷")
        self.assertEqual(zh.name("Murloc Shorestriker")[0], "鱼人海岸突袭者")
        self.assertEqual(zh.name("Qwerty Bear"), (None, "熊"))


if __name__ == "__main__":
    unittest.main()
