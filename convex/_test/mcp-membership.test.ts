// @vitest-environment edge-runtime
// wrathnote: P12, MCP authorizes by workspace membership, like the app.
//
// Everything goes through POST /mcp with a real token, and anything that
// matters is asserted on what is STORED: a denied call that still wrote, or an
// allowed one that wrote into the wrong workspace, would look fine in a reply.
//
// The stake: the owner's personal workspace holds private notes, and a teammate
// is an editor of a DIFFERENT workspace. `PRIVATE` must never reach them.
import { describe, expect, test } from "vitest";
import { api, internal } from "../_generated/api";
import { testCtx, seedUser } from "../testHarness.test";
import { sha256Hex } from "../_shared/hash";
import { insertPageBlocks, newPageBlockFields } from "../_shared/pageContent";
import type { Id } from "../_generated/dataModel";

const PRIVATE = "PrivateHealthNote";

type T = ReturnType<typeof testCtx>;
type Reply = { error: boolean; text: string; json: any };

async function person(t: T, name: string) {
  const { userId, asUser } = await seedUser(t, { email: `${name}@example.com`, name });
  const token = `nsn_${name}`;
  await t.run(async (ctx) => {
    await ctx.db.insert("mcpTokens", {
      userId, label: name, tokenHash: await sha256Hex(token), createdAt: 1, revoked: false,
    });
  });
  const call = async (tool: string, args: Record<string, unknown> = {}): Promise<Reply> => {
    const res = await t.fetch("/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } }),
    });
    const body = await res.json();
    const text: string = body.result?.content?.[0]?.text ?? JSON.stringify(body);
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* protocol-level error */ }
    return { error: body.result?.isError === true || !body.result, text, json };
  };
  const rest = async (tool: string, params: Record<string, unknown> = {}) => {
    const res = await t.fetch("/mcp/v1", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ tool, params }),
    });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) };
  };
  const personal = await asUser.mutation(api.workspaces.ensureBootstrapped, {});
  return { userId, asUser, call, rest, personal, name };
}
type Person = Awaited<ReturnType<typeof person>>;

const rowsOf = (t: T, dbId: Id<"databases">) => t.run(async (ctx) => {
  const db = (await ctx.db.get(dbId))!;
  return await Promise.all(db.rowIds.map((id) => ctx.db.get(id as Id<"pages">)));
});
const get = (t: T, id: string) => t.run(async (ctx) => ctx.db.get(id as Id<"pages">));

/** Every content document, so "denied" can mean "nothing at all changed". */
const dump = (t: T) => t.run(async (ctx) => {
  const out: unknown[] = [];
  for (const table of ["pages", "pageBlocks", "databases", "comments", "snapshots", "pageLinks", "workspaceMembers", "workspaces"] as const) {
    out.push(await ctx.db.query(table).take(500));
  }
  return JSON.stringify(out);
});

async function join(t: T, owner: Person, ws: Id<"workspaces">, who: Person, role: "editor" | "viewer") {
  const { code } = await owner.asUser.mutation(api.invites.create, { workspaceId: ws, role });
  await who.asUser.mutation(api.invites.accept, { code });
}

/** A guest in someone's personal workspace. Stored directly: the app may refuse
 *  such an invite, but a membership from before that rule still counts. */
const guest = (t: T, workspaceId: Id<"workspaces">, who: Person, role: "editor" | "viewer") =>
  t.run((ctx) => ctx.db.insert("workspaceMembers", { workspaceId, userId: who.userId, role, joinedAt: 1 }));

async function world() {
  const t = testCtx();
  const owner = await person(t, "owner");
  const editor = await person(t, "editor");
  const viewer = await person(t, "viewer");
  const stranger = await person(t, "stranger");

  // Owner's personal workspace: what must never leak.
  const privatePage = await owner.asUser.mutation(api.pages.create, { parentId: null, title: PRIVATE });
  const privateDb = await owner.asUser.mutation(api.databases.create, { name: `${PRIVATE}Db` });
  // `searchText` is set because convex-test's search throws on a doc without one.
  const privateRow = await owner.asUser.mutation(api.databases.addRow, { dbId: privateDb, init: { title: `${PRIVATE}Row`, searchText: `${PRIVATE}Row` } });
  const privateTrash = await owner.asUser.mutation(api.pages.create, { parentId: null, title: `${PRIVATE}Trash` });
  await owner.asUser.mutation(api.pages.trash, { pageId: privateTrash });
  await owner.asUser.mutation(api.pages.appendMarkdown, { pageId: privatePage, markdown: `${PRIVATE} body #${PRIVATE}Tag` });

  // The shared workspace, with a board the owner created in the app.
  const ws = await owner.asUser.mutation(api.workspaces.create, { name: "Team" });
  await owner.asUser.mutation(api.workspaces.setActive, { workspaceId: ws });
  const page = await owner.asUser.mutation(api.pages.create, { parentId: null, title: "Team notes" });
  await owner.asUser.mutation(api.pages.appendMarkdown, { pageId: page, markdown: "first body #teamtag" });
  const child = await owner.asUser.mutation(api.pages.create, { parentId: page, title: "Team child" });
  const db = await owner.asUser.mutation(api.databases.create, { name: "Board" });
  const row = await owner.asUser.mutation(api.databases.addRow, { dbId: db, init: { title: "Owner task", searchText: "Owner task" } });
  const trashed = await owner.asUser.mutation(api.pages.create, { parentId: null, title: "Team trash" });
  await owner.asUser.mutation(api.pages.trash, { pageId: trashed });
  const commentId = (await t.mutation(internal.mcp.internal.createComment, { userId: owner.userId, pageId: page, text: "hello team" })).commentId;
  const snapshotId = (await t.mutation(internal.mcp.internal.createSnapshot, { userId: owner.userId, pageId: page })).snapshotId;

  await join(t, owner, ws, editor, "editor");
  await join(t, owner, ws, viewer, "viewer");
  for (const who of [editor, viewer]) await who.asUser.mutation(api.workspaces.setActive, { workspaceId: ws });

  return { t, owner, editor, viewer, stranger, ws, page, child, db, row, trashed, commentId, snapshotId, privatePage, privateDb, privateRow, privateTrash };
}
type World = Awaited<ReturnType<typeof world>>;

