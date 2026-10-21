/** Provenance rows from the upload manifest: working-tree state, models and epochs. */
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
  return rows;
}
