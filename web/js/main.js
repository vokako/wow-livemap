// App wiring: live polling, replay, search, info strip.
import { MapView } from "./render.js";
import { renderMembers, renderEvents, renderFight, renderParty, renderPlan } from "./panel.js";
import { ORDER, SHORT, esc, hm, hms, num, sgn, setRoster } from "./util.js";

const $ = id => document.getElementById(id);
const view = new MapView($("cv"), $("tip"));
window.__view = view;   // for debugging in the console
let LIVE = null, TRAILS = {}, mode = "live", RP = null, timer = 0;

view.onFollow = v => $("bFollow").classList.toggle("on", v);
view.onTrack = () => { if (LIVE && mode === "live") renderParty(LIVE.members, view.track, pick); };
const pick = name => view.setTrack(view.track === name ? null : name);   // a second tap: the whole party again
// the legend: open on a wide screen, closed on a small one, then as the user leaves it
const lg = $("legend"), lgPref = localStorage.getItem("lm.legend");
lg.open = lgPref ? lgPref === "1" : innerWidth >= 1100 && innerHeight >= 700;
lg.addEventListener("toggle", () => localStorage.setItem("lm.legend", lg.open ? "1" : "0"));
fetch("/api/maps").then(r => r.json()).then(a => view.setAreas(a));
const ready = fetch("/api/config").then(r => r.json()).then(c => { setRoster(c.roster || []); if (c.title) { $("brandT").textContent = c.title; document.title = c.title + " · 实时地图 Live Map"; } });

/* ---------- controls ---------- */
$("bLocal").onclick = () => { $("bLocal").classList.add("on"); $("bZone").classList.remove("on"); view.pinMap = null; view.setTrack(null); view.setMode("local"); };
$("bZone").onclick = () => { $("bZone").classList.add("on"); $("bLocal").classList.remove("on"); view.pinMap = null; view.setMode("zone"); };
const styleBtns = () => { $("sVec").classList.toggle("on", view.style === "vec"); $("sImg").classList.toggle("on", view.style !== "vec"); };
$("sVec").onclick = () => { view.setStyle("vec"); styleBtns(); };
$("sImg").onclick = () => { view.setStyle("img"); styleBtns(); };
styleBtns();
$("bFollow").onclick = () => { view.pinMap = null; view.setFollow(!view.follow); };
$("zin").onclick = () => view.zoomAt(1.4, view.W / 2, view.H / 2);
$("zout").onclick = () => view.zoomAt(1 / 1.4, view.W / 2, view.H / 2);
/* phones: the view menu, the search icon and the details sheet keep the map free */
const hud = document.querySelector(".hud");
$("moreBtn").onclick = e => { e.stopPropagation(); hud.classList.toggle("more"); };
$("ctl").addEventListener("click", e => { if (e.target.closest("button")) setTimeout(() => hud.classList.remove("more"), 150); });
$("searchIc").addEventListener("click", () => { $("searchBox").classList.add("open"); $("q").focus(); });
$("q").addEventListener("focus", () => $("searchBox").classList.add("open"));
$("q").addEventListener("blur", () => setTimeout(() => { if (!$("q").value) $("searchBox").classList.remove("open"); }, 200));
$("sheetBtn").onclick = () => document.body.classList.toggle("sheet");
$("sheetBtn2").onclick = () => document.body.classList.toggle("sheet");
document.querySelector(".title").addEventListener("click", () => { if (innerWidth <= 900) document.body.classList.add("sheet"); });
$("sheetClose").onclick = () => document.body.classList.remove("sheet");
$("mLive").onclick = () => setMode("live");
$("mReplay").onclick = () => setMode("replay");

function setMode(m) {
  mode = m; $("mLive").classList.toggle("on", m === "live"); $("mReplay").classList.toggle("on", m === "replay");
  $("player").hidden = m !== "replay"; $("rpPanel").hidden = m !== "replay";
  if (m === "replay") $("legend").open = false;
  if (m === "replay") { loadSegments(); if (!RP) loadReplay(Date.now() / 1000 - 1800, Date.now() / 1000); else showFrame(); }
  else { stopPlay(); if (LIVE) apply(LIVE); }
  view.invalidate();
}

/* ---------- live ---------- */
async function poll() {
  clearTimeout(timer);
  try {
    const r = await fetch("/api/live", { cache: "no-store" }); LIVE = await r.json();
    if (mode === "live") apply(LIVE);
    stats(LIVE);
  } catch (e) { $("empty").style.display = "flex"; $("empty").textContent = "连不上服务 · Server unreachable (is server/app.py running?)"; }
  timer = setTimeout(poll, document.hidden ? 5000 : 1000);
}
async function pollTrails() {
  try { TRAILS = await (await fetch("/api/trails", { cache: "no-store" })).json(); if (mode === "live" && LIVE) apply(LIVE); } catch (e) { /* next round */ }
  setTimeout(pollTrails, document.hidden ? 30000 : 10000);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) poll(); });

