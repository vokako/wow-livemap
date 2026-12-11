// Side panel: one card per member, built once and then updated in place (no innerHTML churn every second).
import { ORDER, SHORT, ROLE, PW, clsOf, pct, esc, hms, status, names } from "./util.js";

const cards = {};

function el(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstChild; }
function set(node, key, val) { if (node[key] !== val) node[key] = val; }

function build(name) {
  const n = el(`<div class="m">
    <div class="mh"><div class="av"></div><div class="nm"><b></b><small></small></div><span class="badge"></span></div>
    <div class="bars">
      <div class="bar hp"><i></i><span><span>生命 HP</span><span class="n"></span></span></div>
      <div class="bar pw"><i></i><span><span class="k"></span><span class="n"></span></span></div>
      <div class="xp"><i></i></div>
    </div>
    <div class="rows"></div></div>`);
  const q = s => n.querySelector(s);
  const c = { n, av: q(".av"), nm: q(".nm b"), sub: q(".nm small"), badge: q(".badge"), hpI: q(".hp i"), hpN: q(".hp .n"),
    pwI: q(".pw i"), pwK: q(".pw .k"), pwN: q(".pw .n"), xp: q(".xp"), xpI: q(".xp i"), rows: q(".rows"), rowsHtml: "" };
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
    c.xp.style.display = m.xpMax ? "" : "none"; c.xpI.style.transform = `scaleX(${pct(m.xp, m.xpMax) / 100})`; c.xp.title = `经验 XP ${m.xp} / ${m.xpMax}`;
    const rows = [];
    if (m.tgt?.name) {
      const [a] = names(m.tgt), r = m.tgt.rank;
      rows.push(["目标 Target", `<span class="lv${r === "e" || r === "b" ? " el" : ""}">L${esc(m.tgt.level)}${r === "e" ? " 精英" : r === "b" ? " 首领" : ""}</span><b>${esc(a)}</b>${m.tgt.zh ? ` <small>${esc(m.tgt.name)}</small>` : ""} · ${Math.round(pct(+m.tgt.hp, +m.tgt.hpMax))}%`]);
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
