// wrathnote: P15. Maps a pasted workout onto a database row's properties.
// Properties are found by name (any case) and type, so a database without
// them is simply left alone. Values already there are never overwritten.

export interface WorkoutFields {
  routine?: string;
  /** YYYY-MM-DD */
  date: string;
  start?: string;
  exercises: number;
  link?: string;
  notes?: string;
}

interface PropLike {
  id: string;
  name: string;
  type: string;
  options?: Array<{ id: string; name?: string }>;
}

type Key = keyof WorkoutFields;

/** Property name, the types it may have, and the field that fills it. */
const TARGETS: Array<{ name: string; key: Key; types: string[] }> = [
  { name: "date", key: "date", types: ["date", "text"] },
  { name: "routine", key: "routine", types: ["select", "text"] },
  { name: "start", key: "start", types: ["text"] },
  { name: "exercises", key: "exercises", types: ["number"] },
  { name: "hevy", key: "link", types: ["url", "text"] },
  { name: "notes", key: "notes", types: ["text"] },
];

function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object" && "date" in (v as object)) return !(v as { date?: unknown }).date;
  return false;
}

function encode(prop: PropLike, key: Key, value: string | number): unknown {
  if (key === "date" && prop.type === "date") return { date: value };
  if (prop.type === "select") {
    const want = String(value).toLowerCase();
    return prop.options?.find((o) => (o.name ?? "").toLowerCase() === want)?.id;
  }
  return value;
}

export function planWorkoutFill(
  properties: PropLike[],
  rowProps: Record<string, unknown>,
  fields: WorkoutFields,
): { patch: Record<string, unknown>; filled: string[]; linkStored: boolean } {
  const patch: Record<string, unknown> = {};
  const filled: string[] = [];
  let linkStored = false;
  for (const target of TARGETS) {
    const value = fields[target.key];
    if (value === undefined || value === "") continue;
    const prop = properties.find(
      (p) => p.name.trim().toLowerCase() === target.name && target.types.includes(p.type),
    );
    if (!prop || !isEmpty(rowProps[prop.id])) continue;
    const encoded = encode(prop, target.key, value);
    if (encoded === undefined) continue;
    patch[prop.id] = encoded;
    filled.push(prop.name);
    if (target.key === "link") linkStored = true;
  }
  return { patch, filled, linkStored };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Push Day · Oct 22", the way the imported sessions are named. */
export function sessionTitle(routine: string | undefined, date: string): string {
  const [, m, d] = date.split("-").map(Number);
  const day = `${MONTHS[m - 1]} ${d}`;
  return routine ? `${routine} · ${day}` : day;
}
