// Shared constants and small helpers (no DOM work here).
export const CLS = {
  WARRIOR: ["战士", "Warrior", "#d29a5c"], PALADIN: ["圣骑士", "Paladin", "#f07aa8"], ROGUE: ["盗贼", "Rogue", "#e9c94a"],
  PRIEST: ["牧师", "Priest", "#a99cf2"], MAGE: ["法师", "Mage", "#55bdec"], HUNTER: ["猎人", "Hunter", "#abd473"],
  WARLOCK: ["术士", "Warlock", "#9482c9"], SHAMAN: ["萨满祭司", "Shaman", "#0070de"], DRUID: ["德鲁伊", "Druid", "#ff7d0a"],
};
// The party, from config.json via /api/config: filled in place by setRoster() (imports see the same objects).
export const ROLE = {}, SHORT = {}, ORDER = [];
const ROLES = { tank: ["坦克", "Tank"], healer: ["治疗", "Healer"], melee: ["近战", "Melee"], ranged: ["远程", "Ranged"] };
export function setRoster(list) {
  ORDER.length = 0;
  for (const r of list) { ORDER.push(r.name); SHORT[r.name] = r.short || r.name[0].toLowerCase(); if (r.role) ROLE[r.name] = ROLES[r.role] || [r.role, ""]; }
}
export const PW = [["法力", "Mana", "#0a84ff"], ["怒气", "Rage", "#ff453a"], ["集中", "Focus", "#ff9f0a"], ["能量", "Energy", "#e6c200"]];
export const REACT = { hostile: ["敌对", "Hostile"], neutral: ["中立", "Neutral"], friendly: ["友好", "Friendly"] };

export const clsOf = m => CLS[m.cls] || ["?", "?", "#999"];
export const color = m => clsOf(m)[2];
export const pct = (a, b) => (b ? Math.max(0, Math.min(100, (100 * a) / b)) : 0);
export const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
export const hms = t => new Date(t * 1000).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
export const hm = t => new Date(t * 1000).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
export const num = v => (v == null ? "—" : Math.round(v).toLocaleString("en-US"));
export const sgn = v => (v == null ? "—" : (v > 0 ? "+" : "") + Math.round(v).toLocaleString("en-US"));
export const flag = (m, f) => (m.flags || "").includes(f);

/** Chinese first, English second: "鱼人海岸突袭者" / "Murloc Shorestriker"; a hint "(鱼人)" when only part is known. */
export function names(o) {
  if (o.zh) return [o.zh, o.name];
  if (o.hint) return [o.name, "（" + o.hint + "）"];
  return [o.name, ""];
}

export function status(m) {
  const f = m.flags || "";
  if (f.includes("o")) return ["离线", "Offline", "o", "off"];
  if (f.includes("g")) return ["鬼魂 · 跑尸", "Ghost · corpse run", "g", "ghost"];
  if (f.includes("d")) return ["死亡", "Dead", "d", "dead"];
  if (f.includes("c")) return ["战斗中", "In combat", "c", "combat"];
  if ((m.speed || 0) > 12) return ["飞行中", "Flying", "f", ""];
  if (m.mount) return [(m.speed || 0) > 2 ? "骑马赶路" : "骑在马上", (m.speed || 0) > 2 ? "Riding" : "Mounted", "m", "ride"];
  if ((m.speed || 0) > 2) return ["移动中", "Moving", "", ""];
  return ["空闲", "Idle", "", ""];
}
