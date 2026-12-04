export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return "–";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  // a no-break space: a size never wraps away from its unit
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)}\u00a0${units[unit]}`;
}

export function timeAgo(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "–";
  const then = new Date(iso);
  const secs = Math.round((now.getTime() - then.getTime()) / 1000);
  if (!Number.isFinite(secs)) return "–";
  if (secs < 45) return "just now";
  const mins = Math.round(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return then.toISOString().slice(0, 10);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "–";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "–";
  return d.toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** Pretty JSON for display as text. */
export function pretty(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`;
}

/** What the Admin page says under the count of queued jobs: how long the oldest has waited (a dead worker shows
 * as a wait that grows), how many run, and the failures of the last day. */
export function queueLine(queue: { queued: number; oldest_queued_seconds: number | null; running: number; failed_last_day: number }): string {
  const parts = [queue.queued === 1 ? "job queued" : "jobs queued"];
  const wait = queue.oldest_queued_seconds;
  if (queue.queued && wait !== null) parts[0] += wait < 120 ? ` (oldest ${wait} s)` : ` (oldest ${Math.round(wait / 60)} min)`;
  parts.push(`${queue.running} running`);
  if (queue.failed_last_day) parts.push(`${plural(queue.failed_last_day, "failure")} in the last day`);
  return parts.join(", ");
}

/** A projected duration in months, in the coarsest readable unit ("8 months", "12 years", "100+ years"). */
export function formatMonths(months: number | null): string {
  if (months === null || !Number.isFinite(months)) return "–";
  if (months < 24) return plural(Math.max(0, Math.round(months)), "month");
  const years = Math.round(months / 12);
  return years >= 100 ? "100+ years" : plural(years, "year");
}
