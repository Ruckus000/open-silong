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