function apply(L) {
  const sc = { members: L.members, mobs: L.mobs, trails: TRAILS, mobs_from: L.mobs_from,
    marks: [...(L.plan?.marks || []), ...(L.plan?.engine_marks || [])], route: L.plan?.book_route || [], loop: L.plan?.loop || [] };
  view.setScene(sc);
  $("empty").style.display = L.members.some(m => m.pos) ? "none" : "flex";
  if (!L.members.some(m => m.pos)) $("empty").textContent = "还没有位置数据 · No positions yet";
  renderMembers(L.members, L.now, L.info);
  renderParty(L.members, view.track, pick);
  renderPlan(L.plan);
  renderFight(L.members, false);
  renderEvents(L.events);
  title(L.members);
  const oa = L.now - L.obs_at, la = L.now - L.mobs_at, lim = L.source === "api" ? 2 * (L.look_period || 10) + 5 : 15;
  $("live").className = "live" + (oa > 4 * lim ? " dead" : oa > lim ? " stale" : "");
  $("liveT").textContent = !L.obs_at ? "没有位置数据 · no data" : oa >= lim ? `停在 ${Math.round(oa)} 秒前 · stale ${Math.round(oa)} s`
    : L.source === "api" ? "实时 Live · 游戏接口 API" : "实时 Live · 观战 spectator";
  $("mobT").textContent = L.mobs_at ? `周围 ${L.mobs.length} 个单位 units · ${SHORT[L.mobs_from] ? SHORT[L.mobs_from] + " 的视野 view" : "全队视野 party view"}${la > 25 ? ` · ${Math.round(la)} s` : ""}` : "";
  $("foot").textContent = (L.source === "api" ? "数据来自游戏接口 party / look（没有观战流时没有鬼魂、目标和施法信息）。Data from the game API (no ghosts, targets or casts without a spectator stream). " : "") +
    (L.look_err ? "出错 error：" + L.look_err + " · " : "") + `每 ${L.look_period || 10} 秒读一次（没人看时更慢，服务器忙时 120 秒）。One read every ${L.look_period || 10} s (slower when nobody watches or the server is busy).`;
}

function title(members) {
  const z = view.zone, ref0 = z?.ref || members.find(m => m.pos);
  const away = !ref0 || ref0.pos.map !== view.mapId;            // looking at another map (a search result)
  const a = z?.own || (away ? view.areas.find(q => q.map === view.mapId && q.dungeon) : null), ref = away ? null : ref0;
  const zh = a?.name_zh || ref?.zone_zh || "", en = (away ? a?.name : ref?.zone) || a?.name || "";
  $("zoneZh").textContent = zh || en || "—"; $("zoneEn").textContent = zh && en ? en : "";
}

function stats(L) {
  const i = L.info || {}, ms = L.members || [];
  const lv = ms.filter(m => m.level).map(m => m.level), avg = lv.length ? lv.reduce((a, b) => a + b, 0) / lv.length : null;
  const alive = ms.filter(m => m.pos && !/[dg]/.test(m.flags || "")).length, fight = ms.filter(m => /c/.test(m.flags || "")).length;
  const cells = [
    ["总分 Score", num(i.score)], ["排名 Rank", i.rank ? `${i.rank} / ${i.of}` : "—"],
    ["距上一名 Gap", i.next_gap != null ? num(i.next_gap) : "—"],
    ["近 1 小时 Pts/h", sgn(i.pts_h1), (i.pts_h1 || 0) > 0], ["近 6 小时 Pts/h", sgn(i.pts_h6), (i.pts_h6 || 0) > 0],
    ["平均等级 Avg level", avg ? avg.toFixed(1) : "—"],
    ["存活 Alive", `${alive} / ${ms.length}`], ["战斗中 In combat", String(fight)],
  ];
  for (const c of i.cells || []) cells.push([c[0], c[1], c[2], c[3]]);   // cells from an --ext module ([label, value, up, wide])
  const html = cells.filter(c => (c[1] !== "—" && c[1] !== "") || !/Score|Rank|Gap|Pts/.test(c[0])).map(c => `<div class="st${c[3] ? " wide" : ""}"><span class="k">${c[0]}</span><span class="v${c[2] ? " up" : ""}">${esc(c[1])}</span></div>`).join("");
  if ($("stats")._h !== html) { $("stats").innerHTML = html; $("stats")._h = html; }
}