/** A page or database that predates workspaces: no `workspaceId` at all. */
const legacyPage = (t: T, userId: Id<"users">, title: string) => t.run(async (ctx) => {
  const blocks = [{ id: "b1", type: "paragraph", text: title }];
  const id = await ctx.db.insert("pages", {
    userId, parentId: null, title, icon: "x", cover: null, ...newPageBlockFields(blocks),
    favorite: false, trashed: false, searchText: title, createdAt: 1, updatedAt: 1,
  });
  await insertPageBlocks(ctx, id, blocks);
  return id;
});
const legacyDb = (t: T, userId: Id<"users">, name: string) => t.run((ctx) => ctx.db.insert("databases", {
  userId, name, icon: "x", properties: [{ id: "n", name: "Name", type: "text" }], rowIds: [],
  views: [{ id: "v", name: "Table", type: "table", sorts: [], filters: [], search: "" }], activeViewId: "v",
  createdAt: 1, updatedAt: 1,
}));

// ── Tool matrix ───────────────────────────────────────────────────────
// Each tool, aimed at one target set. The last test in this block fails when a
// tool is added without being placed here, so none can skip the denial tests.
type Target = { page: string; child: string; db: string; row: string; trashed: string; commentId: string; snapshotId: string; ws: string };

const READS_BY_ID: Record<string, (w: Target) => Record<string, unknown>> = {
  pages_get: (w) => ({ pageId: w.page }),
  databases_get: (w) => ({ dbId: w.db }),
  databases_rows: (w) => ({ dbId: w.db }),
  comments_list: (w) => ({ pageId: w.page }),
  snapshots_list: (w) => ({ pageId: w.page }),
};
const GRAPH_BY_ID: Record<string, (w: Target) => Record<string, unknown>> = {
  graph_backlinks: (w) => ({ pageId: w.page }),
  graph_links: (w) => ({ pageId: w.page }),
  graph_neighbors: (w) => ({ pageId: w.page }),
  graph_unlinked_mentions: (w) => ({ pageId: w.page }),
  graph_related: (w) => ({ pageId: w.page }),
};
const LISTS: Record<string, Record<string, unknown>> = {
  pages_list: {}, pages_search: { query: PRIVATE }, databases_list: {}, trash_list: {},
  graph_global: { includeTags: true }, graph_tags: {}, graph_by_tag: { tag: `${PRIVATE}Tag` },
};
const WRITES: Record<string, (w: Target) => Record<string, unknown>> = {
  pages_append_markdown: (w) => ({ pageId: w.page, markdown: "HACK" }),
  pages_create: (w) => ({ parentId: w.page, title: "HACK" }),
  pages_set_title: (w) => ({ pageId: w.page, title: "HACK" }),
  pages_set_icon: (w) => ({ pageId: w.page, icon: "X" }),
  pages_replace_blocks: (w) => ({ pageId: w.page, markdown: "HACK" }),
  pages_trash: (w) => ({ pageId: w.page }),
  pages_duplicate: (w) => ({ pageId: w.page }),
  pages_embed_database: (w) => ({ pageId: w.page, dbId: w.db }),
  pages_append_columns: (w) => ({ pageId: w.page, columns: ["HACK", "HACK"] }),
  pages_move: (w) => ({ pageId: w.child, parentId: null }),
  pages_restore: (w) => ({ pageId: w.trashed }),
  pages_delete_permanent: (w) => ({ pageId: w.trashed }),
  pages_set_favorite: (w) => ({ pageId: w.page, favorite: true }),
  databases_create_inline: (w) => ({ pageId: w.page, name: "HACK", properties: { A: { type: "text" } } }),
  databases_set_name: (w) => ({ dbId: w.db, name: "HACK" }),
  databases_set_schema: (w) => ({ dbId: w.db, properties: { Hack: { type: "text" } } }),
  databases_trash: (w) => ({ dbId: w.db }),
  databases_restore: (w) => ({ dbId: w.db }),
  database_rows_create: (w) => ({ dbId: w.db, properties: {} }),
  database_rows_update: (w) => ({ pageId: w.row, properties: {} }),
  database_rows_trash: (w) => ({ pageId: w.row }),
  note_link: (w) => ({ fromPageId: w.page, to: "HACK" }),
  note_tag: (w) => ({ pageId: w.page, tag: "hack" }),
  structure_upsert: (w) => ({ source: "s", parentId: w.page, nodes: [{ key: "k", title: "HACK" }] }),
  comments_create: (w) => ({ pageId: w.page, text: "HACK" }),
  comments_resolve: (w) => ({ commentId: w.commentId, resolved: true }),
  comments_delete: (w) => ({ commentId: w.commentId }),
  snapshots_create: (w) => ({ pageId: w.page }),
  snapshots_restore: (w) => ({ snapshotId: w.snapshotId }),
};
/** No target id: these create at the top level of the ACTIVE workspace. */
const CREATES: Record<string, Record<string, unknown>> = {
  pages_create: { title: "HACK" },
  databases_create: { name: "HACK", properties: { A: { type: "text" } } },
  note_create_linked: { title: "HACK" },
  structure_upsert: { source: "s", nodes: [{ key: "k", title: "HACK" }] },
};

async function expectNothing(w: World, who: Person, target: Target) {
  for (const [tool, args] of Object.entries(READS_BY_ID)) {
    const r = await who.call(tool, args(target));
    expect(r.error, `${tool}: ${r.text}`).toBe(true);
    expect(r.text, tool).toMatch(/not found/i);
  }
  for (const [tool, args] of Object.entries(GRAPH_BY_ID)) {
    const r = await who.call(tool, args(target));
    expect(Object.values(r.json).every((v) => Array.isArray(v) && v.length === 0), `${tool}: ${r.text}`).toBe(true);
  }
  for (const [tool, args] of Object.entries(WRITES)) {
    const before = await dump(w.t);
    const r = await who.call(tool, args(target));
    expect(r.error, `${tool}: ${r.text}`).toBe(true);
    expect(r.text, tool).toMatch(/not found/i);
    expect(await dump(w.t), `${tool} changed stored data`).toBe(before);
  }
}

