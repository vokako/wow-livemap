// Side panel: one card per member, built once and then updated in place (no innerHTML churn every second).
import { ORDER, SHORT, ROLE, PW, clsOf, pct, esc, hms, num, status, names } from "./util.js";

const cards = {};

function el(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; }
function set(node, key, val) { if (node[key] !== val) node[key] = val; }

function build(name) {
  const n = el(`<div class="m">
    <div class="mh"><div class="av"></div><div class="nm"><b></b><small></small></div><span class="badge"></span></div>
    <div class="bars">
      <div class="bar hp"><i></i><span><span>生命 HP</span><span class="n"></span></span></div>
      <div class="bar pw"><i></i><span><span class="k"></span><span class="n"></span></span></div>
      <div class="bar xp"><i></i><span><span>经验 XP</span><span class="n"></span></span></div>
    </div>
    <div class="rows"></div></div>`);
  const q = s => n.querySelector(s);
  const c = { n, av: q(".av"), nm: q(".nm b"), sub: q(".nm small"), badge: q(".badge"), hpI: q(".hp i"), hpN: q(".hp .n"),
    pwI: q(".pw i"), pwK: q(".pw .k"), pwN: q(".pw .n"), xp: q(".xp"), xpI: q(".xp i"), xpN: q(".xp .n"), rows: q(".rows"), rowsHtml: "" };
  c.nm.textContent = name; c.av.textContent = SHORT[name] || "?";
  document.getElementById("members").appendChild(n);
  return c;
}

export function renderMembers(members, now, info) {
  const by = Object.fromEntries(members.map(m => [m.name, m]));
  for (const name of ORDER) {
    const m = by[name]; if (!m) continue;
    const c = cards[name] || (cards[name] = build(name));
    const cl = clsOf(m), st = status(m), role = ROLE[name] || ["", ""], pw = PW[m.pwType || 0] || PW[0];
    set(c.n, "className", "m " + st[3]);
    c.av.style.background = cl[2];
    set(c.sub, "textContent", `${cl[0]} ${cl[1]} · L${m.level ?? "?"} · ${role[0]} ${role[1]}`);
    set(c.badge, "className", "badge " + st[2]); set(c.badge, "textContent", st[0] + " · " + st[1]);
    const hp = pct(m.hp, m.hpMax);
    c.hpI.style.transform = `scaleX(${hp / 100})`; c.hpI.style.background = hp > 50 ? "#30d158" : hp > 25 ? "#ffd60a" : "#ff453a";
    set(c.hpN, "textContent", `${m.hp ?? "?"} / ${m.hpMax ?? "?"}`);
    c.pwI.style.transform = `scaleX(${pct(m.pw, m.pwMax) / 100})`; c.pwI.style.background = pw[2];
    set(c.pwK, "textContent", `${pw[0]} ${pw[1]}`); set(c.pwN, "textContent", m.pwMax ? `${m.pw ?? "?"} / ${m.pwMax}` : "—");
    c.xp.style.display = m.xpMax ? "" : "none"; c.xpI.style.transform = `scaleX(${pct(m.xp, m.xpMax) / 100})`;
    if (m.xpMax) set(c.xpN, "textContent", `${num(m.xp)} / ${num(m.xpMax)} · 还差 ${num(m.xpMax - m.xp)}`);   // the user 14:25: numbers on the xp bar
    const rows = [];
    if (m.tgt?.name) {
      const [a] = names(m.tgt), r = m.tgt.rank;
      rows.push(["目标 Target", `<span class="lv${r === "e" || r === "b" ? " el" : ""}">L${esc(m.tgt.level)}${r === "e" ? " 精英" : r === "b" ? " 首领" : ""}</span><b>${esc(a)}</b>${m.tgt.zh ? ` <small>${esc(m.tgt.name)}</small>` : ""} · ${+m.tgt.hp > 0 ? Math.round(pct(+m.tgt.hp, +m.tgt.hpMax)) + "%" : "已死 dead"}`]);
    }
    const at = m.attackers || [];
    if (at.length) rows.push(["被攻击 Hit by", `<b style="color:var(--red)">${at.length}</b> · ${at.map(x => esc(x.zh || x.name)).join("、")}`]);
    if (m.cast && m.cast.end > now) {
      const left = m.cast.end - now, tot = Math.max(left, m.cast.total || left);
      rows.push(["施法 Cast", `<div class="cast"><i style="transform:scaleX(${Math.max(0.04, 1 - left / Math.max(tot, 0.1))})"></i><span>${esc(m.cast.spell)}${m.cast.target ? " → " + esc(m.cast.target) : ""} · ${left.toFixed(1)}s</span></div>`]);
    } else if (m.last && now - m.last.t < 10) rows.push(["刚放 Cast", `${esc(m.last.spell)}${m.last.target ? " → " + esc(m.last.target) : ""}`]);
    if (m.corpse && m.pos && st[2] === "g") rows.push(["跑尸 Run", `离尸体 <b>${Math.round(Math.hypot(m.corpse.x - m.pos.x, m.corpse.y - m.pos.y))}</b> 码 yd`]);
    for (const [k, v] of info?.rows?.[name] || []) rows.push([esc(k), esc(v)]);     // rows from an --ext module
    if (rows.length < 2) rows.push(["位置 Zone", `${esc(m.zone_zh || "")} <small>${esc(m.zone || "")}</small>`]);
    const html = rows.map(r => `<div class="row"><span class="k">${r[0]}</span><span class="v">${r[1]}</span></div>`).join("");
    if (html !== c.rowsHtml) { c.rows.innerHTML = html; c.rowsHtml = html; }
  }
}

