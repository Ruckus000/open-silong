// wrathnote: P9. Select/status values over MCP. The app renders options as
// {id, name, color} and matches rows by option id; MCP callers speak labels.
// These helpers are the one place that translates between the two.
export interface SelectOption { id: string; name: string; color: string }
export interface PropLike {
  name: string;
  type: string;
  options?: ReadonlyArray<{ id?: string; name?: string; value?: string; color?: string }>;
}

// Keys of OPTION_COLOR_CLASS (frontend/shared/lib/format.ts).
const COLORS = new Set([
  "gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red",
]);

export const isSelectType = (type: string) =>
  type === "select" || type === "status" || type === "multi_select";

const parse = (raw: unknown): { id?: string; name: string; color?: string } => {
  const o = raw && typeof raw === "object"
    ? raw as { id?: unknown; name?: unknown; value?: unknown; color?: unknown }
    : { name: raw };
  return {
    id: typeof o.id === "string" ? o.id : undefined,
    name: String(o.name ?? ("value" in o ? o.value : "") ?? ""),
    color: typeof o.color === "string" && COLORS.has(o.color) ? o.color : undefined,
  };
};

/** Merge `input` into `existing` by option name. Existing ids are kept, so
 *  rows that already point at them stay valid. */
export function normalizeOptions(
  input: readonly unknown[],
  existing: readonly unknown[] = [],
): SelectOption[] {
  const byName = new Map<string, SelectOption>();
  for (const raw of [...existing, ...input]) {
    const o = parse(raw);
    if (!o.name) continue;
    const prev = byName.get(o.name);
    byName.set(o.name, {
      id: prev?.id ?? o.id ?? crypto.randomUUID().slice(0, 8),
      name: o.name,
      color: o.color ?? prev?.color ?? "gray",
    });
  }
  return [...byName.values()];
}

const encodeOne = (prop: PropLike, value: unknown): string => {
  const options = prop.options ?? [];
  const label = String(value);
  const hit = options.find((o) => o.id === label)
    ?? options.find((o) => (o.name ?? o.value) === label);
  if (!hit?.id) {
    const names = options.map((o) => o.name ?? o.value).join(", ") || "none";
    throw new Error(`"${prop.name}" has no option "${label}". Options: ${names}. Add it with databases_set_schema.`);
  }
  return hit.id;
};

/** Label (or id) to stored option id. Throws on an unknown label: a stored
 *  label matches no option, so the row would vanish from every board. */
export function encodeSelect(prop: PropLike, value: unknown): unknown {
  if (!isSelectType(prop.type)) return value;
  if (prop.type === "multi_select") {
    const list = Array.isArray(value) ? value : value == null || value === "" ? [] : [value];
    return list.map((v) => encodeOne(prop, v));
  }
  return value == null || value === "" ? null : encodeOne(prop, value);
}

/** Stored option id to label. Anything unresolvable passes through. */
export function decodeSelect(prop: PropLike, value: unknown): unknown {
  if (!isSelectType(prop.type)) return value;
  const one = (v: unknown) => {
    const o = (prop.options ?? []).find((x) => x.id === v);
    return o ? o.name ?? o.value ?? v : v;
  };
  return Array.isArray(value) ? value.map(one) : one(value);
}

// wrathnote: P14. Dates over MCP. The app reads {date, end?, time?, endTime?}
// (YYYY-MM-DD, 24h HH:mm, no timezone) and shows a plain string as "Empty".
const isDay = (v: unknown): v is string => {
  const m = typeof v === "string" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); // rolls 02-30 into March
  return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};
const isTime = (v: unknown) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
const DATE_PARTS = new Map<string, (v: unknown) => boolean>([
  ["date", isDay], ["end", isDay], ["time", isTime], ["endTime", isTime],
]);

const encodeDate = (prop: PropLike, value: unknown): Record<string, unknown> => {
  // An offset or Z is refused, not dropped: it would move the wall-clock time.
  const m = typeof value === "string" && /^(\S{10})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?)?$/.exec(value);
  const raw = m ? { date: m[1], time: m[2] } : value;
  const parts = raw && typeof raw === "object" && !Array.isArray(raw)
    ? Object.entries(raw).filter(([, v]) => v !== undefined && v !== null && v !== "")
    : [];
  if (!parts.some(([k]) => k === "date") || !parts.every(([k, v]) => DATE_PARTS.get(k)?.(v))) {
    throw new Error(`"${prop.name}" cannot store ${JSON.stringify(value)} as a date. Use "YYYY-MM-DD", "YYYY-MM-DDTHH:mm" (no timezone), or { date, end?, time?, endTime? } with days as YYYY-MM-DD and times as HH:mm.`);
  }
  return Object.fromEntries(parts);
};

/** Caller's value to stored value, for any property type. */
export function encodeValue(prop: PropLike, value: unknown): unknown {
  if (prop.type !== "date") return encodeSelect(prop, value);
  return value === undefined || value === null || value === "" ? null : encodeDate(prop, value);
}

/** Whether databases_set_schema should rewrite a stored value. A date is only
 *  wrong when it is text; an object came from the app and is left alone. */
export const needsRepair = (prop: PropLike, value: unknown): boolean =>
  value !== undefined && value !== null && value !== ""
  && (isSelectType(prop.type) || (prop.type === "date" && typeof value === "string"));