describe("tool matrix", () => {
  test("a non-member gets 'Not found' from every tool and changes nothing", async () => {
    const w = await world();
    await expectNothing(w, w.stranger, w);
  });

  test("a removed member gets 'Not found' from every tool, even for rows they created", async () => {
    const w = await world();
    const made = (await w.editor.call("database_rows_create", { dbId: w.db, properties: {} })).json.pageId;
    const own = (await w.editor.call("pages_create", { parentId: w.page, title: "Mine" })).json.pageId;
    const comment = (await w.editor.call("comments_create", { pageId: own, text: "mine" })).json.commentId;
    const snap = (await w.editor.call("snapshots_create", { pageId: own })).json.snapshotId;
    expect([made, own, comment, snap].every(Boolean)).toBe(true);
    await w.editor.asUser.mutation(api.workspaces.leave, { workspaceId: w.ws });
    await expectNothing(w, w.editor, w);
    await expectNothing(w, w.editor, { ...w, page: own, child: own, row: made, trashed: own, commentId: comment, snapshotId: snap });
    for (const [tool, args] of Object.entries(LISTS)) {
      const r = await w.editor.call(tool, args);
      expect(r.text, tool).not.toMatch(/Team notes|Board|Owner task|teamtag/);
    }
  });

  test("a viewer reads everything and writes nothing", async () => {
    const w = await world();
    for (const [tool, args] of Object.entries(READS_BY_ID)) {
      if (tool === "snapshots_list") continue; // creator-only, see below
      const r = await w.viewer.call(tool, args(w));
      expect(r.error, `${tool}: ${r.text}`).toBe(false);
    }
    expect((await w.viewer.call("pages_get", { pageId: w.page })).text).toContain("first body");
    expect((await w.viewer.call("databases_rows", { dbId: w.db })).text).toContain("Owner task");
    for (const [tool, args] of Object.entries(WRITES)) {
      const before = await dump(w.t);
      const r = await w.viewer.call(tool, args(w));
      expect(r.error, `${tool}: ${r.text}`).toBe(true);
      expect(r.text, tool).toMatch(/Not authorized/);
      expect(await dump(w.t), `${tool} changed stored data`).toBe(before);
    }
    for (const [tool, args] of Object.entries(CREATES)) {
      const before = await dump(w.t);
      const r = await w.viewer.call(tool, args);
      expect(r.text, tool).toMatch(/Not authorized/);
      expect(await dump(w.t), `${tool} changed stored data`).toBe(before);
    }
  });

  test("a shared-workspace member cannot reach the owner's personal workspace", async () => {
    const w = await world();
    const target: Target = {
      page: w.privatePage, child: w.privatePage, db: w.privateDb, row: w.privateRow,
      trashed: w.privateTrash, ws: w.owner.personal,
      commentId: (await w.t.mutation(internal.mcp.internal.createComment, { userId: w.owner.userId, pageId: w.privatePage, text: PRIVATE })).commentId,
      snapshotId: (await w.t.mutation(internal.mcp.internal.createSnapshot, { userId: w.owner.userId, pageId: w.privatePage })).snapshotId,
    };
    for (const who of [w.editor, w.viewer, w.stranger]) {
      await expectNothing(w, who, target);
      for (const [tool, args] of Object.entries(LISTS)) {
        expect((await who.call(tool, args)).text, `${who.name} ${tool}`).not.toContain(PRIVATE);
        const r = await who.call(tool, { ...args, workspaceId: w.owner.personal });
        expect(r.error, `${who.name} ${tool}: ${r.text}`).toBe(true);
        expect(r.text, tool).toMatch(/Not found/);
      }
    }
  });

  test("every tool the server offers is covered by this matrix", async () => {
    const w = await world();
    const res = await w.t.fetch("/mcp", {
      method: "POST",
      headers: { authorization: "Bearer nsn_owner", "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const offered = (await res.json()).result.tools.map((x: { name: string }) => x.name);
    const covered = new Set([READS_BY_ID, GRAPH_BY_ID, LISTS, WRITES, CREATES].flatMap((m) => Object.keys(m)));
    expect(offered.filter((n: string) => !covered.has(n))).toEqual(["workspaces_list"]);
  });
});

// ── The shared board ──────────────────────────────────────────────────
describe("shared board", () => {
  test("an editor finds, reads and edits a board they did not create", async () => {
    const w = await world();
    expect((await w.editor.call("databases_list")).json.databases.map((d: any) => d.dbId)).toContain(w.db);
    expect((await w.editor.call("databases_get", { dbId: w.db })).json.name).toBe("Board");
    const r = await w.editor.call("database_rows_update", { pageId: w.row, properties: { Status: "Done", Name: "Edited" } });
    expect(r.error, r.text).toBe(false);
    const status = (await w.t.run((ctx) => ctx.db.get(w.db)))!.properties.find((p: any) => p.name === "Status");
    const done = status.options.find((o: any) => o.name === "Done").id;
    expect((await get(w.t, w.row))?.rowProps[status.id]).toBe(done);
    expect((await w.editor.call("pages_append_markdown", { pageId: w.page, markdown: "from editor" })).error).toBe(false);
    expect((await w.owner.call("pages_get", { pageId: w.page })).text).toContain("from editor");
  });

  test("both members see rows the other one added", async () => {
    const w = await world();
    const added = (await w.editor.call("database_rows_create", { dbId: w.db, properties: {} })).json.pageId;
    for (const who of [w.owner, w.editor, w.viewer]) {
      const rows = (await who.call("databases_rows", { dbId: w.db })).json.rows.map((r: any) => r.pageId);
      expect(rows.sort(), who.name).toEqual([w.row, added].sort());
    }
    expect((await w.owner.call("database_rows_update", { pageId: added, properties: { Name: "x" } })).error).toBe(false);
  });

  test("a new row is stamped with the board's workspace, not the caller's active one", async () => {
    const w = await world();
    for (const who of [w.owner, w.editor]) {
      await who.asUser.mutation(api.workspaces.setActive, { workspaceId: who.personal });
      const { pageId } = (await who.call("database_rows_create", { dbId: w.db, properties: {} })).json;
      expect((await get(w.t, pageId))?.workspaceId, who.name).toBe(w.ws);
    }
    expect((await rowsOf(w.t, w.db)).every((r) => r?.workspaceId === w.ws)).toBe(true);
  });

  test("a copy is stamped with the source page's workspace, not the caller's active one", async () => {
    const w = await world();
    await w.editor.asUser.mutation(api.workspaces.setActive, { workspaceId: w.editor.personal });
    const copy = (await w.editor.call("pages_duplicate", { pageId: w.page })).json.pageId;
    expect((await get(w.t, copy))?.workspaceId).toBe(w.ws);
    const back = (await w.owner.call("pages_duplicate", { pageId: w.privatePage })).json.pageId;
    expect((await get(w.t, back))?.workspaceId).toBe(w.owner.personal);
  });

  test("a subpage, an inline database and a grafted tree land in the host page's workspace", async () => {
    const w = await world();
    await w.editor.asUser.mutation(api.workspaces.setActive, { workspaceId: w.editor.personal });
    const sub = (await w.editor.call("pages_create", { parentId: w.page, title: "Sub" })).json.pageId;
    const inline = (await w.editor.call("databases_create_inline", { pageId: w.page, name: "In", properties: { A: { type: "text" } } })).json.dbId;
    await w.editor.call("structure_upsert", { source: "s", parentId: w.page, nodes: [{ key: "k", title: "Node" }] });
    expect((await get(w.t, sub))?.workspaceId).toBe(w.ws);
    expect((await get(w.t, inline))?.workspaceId).toBe(w.ws);
    const node = await w.t.run((ctx) => ctx.db.query("pages").withIndex("by_workspace_externalKey", (q) => q.eq("workspaceId", w.ws).eq("externalKey", "s:k")).first());
    expect(node?.title).toBe("Node");
  });

  test("set_schema by an editor repairs rows every member created", async () => {
    const w = await world();
    const dbId = (await w.owner.call("databases_create", { name: "L", properties: { S: { type: "status", options: ["Done"] } } })).json.dbId;
    const prop = (await w.owner.call("databases_get", { dbId })).json.properties.find((p: any) => p.name === "S");
    const option = prop.options[0].id;
    for (const who of [w.owner, w.editor]) {
      await w.t.mutation(internal.mcp.internal.createRow, { userId: who.userId, dbId, rowProps: { [prop.id]: "Done" } });
    }
    const r = await w.editor.call("databases_set_schema", { dbId, properties: { S: { type: "status", options: ["Done"] } } });
    expect(r.json.rowsRepaired).toBe(2);
    expect((await rowsOf(w.t, dbId)).map((x) => x?.rowProps[prop.id])).toEqual([option, option]);
  });

  test("a row planted from a private workspace is not listed to, or repaired by, a member without access", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      const db = (await ctx.db.get(w.db))!;
      await ctx.db.patch(w.db, { rowIds: [...db.rowIds, w.privateRow] });
      // A label the repair WOULD rewrite, so "unchanged" means it was refused.
      const status = db.properties.find((p: any) => p.name === "Status");
      await ctx.db.patch(w.privateRow, { rowProps: { [status.id]: "Done" } });
    });
    expect((await w.editor.call("databases_rows", { dbId: w.db })).text).not.toContain(PRIVATE);
    const before = JSON.stringify(await get(w.t, w.privateRow));
    await w.t.mutation(internal.mcp.internal.repairSelectRows, { userId: w.editor.userId, dbId: w.db, offset: 0 });
    expect(JSON.stringify(await get(w.t, w.privateRow))).toBe(before);
  });

  test("permanent delete still needs the trash step, and an editor may do both", async () => {
    const w = await world();
    expect((await w.editor.call("pages_delete_permanent", { pageId: w.page })).text).toMatch(/must be trashed/);
    expect(await get(w.t, w.page)).not.toBeNull();
    expect((await w.editor.call("pages_delete_permanent", { pageId: w.trashed })).error).toBe(false);
    expect(await get(w.t, w.trashed)).toBeNull();
  });
});