let evHtml = "";
export function renderEvents(evs) {
  const list = (evs || []).slice(-40).reverse();
  const html = list.length ? list.map(e => `<div class="e ${e[4]}"><span class="t">${hms(e[0])}</span><span class="dt"></span><span><b>${esc(SHORT[e[1]] || e[1])}</b> ${esc(e[2])} <small>${esc(e[3])}</small></span></div>`).join("")
    : `<div class="idle">还没有死亡、跑尸、复活或换区 · No deaths, corpse runs or zone changes yet</div>`;
  if (html !== evHtml) { document.getElementById("events").innerHTML = html; evHtml = html; }
}

/* ---------- fight strip: every mob we hit or that hits us, with its HP (from the spectator stream) ---------- */
let fightHtml = "";
export function renderFight(members, replay) {
  const mobs = [], find = (o, exact) => mobs.find(f => f.name === o.name && f.level === o.level &&
    (exact ? f.hp === o.hp && f.hpMax === o.hpMax : f.hpMax === o.hpMax && f.by.size === 0));
  const add = o => { const f = { name: o.name, zh: o.zh, hint: o.hint, level: o.level, hp: o.hp, hpMax: o.hpMax, rank: o.rank, by: new Set(), on: new Set() }; mobs.push(f); return f; };
  for (const m of members) {
    if (/[dgo]/.test(m.flags || "")) continue;
    for (const o of m.attackers || []) {
      if (!o.name || o.name === "?" || (o.hpMax && +o.hp <= 0)) continue;
      (find(o, true) || add(o)).on.add(m.name);
    }
  }
  for (const m of members) {
    const o = m.tgt;
    if (!o?.name || /[dgo]/.test(m.flags || "") || (o.hpMax && +o.hp <= 0) || +o.reaction >= 5 || ORDER.includes(o.name)) continue;   // heals on friends are not fights
    if (!replay && !o.hpMax) continue;
    const f = find(o, true) || find(o, false) || add(o);
    f.by.add(m.name); if (o.rank) f.rank = o.rank;
  }
  if (!m0(members)) mobs.length = 0;
  mobs.sort((a, b) => (b.rank === "b") - (a.rank === "b") || (b.rank === "e") - (a.rank === "e") || b.on.size - a.on.size || pct(+a.hp, +a.hpMax) - pct(+b.hp, +b.hpMax));
  const who = (set, cls) => [...set].sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b))
    .map(n => `<span class="who" style="background:${cls(n)}" title="${esc(n)}">${esc(SHORT[n] || "?")}</span>`).join("");
  const col = n => clsOf(members.find(m => m.name === n) || {})[2];
  const html = mobs.length ? mobs.map(f => {
    const [a, b] = names(f), hp = pct(+f.hp, +f.hpMax), el = f.rank === "e" || f.rank === "b";
    const bar = f.hpMax ? `<div class="bar"><i style="transform:scaleX(${hp / 100});background:${hp > 50 ? "#ff453a" : hp > 25 ? "#ff9f0a" : "#ffd60a"}"></i><span><span>${Math.round(hp)}%</span><span>${esc(f.hp)} / ${esc(f.hpMax)}</span></span></div>`
      : `<div class="en">回放没有血量 · no HP in replay</div>`;
    return `<div class="fm${el ? " el" : ""}${f.on.size ? " hit" : ""}"><div class="a"><span class="lv${el ? " el" : ""}">L${esc(f.level ?? "?")}${f.rank === "e" ? " 精英" : f.rank === "b" ? " 首领" : ""}</span><b>${esc(a)}</b></div>
      <div class="en">${b ? esc(b) : "&nbsp;"}</div>${bar}
      <div class="w"><span class="wk">打它 <small>by</small></span>${f.by.size ? who(f.by, col) : `<span class="no">—</span>`}</div>
      <div class="w"><span class="wk to">它打 <small>hits</small></span>${f.on.size ? who(f.on, col) : `<span class="no">—</span>`}</div></div>`;
  }).join("") : `<div class="fnone">没有战斗 · Not fighting</div>`;
  if (html !== fightHtml) { document.getElementById("fightL").innerHTML = html; fightHtml = html; }
  document.getElementById("fight").classList.toggle("none", !mobs.length);
}
const m0 = members => members.some(m => m.pos);

