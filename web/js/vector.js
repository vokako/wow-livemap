// Vector world map for the two continents (map 0 Eastern Kingdoms, map 1 Kalimdor), built from the game's own
// terrain files by livemap/build/ (zones, height bands, water, cliffs, roads, flight paths).
// Paths are built once per layer as Path2D in "world" units (px = -Y, py = -X) and drawn with one transform,
// so a frame costs a few fills, not a rebuild. Detail blocks (2x2 ADT tiles = 1067 yd) load on demand.

const T = 1600 / 3, O = 32 * T, BLK = 2 * T;
const DETAIL_S = 0.22;
const REF = -100, A10 = 0.011;                // must match build/vectorize.py: absolute 10-yd bands from REF
// the flat colour of ground below a block's first band: n bands of A10 white over the land colour
function under(h0) { const n = Math.max(0, (h0 - REF) / 10 - 1), a = 1 - Math.pow(1 - A10, n); return `rgba(255,255,240,${a.toFixed(4)})`; }                       // px per yard from which the detail blocks are used

const STYLE = {
  sea: "#0d1f30", land: "#1c2620", band: "rgba(255,255,240,0.011)", bandBase: "rgba(255,255,240,0.0433)",
  water: "#1d4a73", waterEdge: "rgba(120,190,255,.35)", magma: "#a63a1c", slime: "#4a6f27",
  cliff: "rgba(0,0,0,.32)", road: "rgba(214,184,112,.62)", roadCase: "rgba(20,14,4,.75)",
  zone: "rgba(255,214,10,.55)", sub: "rgba(255,255,255,.16)", taxi: "rgba(100,210,255,.55)",
};

function ringsPath(rings, p = new Path2D()) {
  for (const f of rings) {
    let x = f[0], y = f[1]; p.moveTo(-y, -x);
    for (let i = 2; i < f.length; i += 2) { x += f[i]; y += f[i + 1]; p.lineTo(-y, -x); }
    p.closePath();
  }
  return p;
}

export class VectorMap {
  constructor(onload) {
    this.onload = onload; this.base = {}; this.blk = new Map(); this.pending = new Set(); this.missing = new Set();
  }
  has(map) { return map === 0 || map === 1 || !this.missing.has("dng_" + map); }

  /** Instance floor plans (build/dungeons.py): height slices, drawn bottom up. */
  getDng(map) {
    const k = "dng_" + map, b = this.blk.get(k);
    if (b) return b.ready ? b : null;
    if (this.missing.has(k)) return null;
    this.blk.set(k, { ready: false });
    fetch(`/vec/${k}.json`).then(r => { if (!r.ok) throw r.status; return r.json(); }).then(d => {
      this.blk.set(k, { ready: true, d, slices: d.slices.map(([z, rs]) => ({ z, path: ringsPath(rs) })), ground: ringsPath(d.ground || []), walls: ringsPath(d.walls || []), keep: true }); this.onload();
    }).catch(() => { this.blk.delete(k); this.missing.add(k); this.onload(); });
    return null;
  }

  drawDungeon(g, v, map, ref) {
    const D = this.getDng(map); if (!D) return false;
    const s = v.cam.s, W = v.W, H = v.H, px = 1 / s, n = D.slices.length;
    const pz = ref?.pos?.z;
    g.fillStyle = "#0e1013"; g.fillRect(0, 0, W, H);
    g.save(); g.transform(s, 0, 0, s, W / 2 + v.cam.y * s, H / 2 + v.cam.x * s); g.lineJoin = "round";
    g.fillStyle = "#23302a"; g.fill(D.ground, "evenodd"); g.strokeStyle = "rgba(255,255,255,.12)"; g.lineWidth = px; g.stroke(D.ground);
    D.slices.forEach((sl, i) => {
      const k = n > 1 ? i / (n - 1) : 1;
      const above = pz != null && sl.z > pz + 7, near = pz == null || Math.abs(sl.z + D.d.slice / 2 - pz) < 12;
      g.globalAlpha = above ? 0.16 : near ? 1 : 0.55;
      g.fillStyle = `hsl(${32 - 12 * k},${18 + 10 * k}%,${20 + 30 * k}%)`; g.fill(sl.path, "evenodd");
      if (pz != null && near && !above) { g.strokeStyle = "rgba(255,240,210,.35)"; g.lineWidth = px; g.stroke(sl.path); }
    });
    g.globalAlpha = 1;
    g.strokeStyle = "rgba(0,0,0,.6)"; g.lineWidth = 3 * px; g.stroke(D.walls);       // the outer walls once, not every slice edge
    g.strokeStyle = "rgba(255,236,200,.7)"; g.lineWidth = 1.2 * px; g.stroke(D.walls);
    g.restore();
    return true;
  }