// ── Never mix workspaces silently ─────────────────────────────────────
describe("workspace scope", () => {
  test("lists cover the active workspace only, and say which one", async () => {
    const w = await world();
    for (const [tool, args] of Object.entries(LISTS)) {
      const r = await w.owner.call(tool, args);
      expect(r.text, tool).not.toContain(PRIVATE);
      expect(r.json.workspace, tool).toEqual({ workspaceId: w.ws, name: "Team" });
    }
    await w.owner.asUser.mutation(api.workspaces.setActive, { workspaceId: w.owner.personal });
    for (const [tool, args] of Object.entries(LISTS)) {
      const r = await w.owner.call(tool, args);
      expect(r.text, tool).toContain(PRIVATE);
      expect(r.text, tool).not.toMatch(/Team notes|Board|Team trash|teamtag/);
      expect(r.json.workspace.workspaceId, tool).toBe(w.owner.personal);
    }
  });

  test("a search in the personal workspace does not return the caller's own shared pages", async () => {
    const w = await world();
    const r = await w.owner.call("pages_search", { query: "Team", workspaceId: w.owner.personal });
    expect(r.error, r.text).toBe(false);
    expect(r.text).not.toContain("Team notes");
  });

  test("without a membership row the active workspace lists nothing, even for the one who made it", async () => {
    const w = await world();
    await w.t.run(async (ctx) => {
      const rows = await ctx.db.query("workspaceMembers").withIndex("by_user", (q) => q.eq("userId", w.owner.userId)).take(10);
      for (const m of rows) await ctx.db.delete(m._id);
    });
    for (const [tool, args] of Object.entries(LISTS)) {
      const r = await w.owner.call(tool, args);
      expect(r.json.workspace, tool).toBeNull();
      expect(r.text, tool).not.toMatch(/PrivateHealthNote|Team notes/);
    }
  });

  test("workspaceId picks another workspace the caller belongs to", async () => {
    const w = await world();
    await w.editor.asUser.mutation(api.workspaces.setActive, { workspaceId: w.editor.personal });
    expect((await w.editor.call("databases_list")).text).not.toContain("Board");
    const r = await w.editor.call("databases_list", { workspaceId: w.ws });
    expect(r.json.databases.map((d: any) => d.dbId)).toContain(w.db);
    expect((await w.editor.call("pages_search", { query: "Team", workspaceId: w.ws })).text).toContain("Team notes");
  });

  test("a workspaceId that is malformed or from another table is 'Not found'", async () => {
    const w = await world();
    for (const workspaceId of ["nope", w.page, w.db]) {
      for (const [tool, args] of Object.entries(LISTS)) {
        const r = await w.owner.call(tool, { ...args, workspaceId });
        expect(r.error, `${tool}: ${r.text}`).toBe(true);
        expect(r.text, tool).toMatch(/Not found/);
      }
    }
  });

  test("a private database cannot be embedded in a shared page, nor a shared page moved under a private one", async () => {
    const w = await world();
    for (const [tool, args] of [
      ["pages_embed_database", { pageId: w.page, dbId: w.privateDb }],
      ["pages_move", { pageId: w.page, parentId: w.privatePage }],
      ["pages_move", { pageId: w.privatePage, parentId: w.page }],
    ] as const) {
      const before = await dump(w.t);
      const r = await w.owner.call(tool, args);
      expect(r.text, tool).toMatch(/not found/i);
      expect(await dump(w.t), tool).toBe(before);
    }
  });

  test("note_link never copies a private title into a shared page", async () => {
    const w = await world();
    await w.owner.call("note_link", { fromPageId: w.page, to: w.privatePage });
    expect((await w.editor.call("pages_get", { pageId: w.page })).text).not.toContain(PRIVATE);
    const legacy = await legacyPage(w.t, w.owner.userId, `${PRIVATE}Legacy`);
    await w.owner.call("note_link", { fromPageId: w.page, to: legacy });
    expect((await w.editor.call("pages_get", { pageId: w.page })).text).not.toContain(PRIVATE);
  });

  test("page-anchored graph reads stay inside that page's workspace", async () => {
    const w = await world();
    // Links both ways between the shared page and the private one.
    await w.owner.asUser.mutation(api.pages.appendMarkdown, { pageId: w.page, markdown: `see [x](/p/${w.privatePage})` });
    await w.owner.asUser.mutation(api.pages.appendMarkdown, { pageId: w.privatePage, markdown: `Team notes [y](/p/${w.page})` });
    for (const who of [w.owner, w.editor]) {
      for (const [tool, args] of Object.entries(GRAPH_BY_ID)) {
        expect((await who.call(tool, args(w))).text, `${who.name} ${tool}`).not.toContain(PRIVATE);
      }
    }
  });

  test("a member sees links made by other members", async () => {
    const w = await world();
    await w.owner.asUser.mutation(api.pages.appendMarkdown, { pageId: w.child, markdown: `see [x](/p/${w.page})` });
    expect((await w.editor.call("graph_backlinks", { pageId: w.page })).json.backlinks.map((b: any) => b.pageId)).toContain(w.child);
    expect((await w.editor.call("graph_neighbors", { pageId: w.page })).json.nodes.map((n: any) => n.id)).toContain(w.child);
    expect((await w.editor.call("graph_by_tag", { tag: "teamtag" })).json.pages.map((p: any) => p.pageId)).toContain(w.page);
  });
});