/* ---------- party strip: the five at a glance (phones / portrait, where the cards are far below) ---------- */
const pcells = {};
export function renderParty(members, track, onPick) {
  const box = document.getElementById("party"); if (!box) return;
  const by = Object.fromEntries(members.map(m => [m.name, m]));
  for (const name of ORDER) {
    const m = by[name]; if (!m) continue;
    let c = pcells[name];
    if (!c) {
      const n = el(`<button class="pc" type="button"><span class="av"></span><span class="pi"><span class="pn"><b></b><small></small></span>
        <span class="pb hp"><i></i><em></em></span><span class="pb pw"><i></i></span><span class="pb px"><i></i></span><span class="pt"></span></span></button>`);
      const q = x => n.querySelector(x);
      c = pcells[name] = { n, av: q(".av"), b: q(".pn b"), s: q(".pn small"), hp: q(".hp i"), hpN: q(".hp em"), pw: q(".pw i"), px: q(".px i"), pxB: q(".px"), t: q(".pt") };
      c.av.textContent = SHORT[name] || "?"; c.b.textContent = name;
      n.onclick = () => onPick(name);
      box.appendChild(n);
    }
    const cl = clsOf(m), st = status(m), hp = pct(m.hp, m.hpMax), pw = PW[m.pwType || 0] || PW[0];
    set(c.n, "className", "pc " + st[3] + (track === name ? " on" : ""));
    c.av.style.background = cl[2];
    set(c.s, "textContent", `${cl[0]} · L${m.level ?? "?"}`);
    c.hp.style.transform = `scaleX(${hp / 100})`; c.hp.style.background = hp > 50 ? "#30d158" : hp > 25 ? "#ffd60a" : "#ff453a";
    set(c.hpN, "textContent", `${Math.round(hp)}%`);
    c.pw.style.transform = `scaleX(${pct(m.pw, m.pwMax) / 100})`; c.pw.style.background = pw[2];
    c.px.style.transform = `scaleX(${pct(m.xp, m.xpMax) / 100})`; c.pxB.title = m.xpMax ? `经验 ${num(m.xp)} / ${num(m.xpMax)} · 还差 ${num(m.xpMax - m.xp)}` : "";
    const at = (m.attackers || []).length;
    const tg = m.tgt?.name ? `→ ${names(m.tgt)[0]}${m.tgt.hpMax ? " " + Math.round(pct(+m.tgt.hp, +m.tgt.hpMax)) + "%" : ""}` : st[0];
    set(c.t, "innerHTML", (m.mount ? `<span class="rd" title="${esc(m.mount)}">🐎</span> ` : "") + (at ? `<b class="hb">${at}</b> ` : "") + esc(tg));
    c.av.classList.toggle("ride", !!m.mount);
  }
}