/* ---------- search ---------- */
let sTimer = 0, sRes = [], sSel = -1;
const TY = { zone: "区域 Zone", place: "地点 Place", dungeon: "副本 Dungeon", door: "副本入口 Entrance", npc: "NPC" };
$("q").addEventListener("input", () => { clearTimeout(sTimer); sTimer = setTimeout(search, 180); });
$("q").addEventListener("keydown", e => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); sSel = Math.max(0, Math.min(sRes.length - 1, sSel + (e.key === "ArrowDown" ? 1 : -1))); drawRes(); }
  else if (e.key === "Enter" && sRes.length) go(sRes[Math.max(0, sSel)]);
  else if (e.key === "Escape") { $("results").hidden = true; $("q").blur(); }
});
document.addEventListener("click", e => { if (!e.target.closest(".search")) $("results").hidden = true; });
async function search() {
  const q = $("q").value.trim(); if (!q) { $("results").hidden = true; return; }
  sRes = await (await fetch("/api/search?q=" + encodeURIComponent(q))).json(); sSel = 0; drawRes();
}
function drawRes() {
  const box = $("results");
  box.innerHTML = sRes.length ? sRes.map((r, i) => `<div class="res${i === sSel ? " sel" : ""}" data-i="${i}"><span class="ty">${TY[r.type] || r.type}</span>
    <span class="a">${esc(r.zh || r.en)}</span><span class="b">${r.zh ? esc(r.en) : ""}${r.svc?.length ? " · " + esc(r.svc.join("、")) : ""}${r.lvl ? " · L" + r.lvl.join("-") : ""}</span></div>`).join("")
    : `<div class="res"><span class="ty">—</span><span class="a">没有结果</span><span class="b">No results</span></div>`;
  box.hidden = false;
  box.querySelectorAll(".res[data-i]").forEach(n => (n.onclick = () => go(sRes[+n.dataset.i])));
}
function go(r) {
  $("results").hidden = true;
  let s = view.cam.s;
  if (r.box) { const [t, b, l, rr] = r.box; s = Math.min(view.W / (l - rr), view.H / (t - b)) * 0.92; }
  else s = Math.max(s, Math.min(view.W, view.H) / 400);
  view.pin = { map: r.map, x: r.x, y: r.y, zh: r.zh, en: r.en };
  view.lookAt(r.map, r.x, r.y, s);
}

/* ---------- replay ---------- */
let playing = false, speed = 16, rpT = 0, lastTick = 0, playTimer = 0;
$("pp").onclick = () => (playing ? stopPlay() : startPlay());
$("scrub").addEventListener("input", () => { if (!RP) return; rpT = RP.t0 + (RP.t1 - RP.t0) * $("scrub").value / 1000; showFrame(); });
$("speeds").querySelectorAll("button").forEach(b => (b.onclick = () => { speed = +b.dataset.s; $("speeds").querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b)); }));
$("quick").querySelectorAll("button").forEach(b => (b.onclick = () => { const now = Date.now() / 1000; loadReplay(now - b.dataset.m * 60, now); }));

async function loadSegments() {
  const segs = await (await fetch("/api/segments")).json();
  $("segs").innerHTML = segs.slice().reverse().map((s, i) => {
    const dur = Math.max(1, Math.round((s.t1 - s.t0) / 60)), dg = /chasm|mines|stockade|caverns|keep|deeps|monastery|kraul|downs|uldaman|gnomeregan/i.test(s.zone);
    return `<div class="sg${dg ? " dungeon" : ""}" data-a="${s.t0}" data-b="${s.t1}"><span class="t">${hm(s.t0)}–${hm(s.t1)}</span>
      <span class="z">${esc(s.zone_zh || s.zone)} <small>${s.zone_zh ? esc(s.zone) : ""}</small></span>
      <span>${s.deaths ? `<span class="dg">死亡 ${s.deaths}</span>` : `<span class="d">${dur} 分钟</span>`}</span></div>`;
  }).join("") || `<div class="idle">没有记录 · No history</div>`;
  $("segs").querySelectorAll(".sg").forEach(n => (n.onclick = () => loadReplay(+n.dataset.a - 30, +n.dataset.b + 30)));
}

async function loadReplay(t0, t1) {
  stopPlay();
  $("rpT").textContent = "加载中 Loading…";
  const d = await (await fetch(`/api/replay?t0=${t0}&t1=${t1}`)).json();
  if (!d.t.length) { $("rpT").textContent = "这段时间没有数据 · No data"; return; }
  // corpse positions per member, carried forward through the frames
  d.corpse = {};
  for (const n of ORDER) {
    const fr = d.m[n] || [], out = []; let c = null, prev = "";
    for (const f of fr) { if (f) { const fl = f[5] || ""; if (fl.includes("d") && !prev.includes("d")) c = { x: f[0], y: f[1], map: f[2] }; if (!/[dg]/.test(fl)) c = null; prev = fl; } out.push(c); }
    d.corpse[n] = out;
  }
  RP = { ...d, t0: d.t[0], t1: d.t[d.t.length - 1] };
  $("rpRange").textContent = `${hms(RP.t0)} – ${hms(RP.t1)} · 每 ${d.step} 秒一帧 · ${d.looks.length} 份周围单位记录`;
  rpT = RP.t0; showFrame(); view.setFollow(true); startPlay();
}