// ── Rows with no workspaceId ──────────────────────────────────────────
describe("unstamped rows stay creator-only", () => {
  test("nobody but the creator reaches them", async () => {
    const w = await world();
    const page = await legacyPage(w.t, w.owner.userId, PRIVATE);
    const db = await legacyDb(w.t, w.owner.userId, `${PRIVATE}Db`);
    for (const who of [w.editor, w.stranger]) {
      expect((await who.call("pages_get", { pageId: page })).text).toMatch(/not found/i);
      expect((await who.call("databases_get", { dbId: db })).text).toMatch(/not found/i);
      expect((await who.call("pages_set_title", { pageId: page, title: "HACK" })).text).toMatch(/not found/i);
      expect((await who.call("database_rows_create", { dbId: db })).text).toMatch(/not found/i);
    }
    expect((await w.owner.call("pages_get", { pageId: page })).json.title).toBe(PRIVATE);
    expect((await w.owner.call("databases_get", { dbId: db })).json.name).toBe(`${PRIVATE}Db`);
  });

  test("they are not listed to a guest of the creator's personal workspace", async () => {
    const w = await world();
    const page = await legacyPage(w.t, w.owner.userId, "Unstamped");
    const db = await legacyDb(w.t, w.owner.userId, "UnstampedDb");
    await guest(w.t, w.owner.personal, w.stranger, "editor");
    const scope = { workspaceId: w.owner.personal };
    for (const [tool, args] of Object.entries({ ...LISTS, pages_search: { query: "Unstamped" } })) {
      expect((await w.stranger.call(tool, { ...args, ...scope })).text, tool).not.toContain("Unstamped");
    }
    expect((await w.owner.call("pages_list", { ...scope, limit: 100 })).text).toContain(page);
    expect((await w.owner.call("databases_list", scope)).text).toContain(db);
  });

  test("anything derived from one stays unstamped, even while the shared workspace is active", async () => {
    const w = await world(); // the owner's active workspace is the shared one
    const page = await legacyPage(w.t, w.owner.userId, PRIVATE);
    const db = await legacyDb(w.t, w.owner.userId, `${PRIVATE}Db`);
    const ids = [
      (await w.owner.call("pages_duplicate", { pageId: page })).json.pageId,
      (await w.owner.call("pages_create", { parentId: page, title: PRIVATE })).json.pageId,
      (await w.owner.call("database_rows_create", { dbId: db, properties: {} })).json.pageId,
      (await w.owner.call("databases_create_inline", { pageId: page, name: PRIVATE, properties: { A: { type: "text" } } })).json.dbId,
    ];
    await w.owner.call("structure_upsert", { source: "s", parentId: page, nodes: [{ key: "k", title: PRIVATE }] });
    for (const id of ids) {
      const doc = await get(w.t, id);
      expect(doc).not.toBeNull();
      expect(doc?.workspaceId).toBeUndefined();
    }
    for (const [tool, args] of Object.entries(LISTS)) {
      expect((await w.editor.call(tool, args)).text, tool).not.toContain(PRIVATE);
    }
  });

  test("one user's unstamped page cannot be linked to, moved under, or titled through by another's", async () => {
    const w = await world();
    const theirs = await legacyPage(w.t, w.owner.userId, PRIVATE);
    const mine = await legacyPage(w.t, w.editor.userId, "Mine");
    const before = await dump(w.t);
    expect((await w.editor.call("pages_move", { pageId: mine, parentId: theirs })).text).toMatch(/Not found/);
    expect(await dump(w.t)).toBe(before);
    await w.editor.call("note_link", { fromPageId: mine, to: theirs });
    expect((await w.editor.call("pages_get", { pageId: mine })).text).not.toContain(PRIVATE);
    // A mention by id in the editor's own personal page must not resolve to its title.
    const ws = w.editor.personal;
    await w.editor.asUser.mutation(api.workspaces.setActive, { workspaceId: ws });
    const note = await w.editor.asUser.mutation(api.pages.create, { parentId: null, title: "n" });
    await w.editor.asUser.mutation(api.pages.appendMarkdown, { pageId: note, markdown: `[x](/p/${theirs})` });
    const links = await w.editor.call("graph_links", { pageId: note });
    expect(links.json.links).toHaveLength(1);
    expect(links.text).not.toContain(PRIVATE);
  });

  test("a guest's own unstamped pages do not show up in someone else's personal workspace", async () => {
    const w = await world();
    await legacyPage(w.t, w.stranger.userId, "GuestOwn");
    await guest(w.t, w.owner.personal, w.stranger, "editor");
    const r = await w.stranger.call("pages_search", { query: "GuestOwn", workspaceId: w.owner.personal });
    expect(r.json.results).toEqual([]);
  });

  test("an unstamped page has no graph home in a workspace that is not personal", async () => {
    const w = await world();
    const page = await legacyPage(w.t, w.stranger.userId, "Mentioned");
    await w.t.run(async (ctx) => {
      await ctx.db.patch(w.stranger.personal, { isPersonal: false });
    });
    await w.stranger.asUser.mutation(api.workspaces.setActive, { workspaceId: w.stranger.personal });
    await w.stranger.asUser.mutation(api.pages.create, { parentId: null, title: "Mentioned twice" });
    const r = await w.stranger.call("graph_unlinked_mentions", { pageId: page });
    expect(r.json.mentions).toEqual([]);
  });

  test("pages_move refuses a cycle that passes through a page of another workspace", async () => {
    const w = await world();
    const [a, b, c] = [await legacyPage(w.t, w.owner.userId, "A"), w.privatePage, await legacyPage(w.t, w.owner.userId, "C")];
    await w.t.run(async (ctx) => {
      await ctx.db.patch(b, { parentId: a });
      await ctx.db.patch(c, { parentId: b });
    });
    const before = await dump(w.t);
    expect((await w.owner.call("pages_move", { pageId: a, parentId: c })).text).toMatch(/own descendant/);
    expect(await dump(w.t)).toBe(before);
  });

  test("structure_upsert under one never matches another user's unstamped page", async () => {
    const w = await world();
    const theirs = await legacyPage(w.t, w.owner.userId, PRIVATE);
    await w.t.run((ctx) => ctx.db.patch(theirs, { externalKey: "s:k" }));
    const mine = await legacyPage(w.t, w.editor.userId, "Mine");
    const args = { source: "s", parentId: mine, nodes: [{ key: "k", title: "HACK", markdown: "HACK" }] };
    expect((await w.editor.call("structure_upsert", args)).json).toMatchObject({ created: 1, updated: 0 });
    expect((await w.editor.call("structure_upsert", args)).json).toMatchObject({ created: 0, updated: 1 });
    expect((await get(w.t, theirs))?.title).toBe(PRIVATE);
  });
});

