// The agent's spec, as its Config fact carries it, and the tag its tasks carry.

export const kebab = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function parseSpec(config) {
  const m = config.match(/^## Spec\s*\n+```json\n([\s\S]*?)\n```/m);
  if (!m) throw new Error("The Config has no ## Spec block with a json fence");
  return JSON.parse(m[1]);
}