  getBase(map) {
    const b = this.base[map];
    if (b) return b.ready ? b : null;
    this.base[map] = { ready: false };
    fetch(`/vec/base_${map}.json`).then(r => r.ok ? r.json() : Promise.reject(r.status)).then(d => {
      const z = { ready: true, d,
        land: ringsPath(d.land), water: ringsPath(d.water), roads: ringsPath(d.roads),
        bands: d.bands.map(([, rs]) => ringsPath(rs)),
        zones: d.zones.map(zn => ({ ...zn, path: ringsPath(zn.rings) })),
        taxi: (() => { const p = new Path2D(); for (const l of d.taxi.paths) { p.moveTo(-l[1], -l[0]); for (let i = 2; i < l.length; i += 2) p.lineTo(-l[i + 1], -l[i]); } return p; })(),
      };
      this.base[map] = z; this.onload();
    }).catch(() => { this.base[map] = { ready: false, failed: true }; });
    return null;
  }

  getBlock(map, bx, by) {
    const k = `${map}_${bx}_${by}`;
    const b = this.blk.get(k);
    if (b) { this.blk.delete(k); this.blk.set(k, b); return b; }       // LRU touch
    if (this.missing.has(k) || this.pending.has(k) || this.pending.size > 10) return null;
    this.pending.add(k);
    fetch(`/vec/blk_${k}.json`).then(r => { if (r.status === 404) { this.missing.add(k); return null; } return r.ok ? r.json() : Promise.reject(r.status); }).then(d => {
      this.pending.delete(k); if (!d) return;
      const x0 = O - by * BLK, y0 = O - bx * BLK;
      const clip = new Path2D(); clip.rect(-y0 - 1, -x0 - 1, BLK + 2, BLK + 2);   // 1 yd overlap: no hairline seams
      this.blk.set(k, { clip, h0: d.h0 ?? REF, bands: d.bands.map(([, rs]) => ringsPath(rs)), ocean: ringsPath(d.ocean), water: ringsPath(d.water),
        magma: ringsPath(d.magma), slime: ringsPath(d.slime), cliffs: ringsPath(d.cliffs), roads: ringsPath(d.roads), subs: ringsPath(d.subs) });
      while (this.blk.size > 90) { const k0 = [...this.blk.keys()].find(q => !this.blk.get(q).keep); if (k0 == null) break; this.blk.delete(k0); }
      this.onload();
    }).catch(() => this.pending.delete(k));
    return null;
  }

  /** Draws the map under the camera; returns false when the base is not loaded yet. */
  draw(g, v, map, ref) {
    if (map !== 0 && map !== 1) return this.drawDungeon(g, v, map, ref);
    const base = this.getBase(map); if (!base) return false;
    const s = v.cam.s, W = v.W, H = v.H;
    const [xa, ya] = v.toW(0, 0), [xb, yb] = v.toW(W, H);         // world bounds of the screen
    g.fillStyle = STYLE.sea; g.fillRect(0, 0, W, H);
    g.save(); g.transform(s, 0, 0, s, W / 2 + v.cam.y * s, H / 2 + v.cam.x * s);
    const px = 1 / s;
    let detail = s >= DETAIL_S, covered = false;
    const blocks = [];
    if (detail) {
      const bx0 = Math.floor((O - ya) / BLK), bx1 = Math.floor((O - yb) / BLK), by0 = Math.floor((O - xa) / BLK), by1 = Math.floor((O - xb) / BLK);
      covered = true;
      for (let by = by0; by <= by1; by++) for (let bx = bx0; bx <= bx1; bx++) {
        if (bx < 0 || by < 0 || bx > 31 || by > 31) continue;
        const b = this.getBlock(map, bx, by);
        if (b) blocks.push(b); else if (!this.missing.has(`${map}_${bx}_${by}`)) covered = false;
      }
    }
    if (!covered) {   // the coarse layers (also under blocks still loading)
      g.fillStyle = STYLE.land; g.fill(base.land, "evenodd");
      g.fillStyle = under(base.d.h0 ?? REF); g.fill(base.land, "evenodd");
      g.fillStyle = STYLE.bandBase; for (const p of base.bands) g.fill(p, "evenodd");
      g.fillStyle = STYLE.water; g.fill(base.water, "evenodd");
      if (s > 0.05) { g.fillStyle = STYLE.road; g.fill(base.roads, "evenodd"); }
    }
    for (const b of blocks) {
      g.save(); g.clip(b.clip);
      g.fillStyle = STYLE.land; g.fill(b.clip);
      g.fillStyle = under(b.h0); g.fill(b.clip);
      g.fillStyle = STYLE.band; for (const p of b.bands) g.fill(p, "evenodd");
      g.fillStyle = STYLE.cliff; g.fill(b.cliffs, "evenodd");
      g.fillStyle = STYLE.sea; g.fill(b.ocean, "evenodd");
      g.fillStyle = STYLE.water; g.fill(b.water, "evenodd");
      g.strokeStyle = STYLE.waterEdge; g.lineWidth = px; g.stroke(b.water);
      g.fillStyle = STYLE.magma; g.fill(b.magma, "evenodd");
      g.fillStyle = STYLE.slime; g.fill(b.slime, "evenodd");
      g.strokeStyle = STYLE.roadCase; g.lineWidth = 1.6 * px; g.stroke(b.roads);
      g.fillStyle = STYLE.road; g.fill(b.roads, "evenodd");
      if (s > 0.6) { g.setLineDash([4 * px, 4 * px]); g.strokeStyle = STYLE.sub; g.lineWidth = px; g.stroke(b.subs); g.setLineDash([]); }
      g.restore();
    }
    // zone borders and flight paths on top
    g.lineJoin = "round";
    for (const z of base.zones) { g.strokeStyle = "rgba(0,0,0,.45)"; g.lineWidth = 3.2 * px; g.stroke(z.path); g.strokeStyle = STYLE.zone; g.lineWidth = 1.4 * px; g.stroke(z.path); }
    g.setLineDash([6 * px, 5 * px]); g.strokeStyle = STYLE.taxi; g.globalAlpha = s > 0.3 ? 0.45 : 1; g.lineWidth = px; g.stroke(base.taxi); g.setLineDash([]); g.globalAlpha = 1;
    g.restore();
    return true;
  }