// ── Ids from the wrong table ──────────────────────────────────────────
test("an id from another table is 'Not found' and touches nothing", async () => {
  const w = await world();
  const member = await w.t.run(async (ctx) => (await ctx.db.query("workspaceMembers").withIndex("by_user", (q) => q.eq("userId", w.editor.userId)).take(5)).find((m) => m.workspaceId === w.ws)!._id);
  for (const wrong of [member, w.ws, w.commentId, w.snapshotId, "garbage"]) {
    await expectNothing(w, w.editor, {
      page: wrong, child: wrong, db: wrong, row: wrong, trashed: wrong, ws: w.ws,
      commentId: wrong === w.commentId ? w.page : wrong,
      snapshotId: wrong === w.snapshotId ? w.page : wrong,
    });
  }
  await expectNothing(w, w.editor, { page: w.db, child: w.db, db: w.page, row: w.db, trashed: w.db, ws: w.ws, commentId: w.page, snapshotId: w.page });
});

// ── At least as strict as the app ─────────────────────────────────────
describe("comments and snapshots", () => {
  test("members read and write comments; only the author or the page's creator moderates", async () => {
    const w = await world();
    expect((await w.viewer.call("comments_list", { pageId: w.page })).text).toContain("hello team");
    const mine = (await w.editor.call("comments_create", { pageId: w.page, text: "editor here" })).json.commentId;
    for (const [tool, args] of [["comments_resolve", { resolved: true }], ["comments_delete", {}]] as const) {
      const before = await dump(w.t);
      expect((await w.editor.call(tool, { commentId: w.commentId, ...args })).text, tool).toMatch(/Not found/);
      expect(await dump(w.t), tool).toBe(before);
    }
    expect((await w.editor.call("comments_resolve", { commentId: mine, resolved: true })).error).toBe(false);
    expect((await w.owner.call("comments_delete", { commentId: mine })).error).toBe(false);
  });

  test("version history belongs to the page's creator, as in the app", async () => {
    const w = await world();
    for (const [tool, args] of [
      ["snapshots_list", { pageId: w.page }],
      ["snapshots_create", { pageId: w.page }],
      ["snapshots_restore", { snapshotId: w.snapshotId }],
    ] as const) {
      const before = await dump(w.t);
      expect((await w.editor.call(tool, args)).text, tool).toMatch(/Not found/);
      expect(await dump(w.t), tool).toBe(before);
    }
    expect((await w.owner.call("snapshots_restore", { snapshotId: w.snapshotId })).error).toBe(false);
  });

  test("a snapshot someone else took is not restorable, even onto the caller's own page", async () => {
    const w = await world();
    const mine = (await w.editor.call("pages_create", { parentId: w.page, title: "Mine" })).json.pageId;
    const { snapshotId } = (await w.editor.call("snapshots_create", { pageId: mine })).json;
    await w.t.run((ctx) => ctx.db.patch(snapshotId as Id<"snapshots">, { userId: w.owner.userId, title: PRIVATE }));
    expect((await w.editor.call("snapshots_restore", { snapshotId })).text).toMatch(/Not found/);
    expect((await get(w.t, mine))?.title).toBe("Mine");
  });

  test("an editor's overwrite leaves the creator a restore point that names the editor", async () => {
    const w = await world();
    await w.editor.call("pages_replace_blocks", { pageId: w.page, markdown: "replaced" });
    const snaps = (await w.owner.call("snapshots_list", { pageId: w.page })).json.items;
    const auto = snaps.find((s: any) => s.authorName === "before MCP overwrite");
    expect(auto).toBeTruthy();
    const doc: any = await get(w.t, auto.snapshotId);
    expect(doc.userId).toBe(w.owner.userId);
    expect(doc.authorId).toBe(w.editor.userId);
  });
});

// ── Internal entry points no tool reaches today ───────────────────────
test("createPage refuses a parent and a database from different workspaces; updatePage cannot reparent", async () => {
  const w = await world();
  const before = await dump(w.t);
  await expect(w.t.mutation(internal.mcp.internal.createPage, {
    userId: w.owner.userId, parentId: w.privatePage, rowOfDatabaseId: w.db,
  })).rejects.toThrow("Not found");
  expect(await dump(w.t)).toBe(before);
  await w.t.mutation(internal.mcp.internal.updatePage, { userId: w.owner.userId, pageId: w.page, patch: { parentId: w.privatePage } });
  expect((await get(w.t, w.page))?.parentId).toBeNull();
});

