// How a fact's markdown splits into sections and items. The guide checker and
// blueprints/readiness.mjs both count items with it, so a floor means the same in both.

export function countItems(item, content) {
  const lines = content.split("\n");
  const firstText = lines.findIndex((l) => l.trim());
  const hasH1 = firstText >= 0 && /^# \S/.test(lines[firstText]);
  const sections = splitSections(lines, hasH1 ? firstText + 1 : Math.max(firstText, 0));
  return parseItems(item, sections, lines).items.good;
}

export function parseItems(item, sections, lines) {
  const kinds = [].concat(item.kind);
  const scope = item.in ? item.in.flatMap((h) => sections[findKey(sections, h)] || []) : Object.values(sections).flat();
  const scoped = scope.filter((s) => s.text.trim() && !/^(As of|Valid until|Review by|Ongoing, review by) /.test(s.text));
  const counts = { good: 0, bad: 0 };
  const itemLines = new Set();
  const reject = (item.reject || []).map((r) => ({ ...r, re: new RegExp(r.pattern, "i") }));
  let tableHeaderSeen = false;
  for (let j = 0; j < scoped.length; j++) {
    const { text, i } = scoped[j];
    const t = text.trim();
    let start = false, ok = false;
    if (kinds.includes("qa") && /^###\s/.test(t)) {
      start = true;
      const next = scoped[j + 1];
      ok = /\?\s*$/.test(t) && next && !/^#/.test(next.text.trim());
    } else if (kinds.includes("qa") && /^(Q:|Q\.)/i.test(t)) {
      start = true;
    } else if (kinds.includes("rule") && /^[-*]\s/.test(t)) {
      start = true;
      const m = t.replace(/^[-*]\s+/, "").split(/\s(?:->|→)\s/);
      ok = m.length === 2 && m[0].trim() && m[1].trim() && !reject.some((r) => r.field === (item.fields?.[1] || "outcome") && r.re.test(m[1].trim()));
    } else if (kinds.includes("row") && /^\|/.test(t)) {
      if (/^\|[\s:|-]+\|$/.test(t)) { itemLines.add(i); continue; }
      if (!tableHeaderSeen) { tableHeaderSeen = true; itemLines.add(i); continue; }
      start = true;
      const cells = t.split("|").slice(1, -1).map((c) => c.trim());
      ok = cells.length >= (item.fields?.length || 2) && cells.every(Boolean);
    } else if (kinds.includes("quote") && /^([-*]\s+)?["“]/.test(t)) {
      start = true;
      const next = scoped[j + 1]?.text.trim() || "";
      ok = /["”]\s*$/.test(t) && next && !/^([-*]\s+)?["“#]/.test(next) && !/^(Segment|Said):/.test(next) && next.includes(",");
      if (ok) itemLines.add(scoped[j + 1].i);
    } else if (kinds.includes("url") && /^[-*]\s/.test(t)) {
      start = true;
      ok = /https?:\/\/\S+/.test(t) && /^[-*]\s+[^:]+:\s*\S/.test(t);
    } else if (kinds.includes("contact") && /^[-*]\s/.test(t)) {
      start = true;
      ok = /^[-*]\s+[^:]+:\s*\S/.test(t);
    } else if (kinds.includes("step") && /^\d+\.\s/.test(t)) {
      start = true;
      ok = t.replace(/^\d+\.\s+/, "").length > 3;
    } else if (kinds.includes("bullet") && /^[-*]\s/.test(t)) {
      start = true;
      ok = (item.fields?.length || 1) < 2 || /^[-*]\s+[^:]+:\s*\S/.test(t);
    } else if (kinds.includes("quote") && !/^#|^(Segment|Said):/.test(t) && /^[-*]\s/.test(t)) {
      start = true;
    }
    if (!start) continue;
    itemLines.add(i);
    if (ok) counts.good++; else counts.bad++;
  }
  return { items: counts, itemLines };
}

export function splitSections(lines, from) {
  const out = { "": [] };
  let cur = "";
  for (let i = from; i < lines.length; i++) {
    const l = lines[i];
    if (/^## \S/.test(l)) { cur = l.trim(); out[cur] = out[cur] || []; continue; }
    out[cur].push({ text: l, i });
  }
  return out;
}
function findKey(o, h) { return Object.keys(o).find((k) => k.toLowerCase() === h.toLowerCase()); }
