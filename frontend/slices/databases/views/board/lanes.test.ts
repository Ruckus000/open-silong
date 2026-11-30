// wrathnote: P10
import { expect, test } from "vitest";
import type { Page, Property } from "@/shared/types/domain";
import { buildLanes, cellId, parseCellId } from "./lanes";

const opt = (id: string) => ({ id, name: id, color: "gray" });
const status = { id: "s", name: "Status", type: "status", options: [opt("todo"), opt("done")] } as Property;
const owner = { id: "o", name: "Owner", type: "select", options: [opt("ann"), opt("ben")] } as Property;
const row = (id: string, s?: unknown, o?: unknown) => ({ id, title: id, rowProps: { s, o } }) as unknown as Page;

test("puts each card in its person's lane and status column", () => {
  const { lanes } = buildLanes([row("a", "todo", "ann"), row("b", "done", "ben")], status, owner);
  expect(lanes.map((l) => [l.id, l.cells.map((c) => c.rows.map((r) => r.id))])).toEqual([
    ["ann", [["a"], []]],
    ["ben", [[], ["b"]]],
  ]);
});

test("no card is ever lost, even with missing or unknown values", () => {
  const rows = [row("a", "todo", "ann"), row("b", undefined, "ann"), row("c", "todo"), row("d", "Done", "Both")];
  const { lanes } = buildLanes(rows, status, owner);
  const shown = lanes.flatMap((l) => l.cells.flatMap((c) => c.rows.map((r) => r.id))).sort();
  expect(shown).toEqual(["a", "b", "c", "d"]);
  expect(lanes.at(-1)!.id).toBeNull();
});

test("no-value lane and column are hidden when nothing is in them", () => {
  const { columns, lanes } = buildLanes([row("a", "todo", "ann")], status, owner);
  expect(columns.map((c) => c.id)).toEqual(["todo", "done"]);
  expect(lanes.map((l) => l.id)).toEqual(["ann", "ben"]);
});

test("hideEmpty and columnOrder are respected", () => {
  const rows = [row("a", "todo", "ann"), row("b", "done", "ann")];
  const r = buildLanes(rows, status, owner, { hideEmpty: true, columnOrder: ["done", "todo"] });
  expect(r.columns.map((c) => c.id)).toEqual(["done", "todo"]);
  expect(r.lanes.map((l) => l.id)).toEqual(["ann"]);
});

test("cell ids round-trip, and card or column ids are not cells", () => {
  expect(parseCellId(cellId("ann", null))).toEqual({ lane: "ann", column: null });
  expect(parseCellId("col_todo")).toBeNull();
});