// ── The REST surface shares the same gate ─────────────────────────────
test("POST /mcp/v1 follows the same rules", async () => {
  const w = await world();
  const ids = (r: { json: any }) => r.json.data.results.map((x: any) => x.id);
  expect(ids(await w.editor.rest("nosion-list-databases"))).toContain(w.db);
  expect((await w.editor.rest("nosion-list-databases")).json.data.workspace_id).toBe(w.ws);
  expect((await w.editor.rest("nosion-list-databases", { workspace_id: w.owner.personal })).status).toBe(404);
  expect(ids(await w.editor.rest("nosion-list-rows", { database_id: w.db }))).toContain(w.row);
  const made = (await w.editor.rest("nosion-create-row", { database_id: w.db, properties: {} })).json.data.id;
  expect((await get(w.t, made))?.workspaceId).toBe(w.ws);
  for (const [tool, params] of [
    ["nosion-fetch", { id: w.page }], ["nosion-list-rows", { database_id: w.db }],
    ["nosion-update-page", { page_id: w.page, title: "HACK" }], ["nosion-trash-page", { page_id: w.page }],
    ["nosion-move-page", { page_id: w.child }], ["nosion-duplicate-page", { page_id: w.page }],
    ["nosion-update-database", { database_id: w.db, title: "HACK" }], ["nosion-create-row", { database_id: w.db }],
    ["nosion-update-row", { page_id: w.row }], ["nosion-create-page", { parent_id: w.page, title: "HACK" }],
  ] as const) {
    const before = await dump(w.t);
    expect((await w.stranger.rest(tool, params)).status, tool).toBe(404);
    if (tool !== "nosion-fetch" && tool !== "nosion-list-rows") {
      expect((await w.viewer.rest(tool, params)).status, tool).toBe(403);
    }
    expect(await dump(w.t), tool).toBe(before);
  }
  for (const tool of ["nosion-search", "nosion-list-pages", "nosion-list-databases"]) {
    expect((await w.editor.rest(tool, { query: PRIVATE, page_size: 100 })).text, tool).not.toContain(PRIVATE);
  }
});

// ── References a teammate planted (found by the security review) ──────
describe("planted references, acted on by the owner's own token", () => {
  /** Put the owner's private row id into the shared board, as `databases.update` allows. */
  async function planted() {
    const w = await world();
    const status = (await w.t.run((ctx) => ctx.db.get(w.db)))!.properties.find((p: any) => p.name === "Status");
    await w.t.run((ctx) => ctx.db.patch(w.privateRow, { rowProps: { [status.id]: "Done" } }));
    const rowIds = (await w.t.run((ctx) => ctx.db.get(w.db)))!.rowIds;
    await w.editor.asUser.mutation(api.databases.update, { dbId: w.db, patch: { rowIds: [...rowIds, w.privateRow] } });
    return w;
  }

  test("a private row planted in the shared board is not listed, even to its owner", async () => {
    const w = await planted();
    const r = await w.owner.call("databases_rows", { dbId: w.db });
    expect(r.json.rows.map((x: any) => x.pageId)).toEqual([w.row]);
    expect((await w.owner.rest("nosion-list-rows", { database_id: w.db })).text).not.toContain(PRIVATE);
  });

  test("set_schema by the owner does not rewrite a planted private row", async () => {
    const w = await planted();
    const before = JSON.stringify(await get(w.t, w.privateRow));
    const r = await w.owner.call("databases_set_schema", { dbId: w.db, properties: { Extra: { type: "text" } } });
    expect(r.error, r.text).toBe(false);
    expect(JSON.stringify(await get(w.t, w.privateRow))).toBe(before);
  });

  test("a shared page claiming to be a row of a private database is not updated with that schema", async () => {
    const w = await world();
    // Stored directly: the app may refuse to create one, but MCP must not rely on that.
    const fake = await w.editor.asUser.mutation(api.pages.create, { parentId: null, title: "fake" });
    await w.t.run((ctx) => ctx.db.patch(fake, { rowOfDatabaseId: w.privateDb, rowProps: {} }));
    const before = await dump(w.t);
    const r = await w.owner.call("database_rows_update", { pageId: fake, properties: { Status: "Done" } });
    expect(r.error, r.text).toBe(true);
    expect((await w.owner.rest("nosion-update-row", { page_id: fake, properties: {} })).status).toBe(404);
    expect(await dump(w.t)).toBe(before);
  });

  test("rows stamped with another workspace by the old createRow still list and update for their owner", async () => {
    const w = await world();
    await w.t.run((ctx) => ctx.db.patch(w.row, { workspaceId: w.owner.personal }));
    expect((await w.owner.call("databases_rows", { dbId: w.db })).text).toContain("Owner task");
    expect((await w.owner.call("database_rows_update", { pageId: w.row, properties: { Status: "Done" } })).error).toBe(false);
    expect((await w.editor.call("databases_rows", { dbId: w.db })).text).not.toContain("Owner task");
  });

  test("set_schema leaves a mis-stamped row alone when the caller cannot write that row", async () => {
    const w = await world();
    const status = (await w.t.run((ctx) => ctx.db.get(w.db)))!.properties.find((p: any) => p.name === "Status");
    await w.t.run((ctx) => ctx.db.patch(w.row, { workspaceId: w.owner.personal, rowProps: { [status.id]: "Done" } }));
    const before = JSON.stringify(await get(w.t, w.row));
    const run = () => w.editor.call("databases_set_schema", { dbId: w.db, properties: { Extra: { type: "text" } } });
    expect((await run()).json.rowsRepaired).toBe(0); // not a member of the row's workspace
    await guest(w.t, w.owner.personal, w.editor, "viewer");
    expect((await run()).json.rowsRepaired).toBe(0); // only a viewer there
    expect(JSON.stringify(await get(w.t, w.row))).toBe(before);
  });

  test("a row of a private database that was stamped as shared does not expose that database", async () => {
    const w = await world();
    await w.t.run((ctx) => ctx.db.patch(w.privateRow, { workspaceId: w.ws }));
    const before = await dump(w.t);
    const r = await w.editor.call("database_rows_update", { pageId: w.privateRow, properties: { Status: "nope" } });
    expect(r.text).toMatch(/not found/i);
    expect(await dump(w.t)).toBe(before);
  });

  test("a copy of a row, which is not in rowIds, can still be updated", async () => {
    const w = await world();
    const copy = (await w.editor.call("pages_duplicate", { pageId: w.row })).json.pageId;
    const r = await w.owner.call("database_rows_update", { pageId: copy, properties: { Status: "Done" } });
    expect(r.error, r.text).toBe(false);
  });

  test("note_link to a page outside this workspace is refused and stores nothing, like a missing one", async () => {
    const w = await world();
    const gone = await w.t.run(async (ctx) => {
      const id = await ctx.db.insert("pages", { userId: w.owner.userId, parentId: null, title: "", icon: "", cover: null, blocks: [], favorite: false, trashed: false, createdAt: 1, updatedAt: 1 });
      await ctx.db.delete(id);
      return id;
    });
    const before = await dump(w.t);
    const a = await w.owner.call("note_link", { fromPageId: w.page, to: w.privatePage });
    const b = await w.owner.call("note_link", { fromPageId: w.page, to: gone });
    expect(a.error).toBe(true);
    expect(a.text).toBe(b.text);
    expect(await dump(w.t)).toBe(before);
    expect((await w.owner.call("note_link", { fromPageId: w.page, to: w.child })).json.linkedTitle).toBe("Team child");
  });
});

