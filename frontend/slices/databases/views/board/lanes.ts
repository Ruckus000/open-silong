// wrathnote: P10. Pure grouping for the lane board (one lane per person,
// one column per status), kept out of the component so it can be tested.
import type { Page, Property, SelectOption } from "@/shared/types/domain";

export interface LaneCell { id: string; columnId: string | null; rows: Page[] }
export interface Lane { id: string | null; option?: SelectOption; total: number; cells: LaneCell[] }
export interface LaneColumn { id: string | null; option?: SelectOption; total: number }

const key = (id: string | null) => id ?? "null";
export const cellId = (lane: string | null, col: string | null) => `cell:${key(lane)}:${key(col)}`;

/** Inverse of `cellId`; null when `id` is not a lane cell. */
export function parseCellId(id: string): { lane: string | null; column: string | null } | null {
  const m = /^cell:([^:]+):([^:]+)$/.exec(id);
  if (!m) return null;
  const back = (s: string) => (s === "null" ? null : s);
  return { lane: back(m[1]), column: back(m[2]) };
}

/** A value that is not one of the property's options counts as "no value",
 *  so a card can never silently drop off the board. */
function optionIdOf(row: Page, prop: Property): string | null {
  const v = row.rowProps?.[prop.id];
  return typeof v === "string" && prop.options?.some((o) => o.id === v) ? v : null;
}

const ordered = (prop: Property, order?: string[]): SelectOption[] => {
  const at = (id: string) => {
    const i = order?.indexOf(id) ?? -1;
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  return [...(prop.options ?? [])].sort((a, b) => at(a.id) - at(b.id));
};

export function buildLanes(
  rows: Page[],
  groupProp: Property,
  laneProp: Property,
  opts: { columnOrder?: string[]; hideEmpty?: boolean } = {},
): { columns: LaneColumn[]; lanes: Lane[] } {
  const count = (prop: Property, id: string | null) =>
    rows.filter((r) => optionIdOf(r, prop) === id).length;

  // The "no value" column and lane only show when something is in them.
  const columns: LaneColumn[] = [
    ...ordered(groupProp, opts.columnOrder).map((o) => ({ id: o.id as string | null, option: o, total: count(groupProp, o.id) })),
    { id: null, total: count(groupProp, null) },
  ].filter((c) => c.total > 0 || (c.id !== null && !opts.hideEmpty));

  const lanes: Lane[] = [
    ...ordered(laneProp).map((o) => ({ id: o.id as string | null, option: o as SelectOption | undefined })),
    { id: null, option: undefined },
  ]
    .map((lane) => {
      const mine = rows.filter((r) => optionIdOf(r, laneProp) === lane.id);
      return {
        ...lane,
        total: mine.length,
        cells: columns.map((c) => ({
          id: cellId(lane.id, c.id),
          columnId: c.id,
          rows: mine.filter((r) => optionIdOf(r, groupProp) === c.id),
        })),
      };
    })
    .filter((l) => l.total > 0 || (l.id !== null && !opts.hideEmpty));

  return { columns, lanes };
}