/* ---------- the plan: what the party does now and next, in words (set by whoever plans + an engine's line) ---------- */
let planHtml = null;
export function renderPlan(pl) {
  const card = document.getElementById("planCard"), t = document.getElementById("planT");
  pl = pl || {};
  const now = pl.book_now || pl.now || pl.engine?.replace(/^.*现在：/, "") || "";
  if (t) set(t, "textContent", now ? "· " + now : "");
  const rows = [];
  if (pl.stage) rows.push(["阶段 Stage", `<b>${esc(pl.stage)}</b>`]);
  if (pl.goal) rows.push(["目标 Goal", esc(pl.goal)]);
  if (pl.now) rows.push(["现在 Now", `<b>${esc(pl.now)}</b>`]);
  if (pl.engine) rows.push(["引擎 Engine", esc(pl.engine)]);
  if (pl.book_steps?.length) {
    const i = (pl.book_step || 1) - 1;
    rows.push(["路书 Book", `<b>${esc(pl.book || "")}</b> · 第 ${pl.book_step}/${pl.book_of} 步 · ${esc(pl.book_state || "")}${pl.book_why ? ` · <span style="color:var(--orange)">${esc(pl.book_why)}</span>` : ""}
${pl.book_next ? `<div class="bm">${esc(pl.book_next)}</div>` : ""}
      <ol class="steps book">${pl.book_steps.map((x, k) => k < i - 1 || k > i + 3 ? "" : `<li value="${k + 1}" class="${k < i ? "done" : k === i ? "cur" : ""}">${esc(x)}</li>`).join("")}</ol>`]);
  }
  if (pl.next?.length) rows.push(["下一步 Next", `<ol class="steps">${pl.next.map(x => `<li>${esc(x)}</li>`).join("")}</ol>`]);
  if (pl.why) rows.push(["为什么 Why", esc(pl.why)]);
  const html = rows.length ? `<h2>计划 <small>Plan</small>${pl.driver ? `<span class="badge f">${esc(pl.driver)}</span>` : ""}</h2>` +
    rows.map(r => `<div class="row"><span class="k">${r[0]}</span><span class="v wrap">${r[1]}</span></div>`).join("") +
    (pl.t ? `<div class="pfoot">${esc(pl.by || "")} 更新于 ${hms(pl.t)}</div>` : "") : "";
  if (html !== planHtml) { card.innerHTML = html; card.hidden = !html; planHtml = html; }
  renderBookOverlay(pl);
}

/* the route book over the map, half see-through (user 17:43). Three views, a tap goes to the next (user 18:02, 18:14):
   fold = the current step only · near = 1 done, the current, 3 coming · all = every step (scrolls when long).
   Default: fold on phones, near elsewhere; the choice is remembered. */
let bookHtml = null;
const BOOK_VIEWS = ["fold", "near", "all"], BOOK_NEXT = { fold: "近几步 ▾", near: "全部 ▾", all: "收起 ▴" };
const bookView = () => { const v = localStorage.getItem("lm.bookView"); return BOOK_VIEWS.includes(v) ? v : matchMedia("(max-width:560px)").matches ? "fold" : "near"; };
function renderBookOverlay(pl) {
  const ov = document.getElementById("bookOv"); if (!ov) return;
  const st = pl.book_steps || [], i = (pl.book_step || 1) - 1, v = bookView();
  const [a, b] = v === "all" ? [0, st.length] : [Math.max(0, i - 1), Math.min(st.length, i + 4)];
  const li = k => `<li value="${k + 1}" class="${k < i ? "done" : k === i ? "cur" : ""}">${esc(st[k])}</li>`;
  const html = !st.length ? "" : `<div class="bh"><b>路书</b> ${pl.book_step}/${pl.book_of} · ${esc(pl.book_state || "")}<span class="bt">${BOOK_NEXT[v]}</span></div>` +
    (v === "fold" ? `<div class="bs cur">${esc(st[i] || "")}</div>` :
      `<ol class="${v}">${Array.from({ length: b - a }, (_, j) => li(a + j)).join("")}</ol>` +
      (b < st.length ? `<div class="bm">还有 ${st.length - b} 步 · 最后：${esc(st[st.length - 1])}</div>` : "")) +
    (pl.book_why ? `<div class="bw">${esc(pl.book_why)}</div>` : "") +
    (pl.book_next ? `<div class="bm">${esc(pl.book_next)}</div>` : "");
  if (html !== bookHtml) {
    ov.innerHTML = html; ov.hidden = !html; bookHtml = html;
    const cur = ov.querySelector("ol.all li.cur"); if (cur) cur.scrollIntoView({ block: "nearest" });
  }
  const hud = document.querySelector(".hud");
  if (hud && !ov.hidden) { const t = hud.getBoundingClientRect().bottom - ov.parentElement.getBoundingClientRect().top + 8; ov.style.top = Math.round(t) + "px"; }
}
document.addEventListener("click", e => {
  if (!e.target.closest("#bookOv")) return;
  localStorage.setItem("lm.bookView", BOOK_VIEWS[(BOOK_VIEWS.indexOf(bookView()) + 1) % 3]); bookHtml = null;
});
