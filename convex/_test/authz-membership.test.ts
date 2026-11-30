// @vitest-environment edge-runtime
// wrathnote: P13. Membership rules of the app's own functions.
//
// Vantage points: the workspace owner, an editor, a viewer, someone who left
// the workspace, and a user who was never in it. Assertions read the stored
// rows through `t.run`, not only the function results, so a handler that
// throws after writing (or succeeds while writing too much) still fails.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { COUNT_CAPS } from "../_shared/limits";
import { testCtx, seedUser } from "../testHarness.test";

type T = ReturnType<typeof testCtx>;
type User = Awaited<ReturnType<typeof seedUser>>;

let t: T;
let owner: User;
let editor: User;
let viewer: User;
let former: User;
let stranger: User;
let shared: Id<"workspaces">;
let ownerHome: Id<"workspaces">;
let editorHome: Id<"workspaces">;

const page = (id: Id<"pages">) => t.run((ctx) => ctx.db.get(id));
const database = (id: Id<"databases">) =>
  t.run(async (ctx) => (await ctx.db.get(id)) as Doc<"databases">);
const blocksOf = (id: Id<"pages">) =>
  t.run(async (ctx) =>
    (await ctx.db
      .query("pageBlocks")
      .withIndex("by_page", (q) => q.eq("pageId", id))
      .unique())?.blocks as { text?: string; type: string }[] | undefined,
  );
const allPages = () => t.run((ctx) => ctx.db.query("pages").collect());
const rowsOf = async (dbId: Id<"databases">) =>
  (await allPages()).filter((p) => p.rowOfDatabaseId === dbId);

async function use(user: User, workspaceId: Id<"workspaces">) {
  await user.asUser.mutation(api.workspaces.setActive, { workspaceId });
}

async function join(user: User, role: "editor" | "viewer") {
  const { code } = await owner.asUser.mutation(api.invites.create, { workspaceId: shared, role });
  await user.asUser.mutation(api.invites.accept, { code });
  await use(user, shared);
}

const leave = (user: User) => user.asUser.mutation(api.workspaces.leave, { workspaceId: shared });

/** A row inserted directly: `workspaceId` absent = unstamped (legacy / import). */
const insertPage = (user: User, fields: Partial<Doc<"pages">> = {}) =>
  t.run(async (ctx) => {
    const id = await ctx.db.insert("pages", {
      userId: user.userId, parentId: null, title: "Untitled", icon: "x", cover: null,
      blocks: [], favorite: false, trashed: false, createdAt: 1, updatedAt: 1, ...fields,
    });
    await ctx.db.insert("pageBlocks", {
      pageId: id, blocks: [{ id: "b", type: "paragraph", text: `body of ${fields.title}` }],
    });
    return id;
  });

const insertDb = (user: User, fields: Partial<Doc<"databases">> = {}) =>
  t.run((ctx) =>
    ctx.db.insert("databases", {
      userId: user.userId, name: "DB", icon: "x", properties: [], rowIds: [], views: [],
      activeViewId: "v", createdAt: 1, updatedAt: 1, ...fields,
    }),
  );

beforeEach(async () => {
  t = testCtx();
  owner = await seedUser(t, { email: "owner@example.com" });
  editor = await seedUser(t, { email: "editor@example.com" });
  viewer = await seedUser(t, { email: "viewer@example.com" });
  former = await seedUser(t, { email: "former@example.com" });
  stranger = await seedUser(t, { email: "stranger@example.com" });
  ownerHome = await owner.asUser.mutation(api.workspaces.ensureBootstrapped, {});
  editorHome = await editor.asUser.mutation(api.workspaces.ensureBootstrapped, {});
  await stranger.asUser.mutation(api.workspaces.ensureBootstrapped, {});
  shared = await owner.asUser.mutation(api.workspaces.create, { name: "Team" });
  await use(owner, shared);
  await join(editor, "editor");
  await join(viewer, "viewer");
  await join(former, "editor");
});

