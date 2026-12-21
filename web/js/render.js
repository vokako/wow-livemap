// Canvas map: camera, layers, markers, labels, hit testing. Draws only when something changed
// (scene, camera, pointer) and animates only while the camera eases or a member is in combat.
import { SHORT, color, clsOf, names, esc, REACT, status, flag } from "./util.js";
import { VectorMap } from "./vector.js";
const ROUTE_JUMP_YD = 1500;  // a route step farther than this from the one before lies on another map (a door, a portal)

const FONT = '500 11px -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",system-ui,sans-serif';
const FONT_S = '400 10px -apple-system,BlinkMacSystemFont,"PingFang SC",system-ui,sans-serif';

export class MapView {
  constructor(canvas, tip) {
    this.cv = canvas; this.g = canvas.getContext("2d", { alpha: false }); this.tip = tip;
    this.vec = new VectorMap(() => { this.base = null; this.invalidate(); }); this.style = localStorage.getItem("lm.style") || "vec";
    this.areas = []; this.img = {}; this.scene = null; this.hits = []; this.pin = null;
    this.cam = { x: 0, y: 0, s: 3 }; this.goal = { x: 0, y: 0, s: 3 }; this.mapId = null;
    this.mode = "local"; this.follow = true; this.inited = false; this.dirty = true; this.raf = 0;
    this.disp = {}; this.onFollow = () => {}; this.uz = 1;   // uz: the user's zoom on top of the automatic fit
    this.hist = {}; this.delay = 1100; this.lab = {}; this.mobDisp = {};
    this.track = null; this.onTrack = () => {}; this.touch = new Map(); this.camAnim = false;
    new ResizeObserver(() => this.resize()).observe(canvas.parentElement);
    this.bind();
  }
  setStyle(st) { this.style = st; localStorage.setItem("lm.style", st); this.invalidate(); }
  setAreas(a) { this.areas = a; this.invalidate(); }
  /** live: positions are buffered and drawn `delay` ms late, interpolated between samples, so markers glide
   *  at constant speed instead of jumping once per poll. */
  setScene(sc, opts = {}) {
    const now = performance.now();
    this.delay = opts.delay ?? 1100;
    for (const m of sc.members || []) {
      if (!m.pos) continue;
      const h = this.hist[m.name] || (this.hist[m.name] = []), last = h[h.length - 1], p = m.pos;
      if (last && last.map === p.map && last.x === p.x && last.y === p.y && last.o === p.o) { last.t2 = now; continue; }
      if (last && (last.map !== p.map || Math.hypot(last.x - p.x, last.y - p.y) > 150)) h.length = 0;   // teleport / map change: snap
      h.push({ t: now, x: p.x, y: p.y, map: p.map, o: p.o || 0 });
      while (h.length > 12) h.shift();
    }
    for (const o of sc.mobs || []) {
      const k = o.id || o.name + "@" + Math.round(o.x) + "," + Math.round(o.y), d = this.mobDisp[k];
      if (!d) this.mobDisp[k] = { x: o.x, y: o.y, fx: o.x, fy: o.y, tx: o.x, ty: o.y, t0: now, seen: now };
      else { d.fx = d.x; d.fy = d.y; d.tx = o.x; d.ty = o.y; d.t0 = now; d.seen = now; }
      o._k = k;
    }
    for (const k in this.mobDisp) if (now - this.mobDisp[k].seen > 60000) delete this.mobDisp[k];
    this.scene = sc; if (this.follow) this.fit(false); this.invalidate();
  }
  /** The interpolated position of a member at render time; also says whether it is still moving. */
  at(m, now) {
    const h = this.hist[m.name]; if (!h || !h.length) return { x: m.pos.x, y: m.pos.y, o: m.pos.o || 0, moving: false };
    const rt = now - this.delay;
    if (rt <= h[0].t) return { ...h[0], moving: h.length > 1 };
    for (let i = h.length - 1; i > 0; i--) {
      const a = h[i - 1], b = h[i];
      if (rt >= a.t && rt <= b.t) {
        const k = (rt - a.t) / Math.max(1, b.t - a.t); let dO = b.o - a.o; if (dO > Math.PI) dO -= 2 * Math.PI; if (dO < -Math.PI) dO += 2 * Math.PI;
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, o: a.o + dO * k, moving: true };
      }
    }
    const l = h[h.length - 1]; return { x: l.x, y: l.y, o: l.o, moving: false };
  }
  setMode(m) { this.mode = m; this.uz = 1; this.setTrack(null); this.setFollow(true); this.fit(false); }
  /** Follow one member (a tap on him, on the map or in the party strip); null = the whole party. */
  setTrack(name) { this.track = name; this.onTrack(name); if (name) { this.pinMap = null; this.setFollow(true); } this.invalidate(); }
  setFollow(v) { this.follow = v; this.onFollow(v); if (v) this.fit(false); this.invalidate(); }
  invalidate() { this.dirty = true; if (!this.raf) this.raf = requestAnimationFrame(t => this.frame(t)); }

  resize() {
    const r = this.cv.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2);
    this.W = r.width; this.H = r.height; this.cv.width = Math.round(r.width * d); this.cv.height = Math.round(r.height * d);
    this.g.setTransform(d, 0, 0, d, 0, 0); if (this.follow) this.fit(true); this.invalidate();
  }
  toS(x, y) { return [this.W / 2 + (this.cam.y - y) * this.cam.s, this.H / 2 + (this.cam.x - x) * this.cam.s]; }
  toW(X, Y) { return [this.cam.x - (Y - this.H / 2) / this.cam.s, this.cam.y - (X - this.W / 2) / this.cam.s]; }

  areaAt(map, x, y, zone) {
    const nz = (zone || "").toLowerCase().replace(/[^a-z]/g, "");
    if (nz) {   // the server's zone name wins over overlapping rectangles (Darkshore lies inside Felwood's box)
      const hit = this.areas.find(a => a.map === map && a.area && (() => { const na = a.name.toLowerCase().replace(/[^a-z]/g, "");
        return na === nz || nz.startsWith(na) || na.startsWith(nz) || (na === "hilsbrad" && nz.startsWith("hillsbrad")) || (na === "aszhara" && nz === "azshara") || (na === "darnassis" && nz === "darnassus") || (na === "ogrimmar" && nz === "orgrimmar"); })());
      if (hit) return hit;
    }
    let best = null, bs = 1e18;
    for (const a of this.areas) {
      if (a.map !== map || (!a.area && !a.dungeon) || x > a.top || x < a.bottom || y > a.left || y < a.right) continue;
      const s = (a.top - a.bottom) * (a.left - a.right); if (s < bs) { bs = s; best = a; }
    }
    return best;
  }
  members() { return (this.scene?.members || []).filter(m => m.pos); }

  fit(now, useDisp) {
    const ms = this.members(); if (!ms.length || !this.W) return;
    const map = this.pinMap ?? ms[0].pos.map; this.mapId = map;
    const ps = ms.filter(m => m.pos.map === map).map(m => (useDisp && this.disp[m.name]) || m.pos);
    if (!ps.length) return;
    let g = null;
    if (this.mode === "zone") {
      const a = this.areaAt(map, ps[0].x, ps[0].y, ms.find(m => m.pos.map === map)?.zone);
      if (a) g = { x: (a.top + a.bottom) / 2, y: (a.left + a.right) / 2, s: Math.min(this.W / (a.left - a.right), this.H / (a.top - a.bottom)) * 0.96 };
    }
    if (!g) {
      const xs = ps.map(p => p.x), ys = ps.map(p => p.y);
      for (const m of ms) if (m.corpse && m.corpse.map === map && /[dg]/.test(m.flags || "")) { xs.push(m.corpse.x); ys.push(m.corpse.y); }
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), pad = Math.min(this.W, this.H) < 500 ? 50 : 80;
      let s = Math.min((this.W - 2 * pad) / Math.max(y1 - y0, 1), (this.H - 2 * pad - 70) / Math.max(x1 - x0, 1), Math.min(this.W, this.H) / 260);
      g = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, s: Math.max(s, Math.min(this.W, this.H) / 3000) };
    }
    g.s *= this.uz;
    const tm = this.track && this.mode === "local" && ms.find(m => m.name === this.track && m.pos.map === map);
    if (tm) { const p = (useDisp && this.disp[tm.name]) || tm.pos; g.x = p.x; g.y = p.y; }
    this.goal = g; if (now || !this.inited) { this.cam = { ...g }; this.inited = true; }
    if (!useDisp) this.invalidate();
  }
  lookAt(map, x, y, s) { this.pinMap = map; this.mapId = map; this.goal = { x, y, s: s || this.cam.s }; this.cam = { ...this.goal }; this.follow = false; this.onFollow(false); this.invalidate(); }
  zoomAt(k, X, Y) {
    if (this.follow) {   // keep following: scale the automatic fit, around the party
      this.uz = Math.max(0.05, Math.min(40, this.uz * k)); this.fit(false); this.cam.s = this.goal.s; this.invalidate(); return;
    }
    const [wx, wy] = this.toW(X, Y); this.cam.s *= k; const [nx, ny] = this.toW(X, Y);
    this.cam.x += wx - nx; this.cam.y += wy - ny; this.goal = { ...this.cam }; this.invalidate();
  }

  bind() {
    const cv = this.cv; let drag = null, pinch = null, lastTap = 0;
    const local = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    cv.addEventListener("pointerdown", e => {
      cv.setPointerCapture(e.pointerId); this.touch.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touch.size === 2) {   // two fingers: pinch to zoom, around their middle
        const [p, q] = [...this.touch.values()]; drag = null;
        pinch = { d: Math.hypot(p.x - q.x, p.y - q.y) || 1 };
        return;
      }
      drag = { x: e.clientX, y: e.clientY, cx: this.cam.x, cy: this.cam.y, moved: false, t: performance.now() };
    });
    cv.addEventListener("pointermove", e => {
      const [X, Y] = local(e);
      if (this.touch.has(e.pointerId)) this.touch.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pinch && this.touch.size >= 2) {
        const [p, q] = [...this.touch.values()], d = Math.hypot(p.x - q.x, p.y - q.y) || 1, r = cv.getBoundingClientRect();
        const k = d / pinch.d; pinch.d = d;
        if (Math.abs(k - 1) > 0.002) this.zoomAt(k, (p.x + q.x) / 2 - r.left, (p.y + q.y) / 2 - r.top);
        return;
      }
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!drag.moved && Math.abs(dx) + Math.abs(dy) > 6) { drag.moved = true; cv.classList.add("drag"); if (this.follow) this.setFollow(false); }
        if (drag.moved) { this.cam.y = drag.cy + dx / this.cam.s; this.cam.x = drag.cx + dy / this.cam.s; this.goal = { ...this.cam }; this.invalidate(); }
        return;
      }
      if (e.pointerType === "mouse") this.hover(X, Y);
    });
    const up = e => {
      this.touch.delete(e.pointerId);
      if (pinch) { if (this.touch.size < 2) pinch = null; drag = null; return; }
      if (drag && !drag.moved && e.type === "pointerup") {   // a tap / click
        const [X, Y] = local(e), now = performance.now();
        const hit = this.hitAt(X, Y);
        if (hit?.name) this.setTrack(hit.name);               // on a member: follow him
        else if (now - lastTap < 320) this.zoomAt(1.6, X, Y); // double tap: zoom in there
        else this.hover(X, Y);                                // a mob / object: its card (touch has no hover)
        lastTap = now;
      }
      drag = null; cv.classList.remove("drag");
    };
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", up);
    cv.addEventListener("pointerleave", e => { if (e.pointerType === "mouse") this.tip.style.display = "none"; });
    cv.addEventListener("wheel", e => { e.preventDefault(); const r = cv.getBoundingClientRect(); this.zoomAt(e.deltaY < 0 ? 1.18 : 1 / 1.18, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  }
  hitAt(X, Y) {
    let best = null, bd = 1e9;
    for (const h of this.hits) { const d = Math.hypot(h.X - X, h.Y - Y); if (d < h.r + 10 && d < bd) { bd = d; best = h; } }
    return best;
  }
  hover(X, Y) {
    let best = null, bd = 1e9;
    for (const h of this.hits) { const d = Math.hypot(h.X - X, h.Y - Y); if (d < h.r + 6 && d < bd) { bd = d; best = h; } }
    const t = this.tip;
    if (!best) { t.style.display = "none"; return; }
    t.innerHTML = best.html; t.style.display = "block";
    const tw = t.offsetWidth, th = t.offsetHeight;
    t.style.left = Math.min(X + 14, this.W - tw - 8) + "px"; t.style.top = Math.min(Y + 14, this.H - th - 8) + "px";
  }

  image(src) {
    let i = this.img[src];
    if (!i) { i = new Image(); i.decoding = "async"; i.onload = () => { this.base = null; this.invalidate(); }; i.src = "/img/" + src; this.img[src] = i; }
    return i.complete && i.naturalWidth ? i : null;
  }

  frame() {
    this.raf = 0;
    let anim = false;
    if (this.follow) {
      const c = this.cam, g = this.goal, k = 0.18;
      c.x += (g.x - c.x) * k; c.y += (g.y - c.y) * k; c.s += (g.s - c.s) * k;
      if (Math.abs(g.x - c.x) * c.s > 0.3 || Math.abs(g.y - c.y) * c.s > 0.3 || Math.abs(g.s - c.s) / c.s > 0.002) anim = true;
    }
    const camAnim = anim || this.touch.size > 0;
    this.zooming = Math.abs(this.goal.s - this.cam.s) / this.cam.s > 0.002;
    const now = performance.now();
    for (const m of this.members()) {
      const a = this.at(m, now); this.disp[m.name] = { x: a.x, y: a.y, o: a.o, map: m.pos.map }; if (a.moving) anim = true;
    }
    for (const k in this.mobDisp) {
      const d = this.mobDisp[k], u = Math.min(1, (now - d.t0) / 800), e = u * (2 - u);    // ease-out over 0.8 s
      d.x = d.fx + (d.tx - d.fx) * e; d.y = d.fy + (d.ty - d.fy) * e; if (u < 1) anim = true;
    }
    if (this.follow && this.mode === "local") this.fit(false, true);
    if (this.labAnim) anim = true;
    if (this.dirty || anim) this.draw();
    this.dirty = false;
    const combat = this.members().some(m => flag(m, "c") && !flag(m, "d"));
    // the camera's own glide and a finger on the map at the display's rate; units gliding and labels settling at
    // ~30 fps (half the GPU work on a phone, and the eye does not see it at walking speed)
    if (anim && camAnim) this.raf = requestAnimationFrame(() => this.frame());
    else if (anim) { this.raf = -1; setTimeout(() => { this.raf = requestAnimationFrame(() => this.frame()); }, 28); }
    else if (combat) setTimeout(() => this.invalidate(), 66);   // the combat pulse at ~15 fps, not 60
  }

  /** The map under the units, from a cached bitmap: the vector / image map is drawn into an offscreen canvas with a
   *  margin round the screen and only re-drawn when the map, zoom or data change or the view leaves the margin.
   *  Panning (follow mode moves the camera every frame) is then one drawImage instead of thousands of path fills. */
  drawBase(map, ref) {
    const W = this.W, H = this.H, d = this.cv.width / Math.max(1, W), s = this.cam.s;
    const at = ref ? ref.pos : { x: this.cam.x, y: this.cam.y };
    const own = this.areaAt(map, at.x, at.y, ref?.zone);
    const key = [map, this.style, this.mode, own?.src, map > 1 && ref ? Math.round((ref.pos.z || 0) / 3) : 0, W, H, d].join("|");
    const b = this.base;
    if (b && b.key === key) {
      const r = s / b.s, [X, Y] = this.toS(b.x0, b.y0), w = b.W * r, h = b.H * r;
      const scaleOk = Math.abs(r - 1) < 0.001 || (this.zooming && r > 0.85 && r < 1.18);
      if (scaleOk && X <= 0 && Y <= 0 && X + w >= W && Y + h >= H) {
        this.g.drawImage(b.cv, X, Y, w, h); this.vecOn = b.vecOn; return own;
      }
    }
    const M = Math.round(Math.min(420, Math.max(W, H) * 0.35)), BW = W + 2 * M, BH = H + 2 * M;
    const cv = b?.cv || document.createElement("canvas");
    if (cv.width !== Math.round(BW * d) || cv.height !== Math.round(BH * d)) { cv.width = Math.round(BW * d); cv.height = Math.round(BH * d); }
    const g = cv.getContext("2d", { alpha: false }); g.setTransform(d, 0, 0, d, 0, 0);
    g.fillStyle = "#101012"; g.fillRect(0, 0, BW, BH);
    const keep = [this.g, this.W, this.H]; this.g = g; this.W = BW; this.H = BH;
    let ownB;
    try { ownB = this.drawLayers(map, ref); } finally { [this.g, this.W, this.H] = keep; }
    const [x0, y0] = (() => { this.W = BW; this.H = BH; const w = this.toW(0, 0); this.W = keep[1]; this.H = keep[2]; return w; })();
    // a map still loading is not cached as final: draw it again next frame
    this.base = { key: this.vecLoading ? null : key, cv, s, x0, y0, W: BW, H: BH, vecOn: this.vecOn };
    this.g.drawImage(cv, -M, -M, BW, BH);
    return ownB;
  }

  drawLayers(map, ref) {
    const g = this.g, W = this.W, H = this.H;
    const at = ref ? ref.pos : { x: this.cam.x, y: this.cam.y };
    const own = this.areaAt(map, at.x, at.y, ref?.zone);
    // the continent (dim) under the party's own zone or city map
    const layers = this.areas.filter(a => a.map === map && !a.area && !a.dungeon);
    if (own) layers.push(own);
    this.vecLoading = false;
    if (this.style === "vec" && this.vec.has(map)) { if (this.vec.draw(g, this, map, ref)) { this.vecOn = true; return own; } this.vecLoading = true; }
    this.vecOn = false;
    let drew = false;
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
    for (const a of layers) {
      const im = this.image(a.src); if (!im) continue;
      const [l, t] = this.toS(a.top, a.left), w = (a.left - a.right) * this.cam.s, h = (a.top - a.bottom) * this.cam.s;
      if (l > W || t > H || l + w < 0 || t + h < 0) continue;
      // crop to the visible part: never a 40,000 px wide scaled image per frame
      const x0 = Math.max(0, l), y0 = Math.max(0, t), x1 = Math.min(W, l + w), y1 = Math.min(H, t + h);
      const sx = ((x0 - l) / w) * im.naturalWidth, sy = ((y0 - t) / h) * im.naturalHeight;
      const sw = ((x1 - x0) / w) * im.naturalWidth, sh = ((y1 - y0) / h) * im.naturalHeight;
      if (sw < 0.5 || sh < 0.5) continue;
      g.globalAlpha = a.area || a.dungeon ? 1 : 0.5;
      g.drawImage(im, sx, sy, sw, sh, x0, y0, x1 - x0, y1 - y0);
      g.globalAlpha = 1; drew = true;
    }
    if (drew) { g.fillStyle = this.mode === "zone" ? "rgba(10,10,12,.15)" : "rgba(10,10,12,.38)"; g.fillRect(0, 0, W, H); }
    else {
      const step = [5, 10, 25, 50, 100, 250, 500, 1000].find(v => v * this.cam.s > 40) || 1000;
      g.strokeStyle = "rgba(255,255,255,.05)"; g.lineWidth = 1; g.beginPath();
      const [wx0, wy0] = this.toW(0, 0), [wx1, wy1] = this.toW(W, H);
      for (let y = Math.floor(wy1 / step) * step; y <= wy0; y += step) { const [X] = this.toS(0, y); g.moveTo(X, 0); g.lineTo(X, H); }
      for (let x = Math.floor(wx1 / step) * step; x <= wx0; x += step) { const [, Y] = this.toS(x, 0); g.moveTo(0, Y); g.lineTo(W, Y); }
      g.stroke();
    }
    return own;
  }

  /** A line from (x1,y1) to (x2,y2) with an arrowhead at the end, stopping `gap` px short; dark halo for contrast. */
  arrow(x1, y1, x2, y2, col, w, head, gap, dashed, side = 0) {
    const g = this.g, dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy); if (L < gap + 14) return;
    const ux = dx / L, uy = dy / L;
    // shift sideways so "mob hits us" and "we hit the mob" between the same pair run side by side, not on top
    x1 += -uy * side; y1 += ux * side; x2 += -uy * side; y2 += ux * side;
    const ex = x2 - ux * gap, ey = y2 - uy * gap, sx = x1 + ux * 13, sy = y1 + uy * 13;
    for (const [c, lw] of [["rgba(0,0,0,.6)", w + 2.5], [col, w]]) {
      g.setLineDash(dashed ? [6, 4] : []); g.strokeStyle = c; g.lineWidth = lw; g.lineCap = "round";
      g.beginPath(); g.moveTo(sx, sy); g.lineTo(ex - ux * head * 0.6, ey - uy * head * 0.6); g.stroke();
    }
    g.setLineDash([]);
    const hx = -uy, hy = ux;
    g.beginPath(); g.moveTo(ex, ey); g.lineTo(ex - ux * head * 1.6 + hx * head, ey - uy * head * 1.6 + hy * head);
    g.lineTo(ex - ux * head * 1.6 - hx * head, ey - uy * head * 1.6 - hy * head); g.closePath();
    g.fillStyle = "rgba(0,0,0,.6)"; g.lineWidth = 2.5; g.strokeStyle = "rgba(0,0,0,.6)"; g.stroke(); g.fillStyle = col; g.fill();
  }

  pill(lines, X, Y, fg, bg, placed, align, force) {
    const g = this.g; g.font = FONT; const w1 = g.measureText(lines[0]).width;
    let w2 = 0; if (lines[1]) { g.font = FONT_S; w2 = g.measureText(lines[1]).width; }
    const w = Math.max(w1, w2) + 12, h = lines[1] ? 29 : 17, x = align === "c" ? X - w / 2 : X, y = Y - (lines[1] ? 8.5 : h / 2);
    const box = [x, y, x + w, y + h];
    if (!force) { for (const b of placed) if (box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1]) return false; placed.push(box); }
    g.fillStyle = bg; g.beginPath(); g.roundRect(x, y, w, h, 6); g.fill();
    g.fillStyle = fg; g.font = FONT; g.fillText(lines[0], x + 6, y + 12.5);
    if (lines[1]) { g.font = FONT_S; g.fillStyle = "rgba(235,235,245,.62)"; g.fillText(lines[1], x + 6, y + 24.5); }
    return true;
  }
  box(lines, X, Y, align) {
    const g = this.g; g.font = FONT; let w = g.measureText(lines[0]).width;
    if (lines[1]) { g.font = FONT_S; w = Math.max(w, g.measureText(lines[1]).width); }
    w += 12; const h = lines[1] ? 29 : 17, x = align === "c" ? X - w / 2 : X, y = Y - (lines[1] ? 8.5 : h / 2);
    return [x, y, x + w, y + h];
  }

  draw() {
    const g = this.g, W = this.W, H = this.H; this.hits = [];
    g.fillStyle = "#101012"; g.fillRect(0, 0, W, H);
    const sc = this.scene; if (!sc) return;
    const ms = this.members(), map = this.mapId ?? ms[0]?.pos.map; if (map == null) return;
    const ref = ms.find(m => m.pos.map === map);
    const own = this.drawBase(map, ref);
    this.zone = { own, ref };
    // the HUD boxes labels must avoid: read from the DOM at most twice a second (a layout read every frame is costly)
    const nowT = performance.now();
    if (!this.hud || nowT - this.hud.t > 500) {
      const c = this.cv.getBoundingClientRect(), list = [];
      for (const el of document.querySelectorAll(".hud>*,.legend,.zoom,.player:not([hidden]),.bookov:not([hidden])")) {
        const r = el.getBoundingClientRect(); list.push([r.left - c.left - 4, r.top - c.top - 4, r.right - c.left + 4, r.bottom - c.top + 4]);
      }
      this.hud = { t: nowT, list };
    }
    const placed = this.hud.list.map(b => [...b]);
    if (this.vecOn) this.vec.labels(g, this, map, [...placed], (l, X, Y, fg, bg, pl, al) => this.pill(l, X, Y, fg, bg, pl, al));
    // a grinding loop (plan.loop): the tour the party walks round, a closed dashed line with small arrows and the turn
    // order, so the ground reads as a path with a band, not as one big circle
    if ((sc.loop || []).length > 1) {
      const P = sc.loop.map(q => this.toS(q.x, q.y));
      g.save(); g.lineCap = "round"; g.lineJoin = "round"; g.setLineDash([8, 6]);
      g.beginPath(); P.forEach(([X, Y], i) => i ? g.lineTo(X, Y) : g.moveTo(X, Y)); g.closePath();
      g.strokeStyle = "rgba(0,0,0,.45)"; g.lineWidth = 5; g.stroke();
      g.strokeStyle = "rgba(100,210,255,.8)"; g.lineWidth = 2.2; g.stroke(); g.setLineDash([]);
      for (let i = 0; i < P.length; i++) {
        const [X, Y] = P[i], [X2, Y2] = P[(i + 1) % P.length], a = Math.atan2(Y2 - Y, X2 - X), mx = (X + X2) / 2, my = (Y + Y2) / 2;
        if (Math.hypot(X2 - X, Y2 - Y) > 40) {
          g.beginPath(); g.moveTo(mx + 6 * Math.cos(a), my + 6 * Math.sin(a));
          g.lineTo(mx + 6 * Math.cos(a + 2.5), my + 6 * Math.sin(a + 2.5)); g.lineTo(mx + 6 * Math.cos(a - 2.5), my + 6 * Math.sin(a - 2.5));
          g.closePath(); g.fillStyle = "rgba(100,210,255,.9)"; g.fill();
        }
        g.beginPath(); g.arc(X, Y, 7, 0, 7); g.fillStyle = "rgba(20,60,90,.9)"; g.fill(); g.lineWidth = 1.5; g.strokeStyle = "rgba(100,210,255,.9)"; g.stroke();
        g.fillStyle = "#fff"; g.font = "700 9px system-ui"; g.textAlign = "center"; g.fillText(String(i + 1), X, Y + 3); g.textAlign = "start";
      }
      g.restore();
    }
    // the route book ahead (user 17:50): from the party through each coming step's places, faint and dashed;
    // the current step's places in blue, later ones grey, each with its step number
    if ((sc.route || []).length) {
      const lead = ms.find(m => m.pos.map === map && m.role === "tank") || ms.find(m => m.pos.map === map);
      const d0 = lead && (this.disp[lead.name] || lead.pos);
      // a route crosses a door or a portal: its next places are another map's coordinates, drawn here they would be
      // a long false line across this map; the route stops at the first jump over ROUTE_JUMP_YD from the place before
      const keep = []; let prev = d0 || null;
      for (const q of sc.route) {
        if (prev && Math.hypot(q.x - prev.x, q.y - prev.y) > ROUTE_JUMP_YD) break;
        keep.push(q); prev = q;
      }
      const P = keep.map(q => ({ q, s: this.toS(q.x, q.y) }));
      if (P.length) {
      g.save(); g.setLineDash([3, 6]); g.lineWidth = 2; g.lineCap = "round";
      g.beginPath();
      if (d0) { const [X0, Y0] = this.toS(d0.x, d0.y); g.moveTo(X0, Y0); } else g.moveTo(P[0].s[0], P[0].s[1]);
      for (const p of P) g.lineTo(p.s[0], p.s[1]);
      g.strokeStyle = "rgba(0,0,0,.45)"; g.lineWidth = 4; g.stroke();
      g.strokeStyle = "rgba(235,235,245,.55)"; g.lineWidth = 2; g.stroke();
      g.restore();
      let last = null;
      for (const p of P) {
        const [X, Y] = p.s, col = p.q.cur ? "10,132,255" : "200,200,210";
        if (X < -60 || Y < -60 || X > W + 60 || Y > H + 60) continue;
        if (p.q.r > 0) { const r = p.q.r * this.cam.s; g.setLineDash([5, 6]); g.lineWidth = 1.5; g.strokeStyle = `rgba(${col},.6)`; g.beginPath(); g.arc(X, Y, r, 0, 7); g.stroke(); g.setLineDash([]); }
        g.beginPath(); g.arc(X, Y, 8, 0, 7); g.fillStyle = `rgba(${col},${p.q.cur ? .9 : .55})`; g.fill();
        g.lineWidth = 1.5; g.strokeStyle = "rgba(0,0,0,.6)"; g.stroke();
        if (last !== p.q.step) { g.fillStyle = "#fff"; g.font = "700 10px system-ui"; g.textAlign = "center"; g.fillText(String(p.q.step), X, Y + 3.5); g.textAlign = "start"; }
        last = p.q.step;
      }
      }
    }
    // the plan's marks: a dashed ring and its label (a goal area, a meeting point)
    for (const k of sc.marks || []) {
      if (k.map != null && k.map !== map) continue;
      const [X, Y] = this.toS(k.x, k.y), r = Math.max(10, (k.r || 0) * this.cam.s);
      if (X < -r - 50 || Y < -r - 50 || X > W + r + 50 || Y > H + r + 50) continue;
      if (k.soft) {   // one disc of a ground's shape: a faint fill only (many overlap; their union reads as the area)
        g.beginPath(); g.arc(X, Y, r, 0, 7); g.fillStyle = "rgba(10,132,255,.06)"; g.fill(); continue;
      }
      const c = k.bad ? "255,69,58" : "10,132,255";   // bad = a place to keep out of (red), else a goal / meeting point
      g.setLineDash(k.bad ? [4, 4] : [7, 5]); g.lineWidth = k.bad ? 1.5 : 2; g.strokeStyle = `rgba(${c},.8)`; g.fillStyle = `rgba(${c},${k.bad ? .1 : .07})`;
      g.beginPath(); g.arc(X, Y, r, 0, 7); g.fill(); g.stroke(); g.setLineDash([]);
      if (!k.bad) { g.beginPath(); g.arc(X, Y, 4, 0, 7); g.fillStyle = "#0a84ff"; g.fill(); }
      if (k.label && (!k.bad || r > 18)) this.pill([k.label, ""], X, Y - Math.min(r, 60) - 12, "#fff", `rgba(${c},.9)`, placed, "c", !k.bad);
    }
    // trails (alpha bands: 6 strokes per member instead of one per segment)
    for (const m of ms) {
      const tr = (sc.trails?.[m.name] || []).filter(p => p[2] === map); if (tr.length < 2) continue;
      g.lineWidth = 2.4; g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = color(m);
      const B = 6, n = tr.length;
      for (let b = 0; b < B; b++) {
        const i0 = Math.floor((b * (n - 1)) / B), i1 = Math.floor(((b + 1) * (n - 1)) / B); if (i1 <= i0) continue;
        g.globalAlpha = 0.1 + (0.45 * (b + 1)) / B; g.beginPath();
        for (let i = i0; i <= i1; i++) { const [X, Y] = this.toS(tr[i][0], tr[i][1]); i === i0 ? g.moveTo(X, Y) : g.lineTo(X, Y); }
        g.stroke();
      }
      g.globalAlpha = 1;
    }
    // members at their true (interpolated) spots, overlap allowed; their names go out on callout lines that fan
    // out from the group like a burst, each kept on its side between frames and gliding when it must move
    const pts = ms.filter(m => m.pos.map === map).map(m => { const d = this.disp[m.name] || m.pos, [X, Y] = this.toS(d.x, d.y); return { m, X, Y, o: d.o ?? m.pos.o }; });
    const mlab = m => { const c = clsOf(m), st = status(m); return [`${SHORT[m.name]} ${c[0]}${st[2] === "g" || st[2] === "d" ? " · " + st[0] : ""}`, c[1]]; };
    for (const p of pts) placed.push([p.X - 16, p.Y - 16, p.X + 16, p.Y + 16]);
    for (const o of sc.mobs || []) { const d = this.mobDisp[o._k] || o, [X, Y] = this.toS(d.x, d.y); if (X > -20 && Y > -20 && X < W + 20 && Y < H + 20) placed.push([X - 6, Y - 6, X + 6, Y + 6]); }
    const free = b => !placed.some(q => b[0] < q[2] && b[2] > q[0] && b[1] < q[3] && b[3] > q[1]);
    const clusters = [];
    for (const p of pts) { const c = clusters.find(c => Math.hypot(c.X - p.X, c.Y - p.Y) < 34); if (c) { c.ps.push(p); c.X = c.ps.reduce((a, q) => a + q.X, 0) / c.ps.length; c.Y = c.ps.reduce((a, q) => a + q.Y, 0) / c.ps.length; } else clusters.push({ X: p.X, Y: p.Y, ps: [p] }); }
    const ANG = [90, 270, 0, 180, 45, 135, 315, 225, 22, 158, 338, 202].map(a => (a * Math.PI) / 180);   // screen angles: 90 = below
    this.labAnim = false;
    for (const c of clusters) {
      const n = c.ps.length, R = n > 1 ? 44 + 7 * n : 34, used = [];
      c.ps.sort((a, b) => a.m.name.localeCompare(b.m.name));
      for (const p of c.ps) {
        const lab = mlab(p.m), prev = this.lab[p.m.name];
        const spot = a => { const bx = this.box(lab, 0, 0, "c"), hw = (bx[2] - bx[0]) / 2, hh = (bx[3] - bx[1]) / 2;
          const x = c.X + Math.cos(a) * (R + hw * Math.abs(Math.cos(a))), y = c.Y + Math.sin(a) * (R + hh * Math.abs(Math.sin(a))) - 6; return [x, y]; };
        const ok = a => !used.some(u => Math.abs(Math.atan2(Math.sin(a - u), Math.cos(a - u))) < 0.5) && free(this.box(lab, ...spot(a), "c"));
        let ang = prev && ok(prev.ang) ? prev.ang : null;
        if (ang == null) { const order = prev ? [...ANG].sort((a, b) => Math.abs(Math.atan2(Math.sin(a - prev.ang), Math.cos(a - prev.ang))) - Math.abs(Math.atan2(Math.sin(b - prev.ang), Math.cos(b - prev.ang)))) : ANG;
          ang = order.find(ok) ?? order.find(a => !used.includes(a)) ?? ANG[0]; }
        used.push(ang);
        const [tx, ty] = spot(ang), L = prev || { x: tx, y: ty };
        const jump = Math.hypot(L.x - tx, L.y - ty) > 400;
        const lx = jump ? tx : L.x + (tx - L.x) * 0.22, ly = jump ? ty : L.y + (ty - L.y) * 0.22;
        if (Math.hypot(lx - tx, ly - ty) > 0.5) this.labAnim = true;
        this.lab[p.m.name] = { ang, x: lx, y: ly };
        p.LX = lx; p.LY = ly; placed.push(this.box(lab, lx, ly, "c"));
      }
    }
    // creatures
    const mobs = sc.mobs || [];
    const atk = new Set(ms.flatMap(m => (m.attackers || []).map(x => x.name)));
    const tgt = new Set(ms.map(m => m.tgt?.name).filter(Boolean));
    const near = (name, m, max = 70) => { let b = null, bd = 1e9; for (const o of mobs) { if (o.name !== name || !o.alive) continue; const d = Math.hypot(o.x - m.pos.x, o.y - m.pos.y); if (d < bd) { bd = d; b = o; } } return bd < max ? b : null; };
    // who hits whom: collected now, drawn on top of the dots (arrows, see arrow())
    const fights = [];
    for (const p of pts) {
      const m = p.m;
      // by id when the feed has ids (member.gid / tgt_id, mob.id / target_id): the mob that really hits him, the one he
      // really targets; by name only without ids, and then only a near one (a same-named mob elsewhere is not it)
      if (m.gid && mobs.some(o => o.target_id)) {
        for (const o of mobs) if (o.alive && o.target_id === m.gid) fights.push({ kind: "in", o: this.mobDisp[o._k] || o, p, mid: String(o.id ?? "") });
      } else for (const x of m.attackers || []) { const o = near(x.name, m, 40); if (o) fights.push({ kind: "in", o: this.mobDisp[o._k] || o, p, mid: String(o.id ?? "") }); }
      if (m.tgt?.name && !/[dg]/.test(m.flags || "")) {
        const o = m.tgt_id ? mobs.find(q => q.alive && String(q.id) === m.tgt_id) : near(m.tgt.name, m, 40);
        if (o) fights.push({ kind: "out", o: this.mobDisp[o._k] || o, p, c: color(m), mid: String(o.id ?? "") });
      }
    }
    const labels = [];
    // "fighting us" by the very mobs in the fights above (ids), not by name: with seven same-named mobs in view only
    // the one that hits / is targeted is lit (by name only when the feed has no ids at all)
    const hotIds = new Set(fights.map(f => f.mid).filter(Boolean));
    const byIds = mobs.some(o => o.id != null) && hotIds.size > 0;
    const gidName = new Map(ms.filter(m => m.gid).map(m => [String(m.gid), m.name]));
    for (const o of mobs) {
      const dm = this.mobDisp[o._k] || o, [X, Y] = this.toS(dm.x, dm.y); if (X < -30 || Y < -30 || X > W + 30 || Y > H + 30) continue;
      const hot = o.alive && (byIds ? hotIds.has(String(o.id)) : (atk.has(o.name) || tgt.has(o.name))), r = (o.kind === "player" ? 3.6 : 4.4) * (o.elite ? 1.25 : 1) * (hot ? 1.35 : 1);
      if (o.kind !== "creature" && o.kind !== "player") {
        // objects (herbs, chests, quest items): a small teal diamond
        g.beginPath(); g.moveTo(X, Y - 5.5); g.lineTo(X + 5.5, Y); g.lineTo(X, Y + 5.5); g.lineTo(X - 5.5, Y); g.closePath();
        g.fillStyle = "rgba(0,0,0,.6)"; g.fill(); g.beginPath(); g.moveTo(X, Y - 4); g.lineTo(X + 4, Y); g.lineTo(X, Y + 4); g.lineTo(X - 4, Y); g.closePath(); g.fillStyle = "#64d2ff"; g.fill();
      } else if (!o.alive) {
        // dead: a grey cross; killed by us and still lootable: a gold ring (loot waiting)
        const k = 4.2;
        g.strokeStyle = "rgba(0,0,0,.7)"; g.lineWidth = 4; g.beginPath(); g.moveTo(X - k, Y - k); g.lineTo(X + k, Y + k); g.moveTo(X + k, Y - k); g.lineTo(X - k, Y + k); g.stroke();
        g.strokeStyle = o.ours ? "#d1d1d6" : "#7c7c80"; g.lineWidth = 2; g.stroke();
        if (o.ours && o.loot && !o.looted) { g.strokeStyle = "#ffd60a"; g.lineWidth = 1.6; g.beginPath(); g.arc(X, Y, 8, 0, 7); g.stroke(); }
      } else {
        const c = o.kind === "player" ? "#64d2ff" : o.reaction === "hostile" ? "#ff453a" : o.reaction === "neutral" ? "#ffd60a" : "#30d158";
        if (hot) {   // fighting us right now: white ring + a soft glow
          g.beginPath(); g.arc(X, Y, r + 7, 0, 7); g.fillStyle = "rgba(255,69,58,.22)"; g.fill();
          g.beginPath(); g.arc(X, Y, r + 3.2, 0, 7); g.strokeStyle = "#fff"; g.lineWidth = 2; g.stroke();
        }
        g.beginPath(); g.arc(X, Y, r + 1.4, 0, 7); g.fillStyle = "rgba(0,0,0,.65)"; g.fill();
        g.beginPath(); g.arc(X, Y, r, 0, 7); g.fillStyle = c; g.fill();
        if (o.elite) { g.lineWidth = 1.8; g.strokeStyle = "#ffd60a"; g.beginPath(); g.arc(X, Y, r + (hot ? 5.5 : 3), 0, 7); g.stroke(); }
        if (o.hp != null && o.hp < 100) {   // a small hp arc for wounded creatures
          g.lineWidth = 2; g.strokeStyle = "rgba(0,0,0,.6)"; g.beginPath(); g.arc(X, Y, r + 9.5, 0, 7); g.stroke();
          g.strokeStyle = o.hp > 50 ? "#30d158" : o.hp > 25 ? "#ffd60a" : "#ff453a"; g.beginPath(); g.arc(X, Y, r + 9.5, -Math.PI / 2, -Math.PI / 2 + (o.hp / 100) * 2 * Math.PI); g.stroke();
        }
      }
      g.globalAlpha = 1;
      const [a, b] = names(o), re = REACT[o.reaction] || [o.reaction || "", ""];
      this.hits.push({ X, Y, r, html: `<b>${esc(a)}</b>${b ? `<div class="en">${esc(b)}</div>` : ""}<div class="r">${o.level ? "L" + o.level + " · " : ""}${o.elite ? "精英 Elite · " : ""}${o.kind !== "creature" && o.kind !== "player" ? "物体 Object（草药、箱子、任务物品等）" : o.alive ? `${re[0]} ${re[1]}${o.hp != null ? " · 血量 HP " + o.hp + "%" : ""}${hot ? " · <b style='color:#ff6961'>正在和我们打 Fighting us</b>" : ""}` : (o.ours ? "被我们打死 Killed by us" + (o.loot && !o.looted ? " · 还没拾取 Loot waiting" : o.looted ? " · 已拾取 Looted" : "") : "已死 Dead")}</div>` +
        (o.target ? `<div class="r">目标 Target：${esc(gidName.get(String(o.target_id)) || (o.target === "you" ? "?" : o.target))}</div>` : "") + (o.dist != null ? `<div class="r">离 ${esc(SHORT[sc.mobs_from] || "")} ${Math.round(o.dist)} 码 yd</div>` : "") });
      if (o.alive && o.reaction !== "friendly" && (o.kind === "creature" || o.kind === "player")) labels.push({ o, X, Y, r, hot });
    }
    const tgtBy = new Map();
    for (const f of fights) {
      const [ox, oy] = this.toS(f.o.x, f.o.y);
      if (f.kind === "in") this.arrow(ox, oy, f.p.X, f.p.Y, "#ff453a", 2.6, 8, 15, false, 4);            // creature -> member: red
      else {
        const k = (tgtBy.get(f.o) || 0); tgtBy.set(f.o, k + 1);
        this.arrow(f.p.X, f.p.Y, ox, oy, f.c, 2, 7, 7 + 3 * k, true, 4);                       // member -> its target: class colour, dashed
        g.beginPath(); g.arc(ox, oy, 8 + 3 * k, 0, 7); g.strokeStyle = f.c; g.lineWidth = 2; g.stroke();   // ring per member on the target
      }
    }
    labels.sort((p, q) => q.hot - p.hot || (p.o.dist || 0) - (q.o.dist || 0));
    let n = 0;
    for (const L of labels) {
      if (!L.hot && (this.cam.s < 1.6 || n > 36)) continue;
      const [a, b] = names(L.o), lv = L.o.level ? "L" + L.o.level + " " : "", hp = L.o.hp != null && L.o.hp < 100 ? "  " + L.o.hp + "%" : "";
      const lines = L.hot || this.cam.s > 3 ? [lv + a + hp, b] : [lv + a + (L.o.zh ? "" : b) + hp];
      if (this.pill(lines, L.X + L.r + 5, L.Y, L.hot ? "#fff" : "rgba(235,235,245,.9)", L.hot ? "rgba(255,69,58,.8)" : "rgba(0,0,0,.6)", placed)) n++;
    }
    // corpses and corpse runs
    for (const m of ms) {
      if (!m.corpse || m.corpse.map !== map || !/[dg]/.test(m.flags || "")) continue;
      const [X, Y] = this.toS(m.corpse.x, m.corpse.y);
      if (flag(m, "g") && m.pos.map === map) {
        const p = pts.find(q => q.m === m) || { X, Y };
        g.setLineDash([6, 5]); g.strokeStyle = "#bf5af2"; g.lineWidth = 2; g.beginPath(); g.moveTo(p.X, p.Y); g.lineTo(X, Y); g.stroke(); g.setLineDash([]);
        const dist = Math.round(Math.hypot(m.corpse.x - m.pos.x, m.corpse.y - m.pos.y));
        this.pill([`${SHORT[m.name]} 离尸体 ${dist} 码`, `${dist} yd to corpse`], (p.X + X) / 2, (p.Y + Y) / 2, "#fff", "rgba(191,90,242,.88)", placed, "c");
      }
      g.beginPath(); g.arc(X, Y, 10, 0, 7); g.fillStyle = "rgba(0,0,0,.75)"; g.fill(); g.lineWidth = 2; g.strokeStyle = color(m); g.stroke();
      g.fillStyle = "#fff"; g.font = "bold 13px system-ui"; g.textAlign = "center"; g.fillText("✝", X, Y + 4.5); g.textAlign = "left";
      this.hits.push({ X, Y, r: 10, html: `<b>${esc(m.name)} 的尸体</b><div class="en">Corpse</div><div class="r">${flag(m, "g") ? "鬼魂正在跑尸 Ghost on the way" : "刚死，还没释放灵魂 Not released yet"}</div>` });
    }
    // member markers
    const t = performance.now() / 1000;
    for (const { m, X, Y, o: face } of pts) {
      const ghost = flag(m, "g"), dead = flag(m, "d"), c = color(m), R = 11, hp = m.hpMax ? Math.max(0, Math.min(1, m.hp / m.hpMax)) : 0;
      g.globalAlpha = ghost ? 0.55 : 1;
      if (flag(m, "c") && !dead) { const ph = (t % 1.4) / 1.4; g.beginPath(); g.arc(X, Y, R + 4 + ph * 9, 0, 7); g.strokeStyle = `rgba(255,159,10,${0.7 * (1 - ph)})`; g.lineWidth = 2; g.stroke(); }
      const o = face || 0, dx = -Math.sin(o), dy = -Math.cos(o);     // 0 = north, counter-clockwise (toward west)
      g.beginPath(); g.moveTo(X + dx * (R + 9), Y + dy * (R + 9)); g.lineTo(X + dx * R * 0.8 + dy * 6, Y + dy * R * 0.8 - dx * 6); g.lineTo(X + dx * R * 0.8 - dy * 6, Y + dy * R * 0.8 + dx * 6); g.closePath(); g.fillStyle = c; g.fill();
      g.beginPath(); g.arc(X, Y, R + 2, 0, 7); g.fillStyle = "rgba(0,0,0,.75)"; g.fill();
      g.beginPath(); g.arc(X, Y, R, 0, 7); g.fillStyle = dead ? "#2c2c2e" : c; g.fill();
      g.lineWidth = 3.2; g.strokeStyle = "rgba(0,0,0,.55)"; g.beginPath(); g.arc(X, Y, R + 4.2, 0, 7); g.stroke();
      g.strokeStyle = hp > 0.5 ? "#30d158" : hp > 0.25 ? "#ffd60a" : "#ff453a"; g.beginPath(); g.arc(X, Y, R + 4.2, -Math.PI / 2, -Math.PI / 2 + hp * 2 * Math.PI); g.stroke();
      g.fillStyle = dead ? "#ff453a" : "#111"; g.font = "700 12px system-ui"; g.textAlign = "center"; g.fillText(dead ? "✕" : SHORT[m.name], X, Y + 4.2); g.textAlign = "left";
      if (m.mount && !dead) {   // riding: a gold ring outside the hp ring and a small horse at its lower right
        g.lineWidth = 1.6; g.strokeStyle = "#ffd60a"; g.beginPath(); g.arc(X, Y, R + 7.5, 0, 7); g.stroke();
        g.beginPath(); g.arc(X + R + 4, Y + R + 3, 7.5, 0, 7); g.fillStyle = "rgba(0,0,0,.8)"; g.fill();
        g.font = "10px system-ui"; g.textAlign = "center"; g.fillText("🐎", X + R + 4, Y + R + 6.5); g.textAlign = "left";
      }
      g.globalAlpha = 1;
    }
    for (const p of pts) {
      const m = p.m, st = status(m);
      { const dx = p.LX - p.X, dy = p.LY + 6 - p.Y, L = Math.hypot(dx, dy);
        if (L > 22) { const ux = dx / L, uy = dy / L; g.strokeStyle = color(m); g.globalAlpha = 0.7; g.lineWidth = 1.3;
          g.beginPath(); g.moveTo(p.X + ux * 16, p.Y + uy * 16); g.lineTo(p.LX - ux * 10, p.LY + 6 - uy * 10); g.stroke(); g.globalAlpha = 1;
          g.beginPath(); g.arc(p.X + ux * 16, p.Y + uy * 16, 1.8, 0, 7); g.fillStyle = color(m); g.fill(); } }
      this.pill(mlab(m), p.LX, p.LY, "#fff", st[2] === "g" ? "rgba(191,90,242,.88)" : st[2] === "d" ? "rgba(255,69,58,.88)" : "rgba(0,0,0,.72)", placed, "c", true);
      const c = clsOf(m);
      this.hits.push({ X: p.X, Y: p.Y, r: 15, name: m.name, html: `<b>${esc(m.name)}</b><div class="en">${c[0]} ${c[1]} · L${m.level ?? "?"}</div><div class="r">${st[0]} ${st[1]}</div><div class="r">生命 HP ${m.hp ?? "?"}/${m.hpMax ?? "?"}</div>` + (m.tgt ? `<div class="r">目标 Target：${esc(m.tgt.zh || m.tgt.name)}</div>` : "") });
    }
    // search pin
    if (this.pin && this.pin.map === map) {
      const [X, Y] = this.toS(this.pin.x, this.pin.y);
      g.fillStyle = "#0a84ff"; g.beginPath(); g.arc(X, Y - 16, 8, Math.PI * 0.85, Math.PI * 2.15); g.lineTo(X, Y); g.closePath(); g.fill();
      g.fillStyle = "#fff"; g.beginPath(); g.arc(X, Y - 16, 3, 0, 7); g.fill();
      this.pill([this.pin.zh || this.pin.en, this.pin.zh ? this.pin.en : ""], X + 12, Y - 18, "#fff", "rgba(10,132,255,.9)", placed, null, true);
    }
    // scale bar
    const yd = [5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000].find(v => v * this.cam.s > 80) || 10000, L = yd * this.cam.s;
    const sx = Math.max(110, W - 64 - L), sy = H - (document.querySelector(".player:not([hidden])") ? 92 : 20);
    g.strokeStyle = "rgba(255,255,255,.85)"; g.lineWidth = 2; g.beginPath(); g.moveTo(sx, sy); g.lineTo(sx + L, sy); g.moveTo(sx, sy - 4); g.lineTo(sx, sy + 2); g.moveTo(sx + L, sy - 4); g.lineTo(sx + L, sy + 2); g.stroke();
    g.font = "600 11px system-ui"; g.fillStyle = "rgba(255,255,255,.88)"; g.fillText(`${yd} 码 yd  ·  北 N ↑`, sx, sy - 8);
  }
}
