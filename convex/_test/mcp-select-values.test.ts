// @vitest-environment edge-runtime
// wrathnote: P9, end to end through POST /mcp, the way a real client calls it.
// Reading back through MCP alone is not enough: it echoed the bad labels, so
// these assert on what is STORED, which is what the app renders.
import { expect, test } from "vitest";
import { internal } from "../_generated/api";
import { testCtx, seedUser } from "../testHarness.test";
import { sha256Hex } from "../_shared/hash";

async function setup() {
  const t = testCtx();
  const { userId } = await seedUser(t);
  const token = "nsn_test_token";
  await t.run(async (ctx) => {
    await ctx.db.insert("mcpTokens", {
      userId, label: "t", tokenHash: await sha256Hex(token), createdAt: 1, revoked: false,
    });
  });
  const call = async (name: string, args: unknown) => {
    const res = await t.fetch("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const body = await res.json();
    return JSON.parse(body.result.content[0].text);
  };
  return { t, userId, call };
}

const SCHEMA = {
  Task: { type: "title" },
  Status: { type: "status", options: ["Backlog", { name: "Done", color: "green" }] },
};

test("a row created over MCP stores the option id and reads back as the label", async () => {
  const { t, call } = await setup();
  const { dbId } = await call("databases_create", { name: "T", properties: SCHEMA });
  const { pageId } = await call("database_rows_create", { dbId, properties: { Task: "A", Status: "Done" } });
  const [db, row] = await t.run(async (ctx) => [await ctx.db.get(dbId), await ctx.db.get(pageId)] as any[]);
  const status = db.properties.find((p: any) => p.name === "Status");
  const done = status.options.find((o: any) => o.name === "Done");
  expect(done.color).toBe("green");
  expect(row.rowProps[status.id]).toBe(done.id);
  expect((await call("databases_rows", { dbId })).rows[0].rowProps.Status).toBe("Done");
});

test("an unknown label is an error, not a stored value", async () => {
  const { call } = await setup();
  const { dbId } = await call("databases_create", { name: "T", properties: SCHEMA });
  expect((await call("database_rows_create", { dbId, properties: { Status: "Nope" } })).error).toMatch(/no option/);
});

test("databases_set_schema repairs a legacy database, and is safe to repeat", async () => {
  const { t, userId, call } = await setup();
  const dbId = await t.mutation(internal.mcp.internal.createDatabase, {
    userId, name: "Legacy",
    properties: [
      { id: "ti", name: "Task", type: "text" },
      { id: "st", name: "Status", type: "status", options: [{ id: "b", value: "Backlog" }, { id: "d", value: "Done" }] },
    ],
  });
  for (let i = 0; i < 205; i++) { // crosses the batch boundary
    await t.mutation(internal.mcp.internal.createRow, { userId, dbId, title: `${i}`, rowProps: { st: i % 2 ? "Done" : "Backlog" } });
  }
  const args = { dbId, properties: { Status: { type: "status", options: [{ name: "Done", color: "green" }] } } };
  expect((await call("databases_set_schema", args)).rowsRepaired).toBe(205);
  expect((await call("databases_set_schema", args)).rowsRepaired).toBe(0);
  const { db, vals } = await t.run(async (ctx) => {
    const doc = (await ctx.db.get(dbId)) as any;
    const rows = await Promise.all(doc.rowIds.map((r: any) => ctx.db.get(r)));
    return { db: doc, vals: rows.map((r: any) => r.rowProps.st) };
  });
  expect(db.properties[1].options).toEqual([
    { id: "b", name: "Backlog", color: "gray" }, { id: "d", name: "Done", color: "green" },
  ]);
  expect(new Set(vals)).toEqual(new Set(["b", "d"]));
});

test("repair refuses another user's database", async () => {
  const { t, userId } = await setup();
  const other = await seedUser(t, { email: "o@example.com" });
  const dbId = await t.mutation(internal.mcp.internal.createDatabase, { userId });
  await expect(t.mutation(internal.mcp.internal.repairSelectRows, { userId: other.userId, dbId, offset: 0 }))
    .rejects.toThrow("Not found");
});

// wrathnote: P14. Same rule for dates: the app shows a date stored as text as "Empty".
const DATED = { Task: { type: "title" }, Due: { type: "date" } };
async function stored(t: ReturnType<typeof testCtx>, dbId: any, pageId: any) {
  const [db, row] = await t.run(async (ctx) => [await ctx.db.get(dbId), await ctx.db.get(pageId)] as any[]);
  return row.rowProps[db.properties.find((p: any) => p.name === "Due").id];
}

test("a date created over MCP is stored the way the app reads it", async () => {
  const { t, call } = await setup();
  const { dbId } = await call("databases_create", { name: "T", properties: DATED });
  const { pageId } = await call("database_rows_create", { dbId, properties: { Task: "A", Due: "2026-05-20" } });
  expect(await stored(t, dbId, pageId)).toEqual({ date: "2026-05-20" });
});

test("a date updated over MCP is stored that way too, and null clears it", async () => {
  const { t, call } = await setup();
  const { dbId } = await call("databases_create", { name: "T", properties: DATED });
  const { pageId } = await call("database_rows_create", { dbId, properties: { Task: "A" } });
  await call("database_rows_update", { pageId, properties: { Due: "2026-05-20T09:30" } });
  expect(await stored(t, dbId, pageId)).toEqual({ date: "2026-05-20", time: "09:30" });
  await call("database_rows_update", { pageId, properties: { Due: null } });
  expect(await stored(t, dbId, pageId)).toBeNull();
});

test("an unreadable date is an error, and changes nothing", async () => {
  const { t, call } = await setup();
  const { dbId } = await call("databases_create", { name: "T", properties: DATED });
  const { pageId } = await call("database_rows_create", { dbId, properties: { Task: "A", Due: "2026-05-20" } });
  expect((await call("database_rows_update", { pageId, properties: { Task: "B", Due: "soon" } })).error).toMatch(/Due/);
  expect(await stored(t, dbId, pageId)).toEqual({ date: "2026-05-20" });
  expect((await call("databases_rows", { dbId })).rows[0].title).toBe("A");
});

test("databases_set_schema repairs dates stored as text, and only those", async () => {
  const { t, userId, call } = await setup();
  const { dbId } = await call("databases_create", { name: "T", properties: DATED });
  const db = await t.run(async (ctx) => (await ctx.db.get(dbId)) as any);
  const due = db.properties.find((p: any) => p.name === "Due").id;
  const odd = { time: "09:30" }; // the app can store this; it is not ours to judge
  const before = ["2026-05-20", "soon", "", null, { date: "2026-05-21", end: "2026-05-22" }, odd, { date: "2026-05-21", end: "" }];
  const ids: any[] = [];
  for (const v of before) {
    ids.push(await t.mutation(internal.mcp.internal.createRow, { userId, dbId, title: "r", rowProps: { [due]: v } }));
  }
  expect((await call("databases_set_schema", { dbId, properties: DATED })).rowsRepaired).toBe(1);
  expect((await call("databases_set_schema", { dbId, properties: DATED })).rowsRepaired).toBe(0);
  const after = await Promise.all(ids.map((id) => stored(t, dbId, id)));
  expect(after).toEqual([{ date: "2026-05-20" }, ...before.slice(1)]);
});