// ---------------------------------------------------------------------------
describe("databases.duplicateWithRows copies only the source's own rows", () => {
  test("a page that is not a row of the source is never copied", async () => {
    const secret = await insertPage(owner, { workspaceId: ownerHome, title: "Private" });
    const unstampedSecret = await insertPage(owner, { title: "Private, unstamped" });
    const src = await editor.asUser.mutation(api.databases.create, { name: "src" });
    const target = await editor.asUser.mutation(api.databases.create, { name: "target" });
    await editor.asUser.mutation(api.databases.update, {
      dbId: src, patch: { rowIds: [secret, unstampedSecret] },
    });

    const res = await editor.asUser.mutation(api.databases.duplicateWithRows, {
      srcDbId: src, targetDbId: target,
    });

    expect(res.copied).toBe(0);
    expect((await database(target)).rowIds).toEqual([]);
    expect((await allPages()).filter((p) => p.title.startsWith("Private"))).toHaveLength(2);
  });

  test("claiming the source database from another workspace is not enough", async () => {
    const src = await editor.asUser.mutation(api.databases.create, { name: "src" });
    const foreign = await insertPage(owner, { workspaceId: ownerHome, rowOfDatabaseId: src, title: "Foreign" });
    const target = await editor.asUser.mutation(api.databases.create, { name: "target" });
    await editor.asUser.mutation(api.databases.update, { dbId: src, patch: { rowIds: [foreign] } });

    await editor.asUser.mutation(api.databases.duplicateWithRows, { srcDbId: src, targetDbId: target });
    expect(await rowsOf(target)).toEqual([]);
  });

  test("a page of the same workspace that belongs to another database is not copied", async () => {
    const src = await editor.asUser.mutation(api.databases.create, { name: "src" });
    const other = await editor.asUser.mutation(api.databases.create, { name: "other" });
    const row = await editor.asUser.mutation(api.databases.addRow, { dbId: other });
    const target = await editor.asUser.mutation(api.databases.create, { name: "target" });
    await editor.asUser.mutation(api.databases.update, { dbId: src, patch: { rowIds: [row] } });

    await editor.asUser.mutation(api.databases.duplicateWithRows, { srcDbId: src, targetDbId: target });
    expect(await rowsOf(target)).toEqual([]);
  });

  test("unstamped source: the creator's rows are copied, someone else's are not", async () => {
    const src = await insertDb(editor);
    const mine = await insertPage(editor, { rowOfDatabaseId: src, title: "mine" });
    const theirs = await insertPage(owner, { rowOfDatabaseId: src, title: "theirs" });
    const target = await editor.asUser.mutation(api.databases.create, { name: "target" });
    await editor.asUser.mutation(api.databases.update, { dbId: src, patch: { rowIds: [theirs, mine] } });

    const res = await editor.asUser.mutation(api.databases.duplicateWithRows, { srcDbId: src, targetDbId: target });
    expect(res.copied).toBe(1);
    expect((await rowsOf(target)).map((r) => r.title)).toEqual(["mine"]);
  });

  test("allowed: rows another member added are copied with their body, in order", async () => {
    const src = await owner.asUser.mutation(api.databases.create, { name: "src" });
    const a = await owner.asUser.mutation(api.databases.addRow, { dbId: src, init: { title: "a" } });
    await editor.asUser.mutation(api.databases.addRow, { dbId: src, init: { title: "b" } });
    await owner.asUser.mutation(api.pages.appendMarkdown, { pageId: a, markdown: "hello" });
    const target = await editor.asUser.mutation(api.databases.create, { name: "target" });

    const res = await editor.asUser.mutation(api.databases.duplicateWithRows, { srcDbId: src, targetDbId: target });
    expect(res.copied).toBe(2);
    const ids = (await database(target)).rowIds;
    expect(await Promise.all(ids.map(async (id) => (await page(id))?.title))).toEqual(["a", "b"]);
    expect((await blocksOf(ids[0]))?.map((b) => b.text)).toContain("hello");
  });

  test("allowed: a viewer copies what they can read into their own workspace", async () => {
    const src = await owner.asUser.mutation(api.databases.create, { name: "src" });
    await owner.asUser.mutation(api.databases.addRow, { dbId: src, init: { title: "a" } });
    await use(viewer, await viewer.asUser.mutation(api.workspaces.create, { name: "mine" }));
    const target = await viewer.asUser.mutation(api.databases.create, { name: "target" });
    await viewer.asUser.mutation(api.databases.duplicateWithRows, { srcDbId: src, targetDbId: target });
    expect((await rowsOf(target)).map((x) => x.title)).toEqual(["a"]);
  });

  test("denied: stranger, former member, and a viewer as target writer", async () => {
    const src = await owner.asUser.mutation(api.databases.create, { name: "src" });
    await owner.asUser.mutation(api.databases.addRow, { dbId: src });
    const formerDb = await former.asUser.mutation(api.databases.create, { name: "former" });
    await leave(former);
    const strangerDb = await stranger.asUser.mutation(api.databases.create, { name: "s" });

    await expect(stranger.asUser.mutation(api.databases.duplicateWithRows, { srcDbId: src, targetDbId: strangerDb }))
      .rejects.toThrow(/Not found/);
    await expect(former.asUser.mutation(api.databases.duplicateWithRows, { srcDbId: formerDb, targetDbId: formerDb }))
      .rejects.toThrow(/Not found/);
    await expect(viewer.asUser.mutation(api.databases.duplicateWithRows, { srcDbId: src, targetDbId: formerDb }))
      .rejects.toThrow(/Not authorized/);
    expect(await rowsOf(formerDb)).toEqual([]);
    expect(await rowsOf(strangerDb)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe("databases.permanentlyDelete deletes only the database's own rows", () => {
  test("pages listed in rowIds that are not its rows survive", async () => {
    const dbId = await editor.asUser.mutation(api.databases.create, { name: "db" });
    const row = await editor.asUser.mutation(api.databases.addRow, { dbId });
    const note = await owner.asUser.mutation(api.pages.create, { parentId: null, title: "team note" });
    const other = await owner.asUser.mutation(api.databases.create, { name: "other" });
    const otherRow = await owner.asUser.mutation(api.databases.addRow, { dbId: other });
    const secret = await insertPage(owner, { workspaceId: ownerHome, rowOfDatabaseId: dbId });
    await editor.asUser.mutation(api.databases.update, {
      dbId, patch: { rowIds: [row, note, otherRow, secret] },
    });

    await owner.asUser.mutation(api.databases.permanentlyDelete, { dbId });

    expect(await database(dbId)).toBeNull();
    expect(await page(row)).toBeNull();
    expect(await page(note)).not.toBeNull();
    expect(await page(otherRow)).not.toBeNull();
    expect(await page(secret)).not.toBeNull();
  });

  test("unstamped database: another user's unstamped row survives", async () => {
    const dbId = await insertDb(editor);
    const mine = await insertPage(editor, { rowOfDatabaseId: dbId });
    const theirs = await insertPage(owner, { rowOfDatabaseId: dbId });
    await editor.asUser.mutation(api.databases.update, { dbId, patch: { rowIds: [mine, theirs] } });
    await editor.asUser.mutation(api.databases.permanentlyDelete, { dbId });
    expect(await page(mine)).toBeNull();
    expect(await page(theirs)).not.toBeNull();
  });

  test("denied: former member and viewer; nothing is deleted", async () => {
    const dbId = await former.asUser.mutation(api.databases.create, { name: "db" });
    const row = await former.asUser.mutation(api.databases.addRow, { dbId });
    await leave(former);
    await expect(former.asUser.mutation(api.databases.permanentlyDelete, { dbId })).rejects.toThrow(/Not found/);
    await expect(viewer.asUser.mutation(api.databases.permanentlyDelete, { dbId })).rejects.toThrow(/Not authorized/);
    expect(await database(dbId)).not.toBeNull();
    expect(await page(row)).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe("databases.addRow takes only row content from `init`", () => {
  test("identity, placement and sharing fields are ignored", async () => {
    const dbId = await editor.asUser.mutation(api.databases.create, { name: "db" });
    const otherDb = await owner.asUser.mutation(api.databases.create, { name: "other" });
    const parent = await insertPage(owner, { workspaceId: ownerHome });

    const rowId = await editor.asUser.mutation(api.databases.addRow, {
      dbId,
      init: {
        title: "row", userId: owner.userId, workspaceId: ownerHome, parentId: parent,
        rowOfDatabaseId: otherDb, isPublic: true, shareSlug: "taken", shareIndexable: true,
        externalKey: "key", trashed: true, locked: true, createdAt: 1, updatedAt: 1,
        searchText: "x", tags: ["x"], titleKey: "x", databaseHostFor: [otherDb], blockCount: 99,
        wiki: { ownerId: owner.userId, ownerName: "x", ownerIcon: "x", verified: true },
      },
    });

    const row = (await page(rowId))!;
    expect(row).toMatchObject({
      title: "row", userId: editor.userId, workspaceId: shared, parentId: null,
      rowOfDatabaseId: dbId, trashed: false, databaseHostFor: [], blockCount: 1,
      searchText: "row",
    });
    expect(row.tags ?? []).not.toContain("x");
    expect(row.titleKey).not.toBe("x");
    for (const k of ["isPublic", "shareSlug", "shareIndexable", "externalKey", "wiki", "locked"] as const) {
      expect(row[k], k).toBeUndefined();
    }
    expect(row.createdAt).toBeGreaterThan(1);
    expect((await database(dbId)).rowIds).toEqual([rowId]);
  });

  test("allowed: what the app sends is stored, blocks included", async () => {
    const dbId = await editor.asUser.mutation(api.databases.create, { name: "db" });
    const rowId = await editor.asUser.mutation(api.databases.addRow, {
      dbId,
      init: {
        title: "row", icon: "y", cover: "gradient", favorite: true, rowProps: { p: 1 },
        blocks: [{ id: "a", type: "paragraph", text: "imported" }],
      },
    });
    const row = (await page(rowId))!;
    expect(row).toMatchObject({ title: "row", icon: "y", cover: "gradient", favorite: true, rowProps: { p: 1 }, blocks: [] });
    expect(row.previewText).toBe("imported");
    expect((await blocksOf(rowId))?.map((b) => b.text)).toEqual(["imported"]);
  });

  test("a row belongs to the member who added it, not to the database's creator", async () => {
    const dbId = await owner.asUser.mutation(api.databases.create, { name: "db" });
    const rowId = await editor.asUser.mutation(api.databases.addRow, { dbId });
    expect((await page(rowId))!.userId).toBe(editor.userId);
  });

  test("blocks: malformed ones are dropped, ids are new, unknown databases are not referenced", async () => {
    const dbId = await editor.asUser.mutation(api.databases.create, { name: "db" });
    const rowId = await editor.asUser.mutation(api.databases.addRow, {
      dbId,
      init: {
        title: "Row",
        blocks: [
          null, "text", 7, [],
          { id: "a", type: "paragraph", text: "imported #tagged" },
          { type: "paragraph", text: "no id", children: [null, { type: "paragraph", text: "nested" }], columns: [null, [null, { id: "c" }]] },
          { id: "d", type: "database", databaseId: "from-another-instance" },
          { id: "e", type: "database", databaseId: dbId },
          { id: "f", type: "database", databaseId: 5 },
        ],
      },
    });
    const blocks = (await blocksOf(rowId)) as any[];
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "paragraph", "database", "database", "database"]);
    expect(blocks.every((b) => typeof b.id === "string" && b.id.length > 1)).toBe(true);
    expect(blocks[1].children.map((b: any) => b.text)).toEqual(["nested"]);
    expect(blocks[1].columns).toHaveLength(1);
    expect(blocks.map((b) => b.databaseId)).toEqual([undefined, undefined, undefined, dbId, undefined]);
    const row = (await page(rowId))!;
    expect(row).toMatchObject({ databaseHostFor: [dbId], tags: ["tagged"] });
    expect(row.searchText).toContain("imported");
    // The row stays editable.
    await editor.asUser.mutation(api.pages.update, { pageId: rowId, patch: { title: "renamed" } });
    await editor.asUser.mutation(api.pages.appendMarkdown, { pageId: rowId, markdown: "more" });
    expect((await page(rowId))!.title).toBe("renamed");
  });

  test.each([["not an array", "x"], ["an object", { length: 1 }], ["empty", []], ["only malformed", [null]]])(
    "blocks: %s gives one empty paragraph",
    async (_label, blocks) => {
      const dbId = await editor.asUser.mutation(api.databases.create, { name: "db" });
      const rowId = await editor.asUser.mutation(api.databases.addRow, { dbId, init: { blocks } });
      expect(await blocksOf(rowId)).toMatchObject([{ type: "paragraph", text: "" }]);
    },
  );

  test("blocks: over the page cap is refused", async () => {
    const dbId = await editor.asUser.mutation(api.databases.create, { name: "db" });
    const blocks = Array.from({ length: COUNT_CAPS.blocksPerPage + 1 }, () => ({ type: "paragraph", text: "" }));
    await expect(editor.asUser.mutation(api.databases.addRow, { dbId, init: { blocks } })).rejects.toThrow(/block cap/);
    expect(await rowsOf(dbId)).toEqual([]);
  });

  test("a row of an unstamped database stays unstamped, whatever workspace is active", async () => {
    const dbId = await insertDb(editor);
    const rowId = await editor.asUser.mutation(api.databases.addRow, { dbId });
    expect((await page(rowId))!.workspaceId).toBeUndefined();
  });

  test("denied: viewer, former member, stranger", async () => {
    const dbId = await former.asUser.mutation(api.databases.create, { name: "db" });
    await leave(former);
    await expect(viewer.asUser.mutation(api.databases.addRow, { dbId })).rejects.toThrow(/Not authorized/);
    await expect(former.asUser.mutation(api.databases.addRow, { dbId })).rejects.toThrow(/Not found/);
    await expect(stranger.asUser.mutation(api.databases.addRow, { dbId })).rejects.toThrow(/Not found/);
    expect(await rowsOf(dbId)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe("databases.update writes only database content", () => {
  test("ownership and bookkeeping fields do not change", async () => {
    const dbId = await owner.asUser.mutation(api.databases.create, { name: "db" });
    const before = await database(dbId);
    await editor.asUser.mutation(api.databases.update, {
      dbId,
      patch: {
        name: "renamed", userId: editor.userId, workspaceId: editorHome, createdAt: 1,
        trashed: true, hasPublicForm: true, updatedAt: 1,
      },
    });
    const after = await database(dbId);
    expect(after).toMatchObject({
      name: "renamed", userId: owner.userId, workspaceId: shared, createdAt: before.createdAt,
    });
    expect(after.trashed).toBeUndefined();
    expect(after.hasPublicForm).toBeUndefined();
    expect(after.updatedAt).toBeGreaterThan(1);
  });

  test("allowed: every field the app sends is stored", async () => {
    const dbId = await owner.asUser.mutation(api.databases.create, { name: "db" });
    const row = await owner.asUser.mutation(api.databases.addRow, { dbId });
    const patch = {
      name: "n", icon: "i", properties: [{ id: "p", name: "P", type: "text" }], rowIds: [row],
      views: [{ id: "v", formIsPublic: true }], activeViewId: "v", templates: [{ id: "t" }],
      defaultTemplateId: "t", subItemsParentPropId: "p", uniqueIdCounter: 7, locked: true,
    };
    await editor.asUser.mutation(api.databases.update, { dbId, patch });
    expect(await database(dbId)).toMatchObject({ ...patch, hasPublicForm: true });

    await editor.asUser.mutation(api.databases.update, {
      dbId, patch: { defaultTemplateId: null, subItemsParentPropId: null, rowIds: [] },
    });
    expect(await database(dbId)).toMatchObject({
      defaultTemplateId: null, subItemsParentPropId: null, rowIds: [], name: "n",
    });
  });

  test("denied: former member and stranger", async () => {
    const dbId = await former.asUser.mutation(api.databases.create, { name: "db" });
    await leave(former);
    for (const u of [former, stranger]) {
      await expect(u.asUser.mutation(api.databases.update, { dbId, patch: { name: "x" } })).rejects.toThrow(/Not found/);
    }
    await expect(viewer.asUser.mutation(api.databases.update, { dbId, patch: { name: "x" } })).rejects.toThrow(/Not authorized/);
    expect((await database(dbId)).name).toBe("db");
  });
});

// ---------------------------------------------------------------------------
describe("having created a page does not outlive membership", () => {
  let pageId: Id<"pages">;
  beforeEach(async () => {
    pageId = await former.asUser.mutation(api.pages.create, { parentId: null, title: "Plan" });
  });

  test("getById: readable by members, not after leaving", async () => {
    expect((await former.asUser.query(api.pages.getById, { id: pageId }))?.title).toBe("Plan");
    expect((await viewer.asUser.query(api.pages.getById, { id: pageId }))?.title).toBe("Plan");
    expect(await stranger.asUser.query(api.pages.getById, { id: pageId })).toBeNull();
    await leave(former);
    expect(await former.asUser.query(api.pages.getById, { id: pageId })).toBeNull();
  });

  test("getById: an unstamped page stays readable by its creator only", async () => {
    const legacy = await insertPage(former, { title: "legacy" });
    await leave(former);
    expect((await former.asUser.query(api.pages.getById, { id: legacy }))?.title).toBe("legacy");
    expect(await owner.asUser.query(api.pages.getById, { id: legacy })).toBeNull();
  });

  test("getById: an explicit page grant still works for a non-member", async () => {
    await leave(former);
    await owner.asUser.mutation(api.pageGrants.grant, { pageId, email: "former@example.com", role: "viewer" });
    expect((await former.asUser.query(api.pages.getById, { id: pageId }))?.title).toBe("Plan");
  });

  test("a write by a former member answers Not found, not Not authorized", async () => {
    await leave(former);
    await expect(former.asUser.mutation(api.pages.update, { pageId, patch: { title: "x" } })).rejects.toThrow(/Not found/);
    expect((await page(pageId))!.title).toBe("Plan");
  });

  test("getById: an id of another table is not a page", async () => {
    const snapshotId = await former.asUser.mutation(api.snapshots.create, snapshot());
    expect(await viewer.asUser.query(api.pages.getById, { id: snapshotId })).toBeNull();
    expect(await former.asUser.query(api.pages.getById, { id: snapshotId })).toBeNull();
    expect(await former.asUser.query(api.pages.getById, { id: "nonsense" })).toBeNull();
  });

  test("snapshots and wiki: a member who did not create the page is refused", async () => {
    await expect(editor.asUser.mutation(api.snapshots.create, snapshot())).rejects.toThrow(/Not found/);
    await expect(editor.asUser.mutation(api["features/wiki/mutations"].enable, { pageId, ownerName: "e", ownerIcon: "x" }))
      .rejects.toThrow(/Not found/);
    expect((await page(pageId))!.wiki).toBeUndefined();
  });

  const snapshot = () => ({
    pageId, authorName: "a", takenAt: 1, title: "old", icon: "x", cover: null, blocks: [],
  });

  test("snapshots: a former member can neither take nor restore one", async () => {
    const snapshotId = await former.asUser.mutation(api.snapshots.create, snapshot());
    await leave(former);
    await expect(former.asUser.mutation(api.snapshots.restore, { snapshotId })).rejects.toThrow(/Not found/);
    await expect(former.asUser.mutation(api.snapshots.create, snapshot())).rejects.toThrow(/Not found/);
    expect((await page(pageId))!.title).toBe("Plan");
    expect(await t.run((ctx) => ctx.db.query("snapshots").collect())).toHaveLength(1);
  });

  test("snapshots: a creator whose role became viewer cannot overwrite the page", async () => {
    const snapshotId = await former.asUser.mutation(api.snapshots.create, snapshot());
    await t.run(async (ctx) => {
      const m = await ctx.db.query("workspaceMembers")
        .withIndex("by_user_workspace", (q) => q.eq("userId", former.userId).eq("workspaceId", shared)).unique();
      await ctx.db.patch(m!._id, { role: "viewer" });
    });
    await expect(former.asUser.mutation(api.snapshots.restore, { snapshotId })).rejects.toThrow(/Not authorized/);
    expect((await page(pageId))!.title).toBe("Plan");
  });

  test("snapshots: allowed for the creator while a member, and on unstamped pages", async () => {
    const snapshotId = await former.asUser.mutation(api.snapshots.create, snapshot());
    await former.asUser.mutation(api.snapshots.restore, { snapshotId });
    expect((await page(pageId))!.title).toBe("old");

    pageId = await insertPage(former, { title: "legacy" });
    await leave(former);
    const legacySnap = await former.asUser.mutation(api.snapshots.create, snapshot());
    await former.asUser.mutation(api.snapshots.restore, { snapshotId: legacySnap });
    expect((await page(pageId))!.title).toBe("old");
  });

  test("wiki: a former member cannot change the page's wiki state", async () => {
    const enable = { pageId, ownerName: "f", ownerIcon: "x" };
    await leave(former);
    await expect(former.asUser.mutation(api["features/wiki/mutations"].enable, enable)).rejects.toThrow(/Not found/);
    expect((await page(pageId))!.wiki).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
describe("comments follow access to their page", () => {
  const m = api["features/comments/mutations"];
  const q = api["features/comments/queries"];
  let pageId: Id<"pages">;
  let commentId: Id<"comments">;
  const create = (user: User, id = pageId, text = "hi", blockId?: string) =>
    user.asUser.mutation(m.create, { pageId: id, text, authorName: "a", authorIcon: "x", blockId });
  const comment = (id: Id<"comments">) => t.run((ctx) => ctx.db.get(id));

  beforeEach(async () => {
    pageId = await former.asUser.mutation(api.pages.create, { parentId: null, title: "Plan" });
    commentId = await create(former);
  });

  test("allowed: the creator comments, edits, resolves and deletes while a member", async () => {
    await former.asUser.mutation(m.update, { id: commentId, text: "edited" });
    await former.asUser.mutation(m.resolve, { id: commentId, resolved: true });
    expect(await comment(commentId)).toMatchObject({ text: "edited", resolved: true });
    expect(await former.asUser.query(q.listForPage, { pageId })).toHaveLength(1);
    await former.asUser.mutation(m.remove, { id: commentId });
    expect(await comment(commentId)).toBeNull();
  });

  test("denied: a former member can no longer comment, edit, resolve, delete or list", async () => {
    await leave(former);
    await expect(create(former)).rejects.toThrow(/Not found/);
    await expect(former.asUser.mutation(m.update, { id: commentId, text: "x" })).rejects.toThrow(/Not found/);
    await expect(former.asUser.mutation(m.resolve, { id: commentId, resolved: true })).rejects.toThrow(/Not found/);
    await former.asUser.mutation(m.remove, { id: commentId });
    expect(await comment(commentId)).toMatchObject({ text: "hi", resolved: false });
    expect(await former.asUser.query(q.listForPage, { pageId })).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("comments").collect())).toHaveLength(1);
  });

  test("listing: a former member with no workspace of their own sees nothing", async () => {
    await t.run(async (ctx) => {
      for (const ws of await ctx.db.query("workspaces").withIndex("by_user", (x) => x.eq("userId", former.userId)).collect()) {
        await ctx.db.delete(ws._id);
      }
      const row = await ctx.db.query("workspaceMembers")
        .withIndex("by_user_workspace", (x) => x.eq("userId", former.userId).eq("workspaceId", shared)).unique();
      await ctx.db.delete(row!._id);
    });
    expect(await former.asUser.query(q.listForPage, { pageId })).toEqual([]);
  });

  /** A comment by someone other than the page's creator (MCP allows it). */
  const by = (user: User) =>
    t.run((ctx) => ctx.db.insert("comments", {
      userId: user.userId, pageId, workspaceId: shared, text: "theirs", authorName: "a",
      authorIcon: "x", resolved: false, createdAt: 1, updatedAt: 1,
    }));
  const setRole = (user: User, role: "editor" | "viewer") =>
    t.run(async (ctx) => {
      const row = await ctx.db.query("workspaceMembers")
        .withIndex("by_user_workspace", (x) => x.eq("userId", user.userId).eq("workspaceId", shared)).unique();
      await ctx.db.patch(row!._id, { role });
    });

  test("moderation: the page's creator resolves and deletes others' comments, but cannot rewrite them", async () => {
    const id = await by(editor);
    await expect(former.asUser.mutation(m.update, { id, text: "x" })).rejects.toThrow(/Not found/);
    await former.asUser.mutation(m.resolve, { id, resolved: true });
    expect(await comment(id)).toMatchObject({ text: "theirs", resolved: true });
    await former.asUser.mutation(m.remove, { id });
    expect(await comment(id)).toBeNull();
  });

  test("moderation: members who did not create the page cannot", async () => {
    for (const u of [editor, viewer]) {
      await expect(u.asUser.mutation(m.resolve, { id: commentId, resolved: true })).rejects.toThrow(/Not found/);
      await u.asUser.mutation(m.remove, { id: commentId });
    }
    expect(await comment(commentId)).toMatchObject({ resolved: false });
  });

  test("moderation: a creator who can only read the page cannot", async () => {
    const id = await by(editor);
    const denied = async () => {
      await expect(former.asUser.mutation(m.resolve, { id, resolved: true })).rejects.toThrow(/Not found/);
      await former.asUser.mutation(m.remove, { id });
      expect(await comment(id)).toMatchObject({ resolved: false });
    };
    await setRole(former, "viewer");
    await denied();
    await leave(former);
    await owner.asUser.mutation(api.pageGrants.grant, { pageId, email: "former@example.com", role: "viewer" });
    await denied();
  });

  test("an author who became a viewer keeps control of their own comment", async () => {
    const id = await by(editor);
    await setRole(editor, "viewer");
    await editor.asUser.mutation(m.update, { id, text: "edited" });
    expect(await comment(id)).toMatchObject({ text: "edited" });
    await editor.asUser.mutation(m.remove, { id });
    expect(await comment(id)).toBeNull();
  });

  test("listForBlock: comments elsewhere on the same block id cannot crowd out the page's", async () => {
    const mine = await stranger.asUser.mutation(api.pages.create, { parentId: null, title: "mine" });
    await t.run(async (ctx) => {
      for (let i = 0; i < 501; i++) {
        await ctx.db.insert("comments", {
          userId: stranger.userId, pageId: mine, blockId: "block-1", text: "noise", authorName: "a",
          authorIcon: "x", resolved: false, createdAt: 1, updatedAt: 1,
        });
      }
    });
    await create(former, pageId, "on the plan", "block-1");
    const own = await former.asUser.query(q.listForBlock, { pageId, blockId: "block-1" });
    expect(own.map((c) => c.text)).toEqual(["on the plan"]);
  });

  test("denied: strangers", async () => {
    await expect(create(stranger)).rejects.toThrow(/Not found/);
    await expect(stranger.asUser.mutation(m.update, { id: commentId, text: "x" })).rejects.toThrow(/Not found/);
    await stranger.asUser.mutation(m.remove, { id: commentId });
    expect(await comment(commentId)).toMatchObject({ text: "hi" });
    expect(await stranger.asUser.query(q.listForPage, { pageId })).toEqual([]);
  });

  test("an author can still delete their comment on a page that no longer exists", async () => {
    await t.run((ctx) => ctx.db.delete(pageId));
    await former.asUser.mutation(m.remove, { id: commentId });
    expect(await comment(commentId)).toBeNull();
  });

  test("ids of other tables are not comments", async () => {
    const dbId = await former.asUser.mutation(api.databases.create, { name: "db" });
    const bodyId = await t.run(async (ctx) =>
      (await ctx.db.query("pageBlocks").withIndex("by_page", (x) => x.eq("pageId", pageId)).unique())!._id);
    for (const id of [pageId, dbId, bodyId] as string[]) {
      await former.asUser.mutation(m.remove, { id });
      await expect(former.asUser.mutation(m.resolve, { id, resolved: true })).rejects.toThrow(/Not found/);
      await expect(former.asUser.mutation(m.update, { id, text: "x" })).rejects.toThrow(/Not found/);
    }
    expect(await page(pageId)).not.toBeNull();
    expect(await database(dbId)).not.toBeNull();
    expect(await blocksOf(pageId)).toBeDefined();
  });

  test("listForBlock returns only comments of the page that was checked", async () => {
    await create(former, pageId, "on the plan", "block-1");
    const mine = await stranger.asUser.mutation(api.pages.create, { parentId: null, title: "mine" });
    await create(stranger, mine, "mine", "block-1");

    const seen = await stranger.asUser.query(q.listForBlock, { pageId: mine, blockId: "block-1" });
    expect(seen.map((c) => c.text)).toEqual(["mine"]);
    const own = await former.asUser.query(q.listForBlock, { pageId, blockId: "block-1" });
    expect(own.map((c) => c.text)).toEqual(["on the plan"]);
  });
});

// ---------------------------------------------------------------------------
describe("pages.create needs write access to where the page goes", () => {
  const titled = async (title: string) => (await allPages()).filter((p) => p.title === title);
  const under = (user: User, args: { parentId?: Id<"pages">; rowOfDatabaseId?: Id<"databases"> }) =>
    user.asUser.mutation(api.pages.create, { parentId: null, title: "new", ...args });

  test("allowed: under a page and into a database of the active workspace", async () => {
    const parentId = await owner.asUser.mutation(api.pages.create, { parentId: null, title: "p" });
    const dbId = await owner.asUser.mutation(api.databases.create, { name: "db" });
    const child = await under(editor, { parentId });
    const row = await under(editor, { rowOfDatabaseId: dbId });
    expect(await page(child)).toMatchObject({ parentId, workspaceId: shared, userId: editor.userId });
    expect(await page(row)).toMatchObject({ rowOfDatabaseId: dbId, workspaceId: shared, rowProps: {} });
  });

  test("denied: a page or database of a workspace the caller is not in", async () => {
    const parentId = await insertPage(owner, { workspaceId: ownerHome });
    const dbId = await insertDb(owner, { workspaceId: ownerHome });
    await expect(under(editor, { parentId })).rejects.toThrow(/Not found/);
    await expect(under(editor, { rowOfDatabaseId: dbId })).rejects.toThrow(/Not found/);
    expect(await titled("new")).toEqual([]);
  });

  test("denied: another user's unstamped page or database", async () => {
    const parentId = await insertPage(owner);
    const dbId = await insertDb(owner);
    await expect(under(editor, { parentId })).rejects.toThrow(/Not found/);
    await expect(under(editor, { rowOfDatabaseId: dbId })).rejects.toThrow(/Not found/);
    expect(await titled("new")).toEqual([]);
  });

  test("denied: former member and stranger", async () => {
    const parentId = await former.asUser.mutation(api.pages.create, { parentId: null, title: "p" });
    const dbId = await former.asUser.mutation(api.databases.create, { name: "db" });
    await leave(former);
    for (const u of [former, stranger]) {
      await expect(under(u, { parentId })).rejects.toThrow(/Not found/);
      await expect(under(u, { rowOfDatabaseId: dbId })).rejects.toThrow(/Not found/);
    }
    expect(await titled("new")).toEqual([]);
  });

  test("denied: a viewer, from any active workspace", async () => {
    const parentId = await owner.asUser.mutation(api.pages.create, { parentId: null, title: "p" });
    const dbId = await owner.asUser.mutation(api.databases.create, { name: "db" });
    await expect(under(viewer, { parentId })).rejects.toThrow(/Not authorized/);
    await expect(under(viewer, {})).rejects.toThrow(/Not authorized/);
    const home = await viewer.asUser.mutation(api.workspaces.create, { name: "mine" });
    await use(viewer, home);
    await expect(under(viewer, { parentId })).rejects.toThrow(/Not authorized/);
    await expect(under(viewer, { rowOfDatabaseId: dbId })).rejects.toThrow(/Not authorized/);
    expect(await titled("new")).toEqual([]);
  });

  test("a new page goes where its parent or database is, whatever workspace is active", async () => {
    const parentId = await insertPage(editor, { workspaceId: editorHome });
    const dbId = await insertDb(editor, { workspaceId: editorHome });
    expect(await page(await under(editor, { parentId }))).toMatchObject({ parentId, workspaceId: editorHome });
    expect(await page(await under(editor, { rowOfDatabaseId: dbId }))).toMatchObject({ workspaceId: editorHome });
  });

  test("denied: an editor grant on a page does not let an outsider add subpages", async () => {
    const parentId = await owner.asUser.mutation(api.pages.create, { parentId: null, title: "p" });
    await owner.asUser.mutation(api.pageGrants.grant, { pageId: parentId, email: "stranger@example.com", role: "editor" });
    await expect(under(stranger, { parentId })).rejects.toThrow(/Not found/);
    expect(await titled("new")).toEqual([]);
  });

  test("under the caller's own unstamped page the new page stays unstamped", async () => {
    const parentId = await insertPage(editor);
    expect((await page(await under(editor, { parentId })))!.workspaceId).toBeUndefined();
  });

  test("denied: parent and database in different workspaces", async () => {
    const parentId = await insertPage(editor);
    const dbId = await editor.asUser.mutation(api.databases.create, { name: "db" });
    await expect(under(editor, { parentId, rowOfDatabaseId: dbId })).rejects.toThrow(/Not found/);
    const teamPage = await editor.asUser.mutation(api.pages.create, { parentId: null, title: "p" });
    const homeDb = await insertDb(editor, { workspaceId: editorHome });
    await expect(under(editor, { parentId: teamPage, rowOfDatabaseId: homeDb })).rejects.toThrow(/Not found/);
    await expect(under(editor, { parentId: teamPage, rowOfDatabaseId: await insertDb(editor) })).rejects.toThrow(/Not found/);
    expect(await titled("new")).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe("cascades from an unstamped page stay among unstamped pages", () => {
  let root: Id<"pages">;
  let child: Id<"pages">;
  let grandchild: Id<"pages">;
  let team: Id<"pages">;
  let teamChild: Id<"pages">;

  beforeEach(async () => {
    root = await insertPage(editor, { title: "root" });
    child = await insertPage(editor, { title: "child", parentId: root });
    grandchild = await insertPage(editor, { title: "grandchild", parentId: child });
    team = await insertPage(editor, { title: "team", parentId: root, workspaceId: shared });
    teamChild = await insertPage(editor, { title: "team child", parentId: team, workspaceId: shared });
  });

  test("permanentlyDelete removes the unstamped subtree and nothing in a workspace", async () => {
    await editor.asUser.mutation(api.pages.permanentlyDelete, { pageId: root });
    for (const id of [root, child, grandchild]) expect(await page(id)).toBeNull();
    for (const id of [team, teamChild]) {
      expect(await page(id)).not.toBeNull();
      expect(await blocksOf(id)).toBeDefined();
    }
  });

  test("trash and restore leave workspace pages alone", async () => {
    await editor.asUser.mutation(api.pages.trash, { pageId: root });
    expect((await page(grandchild))!.trashed).toBe(true);
    expect((await page(team))!.trashed).toBe(false);
    await t.run((ctx) => ctx.db.patch(team, { trashed: true }));
    await editor.asUser.mutation(api.pages.restore, { pageId: root });
    expect((await page(grandchild))!.trashed).toBe(false);
    expect((await page(team))!.trashed).toBe(true);
  });

  test("a copy of an unstamped page stays unstamped, so a later trash reaches it", async () => {
    const copy = await editor.asUser.mutation(api.pages.duplicate, { pageId: child });
    expect((await page(copy))!.workspaceId).toBeUndefined();
    await editor.asUser.mutation(api.pages.trash, { pageId: root });
    expect((await page(copy))!.trashed).toBe(true);
  });

  test("a copy of a workspace page stays in that workspace", async () => {
    const copy = await editor.asUser.mutation(api.pages.duplicate, { pageId: team });
    expect((await page(copy))!.workspaceId).toBe(shared);
  });

  test("a page cannot be moved under its own descendant, across a workspace page or not", async () => {
    const deep = await insertPage(editor, { title: "deep", parentId: team });
    for (const parentId of [child, grandchild, deep]) {
      await expect(editor.asUser.mutation(api.pages.update, { pageId: root, patch: { parentId } })).rejects.toThrow(/own descendant/);
    }
    expect((await page(root))!.parentId).toBeNull();
    await editor.asUser.mutation(api.pages.update, { pageId: grandchild, patch: { parentId: root } });
    expect((await page(grandchild))!.parentId).toBe(root);
  });

  test("a stamped root still cascades over the whole workspace subtree", async () => {
    await owner.asUser.mutation(api.pages.permanentlyDelete, { pageId: team });
    expect(await page(team)).toBeNull();
    expect(await page(teamChild)).toBeNull();
    expect(await page(root)).not.toBeNull();
  });

  test("denied: another user cannot delete an unstamped page", async () => {
    await expect(owner.asUser.mutation(api.pages.permanentlyDelete, { pageId: root })).rejects.toThrow(/Not found/);
    expect(await page(root)).not.toBeNull();
  });
});

// ---------------------------------------------------------------------------
describe("inbox ids are notifications", () => {
  const inbox = api["features/inbox/mutations"];
  const notes = () => t.run((ctx) => ctx.db.query("notifications").collect());
  const notify = (user: User) => user.asUser.mutation(inbox.create, { kind: "system", title: "n" });

  test("ids of other tables delete and change nothing, for a member or a former one", async () => {
    const pageId = await former.asUser.mutation(api.pages.create, { parentId: null, title: "Plan" });
    const dbId = await former.asUser.mutation(api.databases.create, { name: "db" });
    const commentId = await former.asUser.mutation(api["features/comments/mutations"].create, {
      pageId, text: "hi", authorName: "a", authorIcon: "x",
    });
    const limitId = await t.run(async (ctx) =>
      (await ctx.db.query("rateLimits").filter((q) => q.eq(q.field("userId"), former.userId)).first())!._id);
    const usageId = await t.run((ctx) =>
      ctx.db.insert("aiTokenUsage", { userId: former.userId, dayKey: 1, tokens: 9, updatedAt: 1 }));
    const ids = [pageId, dbId, commentId, limitId, usageId] as string[];
    const stored = () => t.run((ctx) => Promise.all(ids.map((id) => ctx.db.get(id as Id<"pages">))));
    const before = await stored();

    const attempt = async () => {
      for (const id of ids) {
        await former.asUser.mutation(inbox.remove, { id });
        await former.asUser.mutation(inbox.markRead, { id });
      }
      await former.asUser.mutation(inbox.remove, { id: "nonsense" });
      expect(await stored()).toEqual(before);
    };
    await attempt();
    await leave(former);
    await attempt();
  });

  test("allowed: one's own notification is read and deleted", async () => {
    const id = await notify(editor);
    await editor.asUser.mutation(inbox.markRead, { id });
    expect(await notes()).toMatchObject([{ _id: id, read: true }]);
    await editor.asUser.mutation(inbox.remove, { id });
    expect(await notes()).toEqual([]);
  });

  test("denied: someone else's notification", async () => {
    const id = await notify(editor);
    await owner.asUser.mutation(inbox.markRead, { id });
    await owner.asUser.mutation(inbox.remove, { id });
    expect(await notes()).toMatchObject([{ _id: id, read: false }]);
  });
});

// ---------------------------------------------------------------------------
describe("page grants do not carry a member past their membership", () => {
  let pageId: Id<"pages">;
  const grants = () => t.run((ctx) => ctx.db.query("pageGrants").collect());
  const grant = (by: User, email: string, role: "viewer" | "editor" = "editor", id = pageId) =>
    by.asUser.mutation(api.pageGrants.grant, { pageId: id, email, role });

  beforeEach(async () => {
    pageId = await owner.asUser.mutation(api.pages.create, { parentId: null, title: "Plan" });
  });

  test("nobody grants themself, however the email is written", async () => {
    for (const email of ["former@example.com", "  Former@Example.COM "]) {
      await expect(grant(former, email)).rejects.toThrow(/yourself/);
    }
    await expect(grant(owner, "owner@example.com")).rejects.toThrow(/yourself/);
    expect(await grants()).toEqual([]);
  });

  test("a member cannot raise the role of a grant they hold", async () => {
    await grant(owner, "former@example.com", "viewer");
    await expect(grant(former, "former@example.com", "editor")).rejects.toThrow(/yourself/);
    expect(await grants()).toMatchObject([{ userId: former.userId, role: "viewer" }]);
  });

  test("leaving drops the leaver's grants in that workspace, whoever made them", async () => {
    await grant(editor, "former@example.com");
    const second = await owner.asUser.mutation(api.pages.create, { parentId: null, title: "Second" });
    await grant(owner, "former@example.com", "viewer", second);
    await leave(former);
    expect(await grants()).toEqual([]);
    expect(await former.asUser.query(api.pages.getById, { id: pageId })).toBeNull();
    expect(await former.asUser.query(api.pages.sharedWithMe, {})).toEqual([]);
    await expect(former.asUser.mutation(api.pages.update, { pageId, patch: { title: "x" } })).rejects.toThrow(/Not found/);
    expect((await page(pageId))!.title).toBe("Plan");
  });

  test("leaving keeps grants elsewhere, and other people's", async () => {
    const home = await owner.asUser.mutation(api.workspaces.create, { name: "Other" });
    const elsewhere = await insertPage(owner, { workspaceId: home });
    const unstamped = await insertPage(owner);
    await grant(owner, "former@example.com", "viewer", elsewhere);
    await grant(owner, "former@example.com", "viewer", unstamped);
    await grant(owner, "stranger@example.com", "viewer");
    await leave(former);
    expect((await grants()).map((g) => [g.pageId, g.userId])).toEqual([
      [elsewhere, former.userId], [unstamped, former.userId], [pageId, stranger.userId],
    ]);
  });

  test("leaving drops every grant, however many, and only there", async () => {
    vi.useFakeTimers();
    try {
      const keep = await insertPage(owner);
      const total = COUNT_CAPS.pageGrantsScan * 2 + 20;
      await t.run(async (ctx) => {
        for (let i = 0; i < total; i++) {
          await ctx.db.insert("pageGrants", {
            pageId: i % 2 ? pageId : keep, userId: former.userId, role: "editor", grantedBy: owner.userId, grantedAt: 1,
          });
        }
      });
      await leave(former);
      // One call handles one batch; the rest follow on their own.
      expect((await grants()).filter((g) => g.pageId === pageId).length).toBeGreaterThan(0);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      expect((await grants()).every((g) => g.pageId === keep)).toBe(true);
      expect(await grants()).toHaveLength(total / 2);
    } finally {
      vi.useRealTimers();
    }
  });

  const oldSelfGrant = (id = pageId) =>
    t.run((ctx) => ctx.db.insert("pageGrants", {
      pageId: id, userId: former.userId, role: "editor", grantedBy: former.userId, grantedAt: 1,
    }));

  test("a self-grant made before the rule gives nothing, until someone else re-grants it", async () => {
    await leave(former);
    await oldSelfGrant();
    expect(await former.asUser.query(api.pages.getById, { id: pageId })).toBeNull();
    expect(await former.asUser.query(api.pages.sharedWithMe, {})).toEqual([]);
    await expect(former.asUser.mutation(api.pages.update, { pageId, patch: { title: "x" } })).rejects.toThrow(/Not found/);

    await grant(owner, "former@example.com", "viewer");
    expect(await grants()).toMatchObject([{ role: "viewer", grantedBy: owner.userId }]);
    expect((await former.asUser.query(api.pages.getById, { id: pageId }))?.title).toBe("Plan");
    expect(await former.asUser.query(api.pages.sharedWithMe, {})).toHaveLength(1);
  });

  test("nobody grants a second account with their own email", async () => {
    const twin = await seedUser(t, { email: "former@example.com" });
    const { code } = await owner.asUser.mutation(api.invites.create, { workspaceId: shared, role: "editor" });
    await twin.asUser.mutation(api.invites.accept, { code });
    await expect(grant(twin, "former@example.com")).rejects.toThrow(/yourself/);
    expect(await grants()).toEqual([]);
  });

  test("deleting a workspace ends every grant on its pages", async () => {
    await grant(owner, "editor@example.com");
    await grant(owner, "stranger@example.com", "viewer");
    expect(await stranger.asUser.query(api.pages.sharedWithMe, {})).toHaveLength(1);
    await owner.asUser.mutation(api.workspaces.remove, { workspaceId: shared });
    for (const u of [editor, stranger]) {
      expect(await u.asUser.query(api.pages.getById, { id: pageId })).toBeNull();
      expect(await u.asUser.query(api.pages.sharedWithMe, {})).toEqual([]);
      await expect(u.asUser.mutation(api.pages.update, { pageId, patch: { title: "x" } })).rejects.toThrow(/Not found/);
    }
    expect((await page(pageId))!.title).toBe("Plan");
  });

  test("a grant on an unstamped page works", async () => {
    const legacy = await insertPage(owner, { title: "legacy" });
    await grant(owner, "stranger@example.com", "viewer", legacy);
    expect((await stranger.asUser.query(api.pages.getById, { id: legacy }))?.title).toBe("legacy");
    expect(await stranger.asUser.query(api.pages.sharedWithMe, {})).toHaveLength(1);
  });

  test("allowed: a grant the owner makes after someone left works", async () => {
    await leave(former);
    await grant(owner, "former@example.com", "editor");
    await former.asUser.mutation(api.pages.update, { pageId, patch: { title: "by grant" } });
    expect((await page(pageId))!.title).toBe("by grant");
  });
});

// ---------------------------------------------------------------------------
describe("nobody is invited into a personal workspace", () => {
  const invites = (workspaceId: Id<"workspaces">) =>
    t.run((ctx) => ctx.db.query("workspaceInvites").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect());
  const members = (workspaceId: Id<"workspaces">) =>
    t.run((ctx) => ctx.db.query("workspaceMembers").withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId)).collect());
  /** An invite minted before the rule existed. */
  const oldInvite = (workspaceId: Id<"workspaces">) =>
    t.run(async (ctx) => {
      await ctx.db.insert("workspaceInvites", {
        workspaceId, code: "old", role: "editor", invitedBy: owner.userId, createdAt: Date.now(),
      });
      return "old";
    });

  test("create is refused for the owner, and for a legacy row without the flag", async () => {
    const create = () => owner.asUser.mutation(api.invites.create, { workspaceId: ownerHome, role: "viewer" });
    await expect(create()).rejects.toThrow(/personal workspace/);
    await t.run((ctx) => ctx.db.patch(ownerHome, { isPersonal: undefined }));
    await expect(create()).rejects.toThrow(/personal workspace/);
    expect(await invites(ownerHome)).toEqual([]);
  });

  test("create by a non-member does not reveal what kind of workspace it is", async () => {
    await expect(stranger.asUser.mutation(api.invites.create, { workspaceId: ownerHome, role: "viewer" }))
      .rejects.toThrow(/Not found/);
  });

  test("an invite minted earlier is dead: lookup and accept treat it as missing", async () => {
    const code = await oldInvite(ownerHome);
    expect(await t.query(api.invites.lookup, { code })).toEqual({ status: "missing" });
    await expect(stranger.asUser.mutation(api.invites.accept, { code })).rejects.toThrow(/Invite not found/);
    expect((await members(ownerHome)).map((x) => x.userId)).toEqual([owner.userId]);
    expect((await invites(ownerHome))[0].acceptedAt).toBeUndefined();
  });

  test("a personal workspace cannot be deleted, with or without the flag", async () => {
    const remove = () => owner.asUser.mutation(api.workspaces.remove, { workspaceId: ownerHome });
    await expect(remove()).rejects.toThrow(/Personal workspace/);
    await t.run((ctx) => ctx.db.patch(ownerHome, { isPersonal: undefined }));
    await expect(remove()).rejects.toThrow(/Personal workspace/);
    expect((await members(ownerHome)).map((x) => x.userId)).toEqual([owner.userId]);
  });

  test("an invite to a deleted workspace cannot be accepted", async () => {
    const gone = await owner.asUser.mutation(api.workspaces.create, { name: "Gone" });
    const { code } = await owner.asUser.mutation(api.invites.create, { workspaceId: gone, role: "editor" });
    await owner.asUser.mutation(api.workspaces.remove, { workspaceId: gone });
    await expect(stranger.asUser.mutation(api.invites.accept, { code })).rejects.toThrow(/Invite not found/);
    expect(await members(gone)).toEqual([]);
  });

  test("allowed: a shared workspace still takes invites, and old ones can be revoked", async () => {
    const { code } = await owner.asUser.mutation(api.invites.create, { workspaceId: shared, role: "viewer" });
    expect(await t.query(api.invites.lookup, { code })).toMatchObject({ status: "ok", role: "viewer" });
    await stranger.asUser.mutation(api.invites.accept, { code });
    expect((await members(shared)).map((x) => x.userId)).toContain(stranger.userId);

    await oldInvite(ownerHome);
    await owner.asUser.mutation(api.invites.revoke, { inviteId: (await invites(ownerHome))[0]._id });
    expect(await invites(ownerHome)).toEqual([]);
  });
});