describe("another member's history and tree", () => {
  const overwrite = async (w: World, who: Person, n: number) => {
    for (let i = 0; i < n; i++) await who.call("pages_replace_blocks", { pageId: w.page, markdown: `v${i}` });
  };

  test("an editor cannot push the creator's snapshots out, over MCP or through the app's own prune", async () => {
    const w = await world();
    await overwrite(w, w.editor, 60);
    expect(await get(w.t, w.snapshotId)).not.toBeNull();
    const listed = (await w.owner.call("snapshots_list", { pageId: w.page, limit: 50 })).json.items;
    expect(listed.map((s: any) => s.snapshotId)).toContain(w.snapshotId);
    for (let i = 0; i < 45; i++) await w.owner.call("snapshots_create", { pageId: w.page });
    await w.owner.asUser.mutation(api.snapshots.create, {
      pageId: w.page, authorName: "o", takenAt: 1, title: "t", icon: "x", cover: null, blocks: [],
    });
    expect(await get(w.t, w.snapshotId)).not.toBeNull();
  });

  test("each author's snapshots stay bounded", async () => {
    const w = await world();
    await overwrite(w, w.editor, 15);
    for (let i = 0; i < 55; i++) await w.owner.call("snapshots_create", { pageId: w.page });
    const by = async (id: string) => (await w.t.run((ctx) => ctx.db.query("snapshots").withIndex("by_user_page", (q) => q.eq("userId", w.owner.userId).eq("pageId", w.page)).take(500))).filter((s) => s.authorId === id).length;
    expect(await by(w.editor.userId)).toBe(10);
    expect(await by(w.owner.userId)).toBe(50);
  });

  test("structure_upsert keeps a restore point when it overwrites another member's page", async () => {
    const w = await world();
    const args = (body: string) => ({ source: "s", parentId: w.page, nodes: [{ key: "k", title: "Node", markdown: body }] });
    await w.owner.call("structure_upsert", args("owner body"));
    await w.editor.call("structure_upsert", args("editor body"));
    const snaps = await w.t.run((ctx) => ctx.db.query("snapshots").withIndex("by_user", (q) => q.eq("userId", w.owner.userId)).take(50));
    expect(snaps.filter((s) => JSON.stringify(s.blocks).includes("owner body"))).toHaveLength(1);
    await w.editor.call("structure_upsert", { source: "s2", parentId: w.page, nodes: [{ key: "k", title: "N", markdown: "mine" }] });
    await w.editor.call("structure_upsert", { source: "s2", parentId: w.page, nodes: [{ key: "k", title: "N", markdown: "mine 2" }] });
    const own = await w.t.run((ctx) => ctx.db.query("snapshots").withIndex("by_user", (q) => q.eq("userId", w.editor.userId)).take(50));
    expect(own).toHaveLength(0);
  });

  test("structure_upsert cannot make a page its own ancestor", async () => {
    const w = await world();
    const up = (parentId: string, nodes: unknown[]) => w.editor.call("structure_upsert", { source: "s", parentId, nodes });
    await up(w.page, [{ key: "a", title: "A", children: [{ key: "b", title: "B" }] }]);
    const find = (k: string) => w.t.run((ctx) => ctx.db.query("pages").withIndex("by_workspace_externalKey", (q) => q.eq("workspaceId", w.ws).eq("externalKey", `s:${k}`)).first());
    const b = (await find("b"))!._id;
    for (const r of [
      () => up(b, [{ key: "a", title: "A" }]),
      () => up(b, [{ key: "b", title: "B" }]),
      () => up(w.page, [{ key: "a", title: "A", children: [{ key: "a", title: "A" }] }]),
    ]) {
      const before = await dump(w.t);
      expect((await r()).text).toMatch(/own descendant/);
      expect(await dump(w.t)).toBe(before);
    }
  });
});

describe("unstamped pages beside a personal workspace", () => {
  const personalDb = async (w: World) => {
    await w.owner.asUser.mutation(api.workspaces.setActive, { workspaceId: w.owner.personal });
    return (await w.owner.call("databases_create", { name: "P", properties: { A: { type: "text" } } })).json.dbId as string;
  };

  test("with no guests, the owner may embed and link between them, as before", async () => {
    const w = await world();
    const page = await legacyPage(w.t, w.owner.userId, "Imported");
    const dbId = await personalDb(w);
    expect((await w.owner.call("pages_embed_database", { pageId: page, dbId })).json.ok).toBe(true);
    expect((await w.owner.call("note_link", { fromPageId: page, to: w.privatePage })).json.linkedTitle).toBe(PRIVATE);
    expect((await w.owner.call("note_link", { fromPageId: w.privatePage, to: page })).json.linkedTitle).toBe("Imported");
  });

  test("with a guest in that workspace they are different audiences", async () => {
    const w = await world();
    const page = await legacyPage(w.t, w.owner.userId, `${PRIVATE}Imported`);
    await guest(w.t, w.owner.personal, w.stranger, "viewer");
    const dbId = await personalDb(w);
    expect((await w.owner.call("pages_embed_database", { pageId: page, dbId })).text).toMatch(/not found/i);
    const before = await dump(w.t);
    expect((await w.owner.call("note_link", { fromPageId: w.privatePage, to: page })).text).toMatch(/Not found/);
    expect(await dump(w.t)).toBe(before);
  });

  test("a one-person workspace that is not the personal one is still a different audience", async () => {
    const w = await world();
    const solo = await w.owner.asUser.mutation(api.workspaces.create, { name: "Solo" });
    await w.owner.asUser.mutation(api.workspaces.setActive, { workspaceId: solo });
    const { dbId } = (await w.owner.call("databases_create", { name: "S", properties: { A: { type: "text" } } })).json;
    const page = await legacyPage(w.t, w.owner.userId, "Imported");
    expect((await w.owner.call("pages_embed_database", { pageId: page, dbId })).text).toMatch(/not found/i);
  });

  test("a shared page is never the same audience as an unstamped one", async () => {
    const w = await world();
    const db = await legacyDb(w.t, w.owner.userId, `${PRIVATE}Db`);
    expect((await w.owner.call("pages_embed_database", { pageId: w.page, dbId: db })).text).toMatch(/not found/i);
  });
});
