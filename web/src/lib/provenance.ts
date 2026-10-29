/** Provenance rows from the upload manifest: working-tree state, models, epochs and (manifest v2)
 * frameworks, repository and notes. */
export function provenance(manifest: Record<string, unknown> | null): [string, string][] {
  if (!manifest) return [];
  const rows: [string, string][] = [];
  if (typeof manifest.dirty === "boolean") rows.push(["Working tree", manifest.dirty ? "dirty (uncommitted changes)" : "clean"]);
  const models = manifest.models;
  if (models && typeof models === "object") {
    const roles = Object.entries(models as Record<string, unknown>)
      .filter(([, v]) => typeof v === "string")
      .map(([role, model]) => `${role}: ${String(model).split("/").slice(-1)[0]}`);
    if (roles.length) rows.push(["Models", roles.join(", ")]);
  }
  if (typeof manifest.epochs === "number") rows.push(["Epochs", String(manifest.epochs)]);
  if (Array.isArray(manifest.framework)) {
    const names = manifest.framework
      .filter((f): f is Record<string, unknown> => typeof f === "object" && f !== null && typeof (f as Record<string, unknown>).name === "string")
      .map((f) => `${String(f.name)}${typeof f.version === "string" && f.version ? ` ${f.version}` : ""}`);
    if (names.length) rows.push(["Framework", names.join(", ")]);
  }
  if (typeof manifest.origin === "string" && manifest.origin) rows.push(["Repository", manifest.origin.replace(/^https?:\/\//, "").replace(/\.git$/, "")]);
  if (typeof manifest.notes === "string" && manifest.notes.trim()) rows.push(["Notes", manifest.notes.trim()]);
  return rows;
}
