// @vitest-environment edge-runtime
// wrathnote: P15. A pasted workout fills its database row through the app's
// own access check, and only the properties that are still empty.
import { expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { testCtx, seedUser } from "../testHarness.test";

const fields = {
  routine: "Push Day", date: "2026-10-22", start: "7:30pm",
  exercises: 3, link: "https://hevy.com/workout/abc123", notes: "Short on time today",
};

async function setup() {
  const t = testCtx();
  const owner = await seedUser(t);
  const dbId = await owner.asUser.mutation(api.databases.create, { name: "Sessions" } as never) as Id<"databases">;
  const props = [
    { id: "d", name: "Date", type: "date" },
    { id: "r", name: "Routine", type: "select", options: [{ id: "opt-push", name: "Push Day", color: "blue" }] },
    { id: "s", name: "Start", type: "text" },
    { id: "e", name: "Exercises", type: "number" },
    { id: "h", name: "Hevy", type: "url" },
  ];
  await t.run(async (ctx) => { await ctx.db.patch(dbId, { properties: props as never }); });
  const rowId = await owner.asUser.mutation(api.databases.addRow, { dbId }) as Id<"pages">;
  return { t, owner, dbId, rowId };
}

test("fills the row's empty properties and suggests a title for an untitled row", async () => {
  const { t, owner, rowId } = await setup();
  const res = await owner.asUser.mutation(api.features.workouts.mutations.fillRow, { pageId: rowId, fields });
  expect(res).toEqual({
    filled: ["Date", "Routine", "Start", "Exercises", "Hevy"],
    linkStored: true,
    title: "Push Day · Oct 22",
  });
  const row = await t.run((ctx) => ctx.db.get(rowId));
  expect(row?.rowProps).toMatchObject({
    d: { date: "2026-10-22" }, r: "opt-push", s: "7:30pm", e: 3, h: "https://hevy.com/workout/abc123",
  });
});

test("a titled row keeps its title and its filled values", async () => {
  const { t, owner, rowId } = await setup();
  await t.run(async (ctx) => { await ctx.db.patch(rowId, { title: "Mine", rowProps: { s: "6am" } }); });
  const res = await owner.asUser.mutation(api.features.workouts.mutations.fillRow, { pageId: rowId, fields });
  expect(res.title).toBeNull();
  expect(res.filled).not.toContain("Start");
  expect((await t.run((ctx) => ctx.db.get(rowId)))?.rowProps).toMatchObject({ s: "6am" });
});

test("a page that is not a row gets a title suggestion and nothing else", async () => {
  const { owner } = await setup();
  const pageId = await owner.asUser.mutation(api.pages.create, { parentId: null, title: "" });
  const res = await owner.asUser.mutation(api.features.workouts.mutations.fillRow, { pageId, fields });
  expect(res).toEqual({ filled: [], linkStored: false, title: "Push Day · Oct 22" });
});

test("someone outside the workspace cannot fill the row", async () => {
  const { t, rowId } = await setup();
  const stranger = await seedUser(t, { email: "stranger@example.com" });
  await expect(
    stranger.asUser.mutation(api.features.workouts.mutations.fillRow, { pageId: rowId, fields }),
  ).rejects.toThrow();
  expect((await t.run((ctx) => ctx.db.get(rowId)))?.rowProps ?? {}).toEqual({});
});

test.each([
  ["a date that is not a day", { ...fields, date: "Oct 22" }],
  ["a link that is not a web address", { ...fields, link: "javascript:alert(1)" }],
  ["a negative exercise count", { ...fields, exercises: -1 }],
  ["an overlong note", { ...fields, notes: "x".repeat(5001) }],
])("%s is refused", async (_label, bad) => {
  const { owner, rowId } = await setup();
  await expect(
    owner.asUser.mutation(api.features.workouts.mutations.fillRow, { pageId: rowId, fields: bad }),
  ).rejects.toThrow();
});