function frameIndex(t) { const a = RP.t; let lo = 0, hi = a.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (a[mid] <= t) lo = mid; else hi = mid - 1; } return lo; }

function showFrame() {
  if (!RP || mode !== "replay") return;
  const i = frameIndex(rpT), t = RP.t[i];
  const members = ORDER.map(n => {
    const f = RP.m[n]?.[i]; if (!f) return { name: n };
    const live = LIVE?.members.find(m => m.name === n) || {};
    return { name: n, cls: live.cls, level: f[6], pos: { x: f[0], y: f[1], map: f[2], o: f[3] }, hp: f[4], hpMax: 100, flags: f[5] || "",
      zone: RP.zones[f[7]], zone_zh: RP.zones_zh[f[7]], attackers: Array(f[8] || 0).fill({ name: "?" }), tgt: f[9] ? { name: f[9] } : null,
      corpse: RP.corpse[n][i], pwType: live.pwType, pw: null, pwMax: 0 };
  });
  // trails: the last 3 minutes of the replay
  const trails = {}, from = Math.max(0, frameIndex(t - 180));
  for (const n of ORDER) { const tr = []; for (let k = from; k <= i; k += Math.max(1, Math.round(2 / RP.step))) { const f = RP.m[n]?.[k]; if (f) tr.push([f[0], f[1], f[2]]); } trails[n] = tr; }
  // creatures: the recorded look closest before t (within 20 s)
  let mobs = [];
  for (let k = RP.looks.length - 1; k >= 0; k--) { const L = RP.looks[k]; if (L[0] <= t + 1) { if (t - L[0] < 20) mobs = L[1].map(o => ({ name: o[0], x: o[1], y: o[2], alive: o[3], reaction: o[4], elite: o[5], level: o[6] })); break; } }
  view.setScene({ members, mobs, trails, mobs_from: null }, { delay: 240 });
  renderMembers(members, t, null);
  renderParty(members, view.track, pick);
  renderFight(members, true);
  renderEvents((RP.events || []).filter(e => e[0] <= t));
  title(members);
  $("scrub").value = Math.round(((t - RP.t0) / Math.max(1, RP.t1 - RP.t0)) * 1000);
  $("rpT").textContent = `${hms(t)}  ·  ${speed}×`;
  $("live").className = "live rp"; $("liveT").textContent = "回放 Replay · " + hms(t);
  $("mobT").textContent = mobs.length ? `周围 ${mobs.length} 个单位（记录）` : "这一刻没有周围单位记录 · no unit record";
}
function startPlay() {
  if (!RP) return; playing = true; $("pp").textContent = "❚❚"; lastTick = performance.now();
  clearInterval(playTimer);
  playTimer = setInterval(() => {
    const now = performance.now(); rpT += ((now - lastTick) / 1000) * speed; lastTick = now;
    if (rpT >= RP.t1) { rpT = RP.t1; stopPlay(); }
    showFrame();
  }, 120);
}
function stopPlay() { playing = false; $("pp").textContent = "▶"; clearInterval(playTimer); }

ready.finally(() => { poll(); pollTrails(); });

/* keep the screen on (user 14:24 Dec 15: like a video): the Screen Wake Lock API; the lock drops whenever the page is
   hidden, so it is asked again on return while the switch is on. The choice is remembered. */
const awakeBtn = document.getElementById("bAwake");
let wakeLock = null;
async function wakeOn() {
  if (!("wakeLock" in navigator)) { awakeBtn.title = "此浏览器不支持屏幕常亮 Not supported by this browser"; return false; }
  try { wakeLock = await navigator.wakeLock.request("screen"); wakeLock.addEventListener("release", () => { wakeLock = null; }); return true; }
  catch { return false; }
}
function awakeShow(on) { awakeBtn.classList.toggle("on", on); awakeBtn.setAttribute("aria-pressed", on ? "true" : "false"); }
awakeBtn.onclick = async () => {
  const on = localStorage.getItem("lm.awake") !== "1";
  localStorage.setItem("lm.awake", on ? "1" : "0");
  if (on) awakeShow(await wakeOn()); else { try { await wakeLock?.release(); } catch {} wakeLock = null; awakeShow(false); }
};
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && localStorage.getItem("lm.awake") === "1" && !wakeLock) awakeShow(await wakeOn());
});
if (localStorage.getItem("lm.awake") === "1") wakeOn().then(ok => awakeShow(ok || localStorage.getItem("lm.awake") === "1"));