  /** Map labels (zones far out, subzones closer in, flight masters), avoiding `placed` boxes; drawn faint. */
  labels(g, v, map, placed, pill) {
    if (map !== 0 && map !== 1) return;
    const base = this.getBase(map); if (!base) return;
    const s = v.cam.s, W = v.W, H = v.H, d = base.d, out = [];
    const on = (X, Y) => X > -60 && Y > -30 && X < W + 60 && Y < H + 30;
    const lv = l => l ? (Array.isArray(l) ? (l[0] === l[1] ? ` L${l[0]}` : ` L${l[0]}-${l[1]}`) : ` L${l}`) : "";
    if (s < 0.5) for (const z of d.zones) { const [X, Y] = v.toS(z.x, z.y); if (on(X, Y)) out.push({ X, Y, l: [(z.zh || z.en) + lv(z.lv), z.zh ? z.en : ""], k: "zone", w: 1e9 }); }
    if (s >= 0.12) for (const z of d.subs) {
      if (z.n < (s > 1 ? 1 : s > 0.4 ? 3 : 10)) continue;
      const [X, Y] = v.toS(z.x, z.y); if (on(X, Y)) out.push({ X, Y, l: [(z.zh || z.en) + lv(z.lv), z.zh ? z.en : ""], k: "sub", w: z.n });
    }
    if (s >= 0.08) for (const n of d.taxi.nodes) {
      const [X, Y] = v.toS(n.x, n.y); if (!on(X, Y)) continue;
      g.beginPath(); g.arc(X, Y, 6, 0, 7); g.fillStyle = n.side === "H" ? "#c0392b" : n.side === "A" ? "#2f6fd6" : "#7d7d86"; g.fill();
      g.lineWidth = 1.5; g.strokeStyle = "#fff"; g.stroke();
      g.fillStyle = "#fff"; g.font = "bold 8px system-ui"; g.textAlign = "center"; g.fillText("✈", X, Y + 3); g.textAlign = "left";
      if (s >= 0.18) { const nm = n.name.split(",")[0]; out.push({ X: X + 10, Y, l: ["飞行点 " + (n.zh || nm), (n.zh ? nm + " · " : "") + (n.side === "H" ? "部落 Horde" : n.side === "A" ? "联盟 Alliance" : "")], k: "taxi", w: 1e8, left: true }); }
    }
    out.sort((a, b) => b.w - a.w);
    g.globalAlpha = 0.86;
    for (const o of out) {
      const bg = o.k === "zone" ? "rgba(60,48,0,.78)" : o.k === "taxi" ? "rgba(10,40,70,.78)" : "rgba(0,0,0,.55)";
      pill(o.l[1] ? o.l : [o.l[0]], o.X, o.Y, o.k === "zone" ? "#ffd60a" : "#fff", bg, placed, o.left ? "l" : "c");
    }
    g.globalAlpha = 1;
  }
}
