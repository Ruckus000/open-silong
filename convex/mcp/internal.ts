/** MCP-internal queries + mutations — invoked by `convex/mcp/http.ts`
 *  after the HTTP layer has already authenticated the request via
 *  Bearer token. Each fn takes `userId` as an explicit arg and gates
 *  access through `./access` (no `getAuthUserId` — the Convex auth context
 *  is empty for MCP requests).
 *
 *  wrathnote: P12, access follows workspace membership, not row creator.
 *  Every id goes through `readable` / `requireRead` / `requireWrite`, every
 *  list through `readScope`, every new doc's workspace through `stampFor`.
 *
 *  Why a parallel surface instead of reusing `pages.ts` / `databases.ts`?
 *    1. Auth model differs — those use `requireAuth` which throws when
 *       there's no Convex session; MCP auth is token-based.
 *    2. MCP is a stable PUBLIC contract — should not break when the
 *       internal Convex API shape changes.
 *    3. We can reshape responses to Notion-canonical here without
 *       touching the live UI fns.
 */

import { internalQuery, internalMutation, type QueryCtx, type MutationCtx } from "../_generated/server";
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { buildSearchText } from "../features/search/lib";
import {
  readPageBlocks, writePageBlocks, insertPageBlocks, newPageBlockFields,
} from "../_shared/pageContent";
import { regenAllBlockIds, type BlockLike } from "../_shared/blocks";
import { CHAR_CAPS, COUNT_CAPS } from "../_shared/limits";
import { uid } from "../_shared/uid";
import { encodeValue, isSelectType, needsRepair, type PropLike } from "./selectValues";
// Static import — dynamic `await import("../_shared/markdown")` throws
// "dynamic module import unsupported" inside Convex internal mutations.
import { markdownToBlocks } from "../_shared/markdown";
// Memory-graph edge index + pure graph algorithms. The write mutations
// below reindex a page's outgoing links after mutating its blocks; the
// read queries build the Graph shape + BFS ego graphs the MCP graph_*
// tools return.
import { reindexPageLinks, slug } from "../_shared/links";
import { collectDescendantIds } from "../pages";
import {
  databasesInActiveWorkspace, listMyWorkspaces, pagesInActiveWorkspace, readActiveWorkspace,
} from "../_shared/workspace";
// wrathnote: workspace-membership gate (P12)
import {
  homeOf, inScope, isRowOf, readable, readScope, requireRead, requireWrite, roleOn, sameAudience, stampFor,
  workspaceLabel,
} from "./access";
import { deletePageBlocks } from "../_shared/pageContent";
import { deletePageGrantsForPage } from "../_shared/pageGrants";
import {
  buildGraphFromEdges,
  buildAdjacency,
  bfs,
  type Graph,
  type GraphPageMeta,
} from "../_shared/graph";

// ─── Read ──────────────────────────────────────────────────────────

/** List pages for a given user with cursor pagination. Cursor is the
 *  index into the by_user collection (simple — Convex doesn't have a
 *  generic opaque cursor for `.collect()` results, but this scales to
 *  ~10k pages comfortably). */
export const listPages = internalQuery({
  args: {
    userId: v.id("users"),
    cursor: v.optional(v.number()),
    pageSize: v.optional(v.number()),
    parentId: v.optional(v.union(v.string(), v.null())),
    includeTrashed: v.optional(v.boolean()),
    workspaceId: v.optional(v.string()), // wrathnote: P12
  },
  handler: async (ctx, args) => {
    // wrathnote: one workspace, any member's pages (P12)
    const ws = await readScope(ctx, args.userId, args.workspaceId);
    const all = ws ? await pagesInActiveWorkspace(ctx, args.userId, ws) : [];
    const filtered = all.filter((p) => {
      if (!args.includeTrashed && p.trashed) return false;
      if (args.parentId !== undefined && p.parentId !== args.parentId) return false;
      return true;
    });
    const cursor = args.cursor ?? 0;
    const size = Math.min(args.pageSize ?? 50, 100);
    const slice = filtered.slice(cursor, cursor + size);
    const nextCursor = cursor + size < filtered.length ? cursor + size : null;
    return { items: slice, nextCursor, total: filtered.length, workspace: workspaceLabel(ws) };
  },
});

export const listDatabases = internalQuery({
  args: { userId: v.id("users"), workspaceId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    // wrathnote: one workspace, any member's databases (P12)
    const ws = await readScope(ctx, args.userId, args.workspaceId);
    const items = ws ? await databasesInActiveWorkspace(ctx, args.userId, ws) : [];
    return { items, workspace: workspaceLabel(ws) };
  },
});

export const fetchPage = internalQuery({
  args: { userId: v.id("users"), pageId: v.string() },
  handler: async (ctx, args) => {
    const doc = await readable(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    if (!doc) return null;
    // Splice blocks back in from `pageBlocks` (falls back to legacy
    // doc.blocks). MCP callers that render a page's content — jsonrpc
    // `pages_get`, http `nosion-fetch` — read `.blocks` off this shape,
    // so the block-split read lives here (mirrors `pages.getById`).
    return { ...doc, blocks: (await readPageBlocks(ctx, doc)) as typeof doc.blocks };
  },
});

export const fetchDatabase = internalQuery({
  args: { userId: v.id("users"), dbId: v.string() },
  handler: async (ctx, args) => {
    return await readable(ctx, args.userId, "databases", args.dbId); // wrathnote: P12
  },
});

/** wrathnote: a row with the database whose schema it uses, or null when either
 *  is out of reach or the two do not really belong together (P12). */
export const fetchRow = internalQuery({
  args: { userId: v.id("users"), pageId: v.string() },
  handler: async (ctx, args) => {
    const row = await readable(ctx, args.userId, "pages", args.pageId);
    if (!row?.rowOfDatabaseId) return null;
    const db = await readable(ctx, args.userId, "databases", row.rowOfDatabaseId);
    return db && isRowOf(row, db) ? { row, db } : null;
  },
});

export const listRows = internalQuery({
  args: {
    userId: v.id("users"),
    dbId: v.string(),
    cursor: v.optional(v.number()),
    pageSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const db = await readable(ctx, args.userId, "databases", args.dbId); // wrathnote: P12
    if (!db) return { items: [], nextCursor: null, total: 0 };
    const cursor = args.cursor ?? 0;
    const size = Math.min(args.pageSize ?? 50, 100);
    const sliceIds = db.rowIds.slice(cursor, cursor + size);
    // wrathnote: rows any member created; each row is gated on its own, because
    // `rowIds` is client-writable and may name a page from elsewhere (P12)
    const rows = await Promise.all(sliceIds.map((id) => readable(ctx, args.userId, "pages", id)));
    const items = rows.filter((r): r is NonNullable<typeof r> => !!r && isRowOf(r, db) && !r.trashed);
    const nextCursor = cursor + size < db.rowIds.length ? cursor + size : null;
    return { items, nextCursor, total: db.rowIds.length };
  },
});

// wrathnote: full-text search of one workspace, as `features/search/queries`
// does: every member's pages, plus the caller's own unstamped ones when it is
// their personal workspace (P12)
async function searchWorkspace(
  ctx: QueryCtx, userId: Id<"users">, ws: Doc<"workspaces">, query: string, limit: number,
): Promise<Doc<"pages">[]> {
  const text = query.slice(0, CHAR_CAPS.searchQuery);
  const hits = await ctx.db
    .query("pages")
    .withSearchIndex("search_content", (s) => s.search("searchText", text).eq("workspaceId", ws._id).eq("trashed", false))
    .take(limit);
  if (ws.isPersonal && (ws.ownerId ?? ws.userId) === userId) {
    const own = await ctx.db
      .query("pages")
      .withSearchIndex("search_content", (s) => s.search("searchText", text).eq("userId", userId).eq("trashed", false))
      .take(limit * 2);
    for (const p of own) if (!p.workspaceId) hits.push(p);
  }
  return hits.slice(0, limit);
}

/** Full-text search across one workspace's pages. Uses the
 *  `search_content` searchIndex on `pages.searchText`. */
export const searchPages = internalQuery({
  args: {
    userId: v.id("users"), query: v.string(), limit: v.optional(v.number()),
    workspaceId: v.optional(v.string()), // wrathnote: P12
  },
  handler: async (ctx, args) => {
    const ws = await readScope(ctx, args.userId, args.workspaceId); // wrathnote: P12
    const limit = Math.min(args.limit ?? 20, COUNT_CAPS.searchResultMax);
    const items = ws ? await searchWorkspace(ctx, args.userId, ws, args.query, limit) : [];
    return { items, workspace: workspaceLabel(ws) };
  },
});

// ─── Write ─────────────────────────────────────────────────────────

export const createPage = internalMutation({
  args: {
    userId: v.id("users"),
    parentId: v.union(v.string(), v.null()),
    title: v.optional(v.string()),
    icon: v.optional(v.string()),
    blocks: v.optional(v.array(v.any())),
    rowOfDatabaseId: v.optional(v.string()),
    rowProps: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    // Stamp a workspace so the page is visible in sidebar + library (both
    // filter by `by_workspace` index). Without this MCP-created pages exist
    // on disk but vanish from the UI.
    // wrathnote: the parent's (or row's database's) workspace, and the caller
    // must be able to write there; the active one only at top level (P12)
    const workspaceId = args.rowOfDatabaseId
      ? await stampFor(ctx, args.userId, "databases", args.rowOfDatabaseId)
      : await stampFor(ctx, args.userId, "pages", args.parentId);
    if (args.rowOfDatabaseId && args.parentId
      && (await stampFor(ctx, args.userId, "pages", args.parentId)) !== workspaceId) {
      throw new Error("Not found");
    }
    const seedBlocks: BlockLike[] = args.blocks?.length
      ? regenAllBlockIds(args.blocks as BlockLike[])
      : [{ id: uid(), type: "paragraph", text: "" }];
    const pageId = await ctx.db.insert("pages", {
      userId: args.userId,
      workspaceId,
      parentId: args.parentId as Id<"pages"> | null,
      title: args.title ?? "",
      icon: args.icon ?? "📄",
      cover: null,
      ...newPageBlockFields(seedBlocks),
      favorite: false,
      trashed: false,
      isPublic: false,
      rowOfDatabaseId: args.rowOfDatabaseId as Id<"databases"> | undefined,
      rowProps: args.rowOfDatabaseId ? (args.rowProps ?? {}) : undefined,
      searchText: buildSearchText(args.title, seedBlocks),
      createdAt: now,
      updatedAt: now,
    });
    await insertPageBlocks(ctx, pageId, seedBlocks);
    return pageId;
  },
});

export const updatePage = internalMutation({
  args: {
    userId: v.id("users"),
    pageId: v.string(),
    patch: v.any(),
  },
  handler: async (ctx, args) => {
    const doc = await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    // wrathnote: no `parentId`; reparenting goes through movePage, which checks
    // the destination (P12)
    const allowed = ["title", "icon", "cover", "blocks", "favorite", "font", "smallText", "fullWidth", "locked", "rowProps"];
    const patch: Record<string, unknown> = {};
    for (const k of allowed) {
      if (k in (args.patch ?? {})) patch[k] = args.patch[k];
    }
    if (typeof patch.title === "string" && (patch.title as string).length > CHAR_CAPS.pageTitle) {
      throw new Error("Title too long");
    }
    if (Array.isArray(patch.blocks) && (patch.blocks as unknown[]).length > COUNT_CAPS.blocksPerPage) {
      throw new Error(`Page exceeds block cap (${COUNT_CAPS.blocksPerPage})`);
    }
    const hasBlocks = "blocks" in patch;
    const nextTitle = (patch.title as string) ?? doc.title;
    const touchesContent = "title" in patch || hasBlocks;
    // Current blocks: the incoming patch when it edits them, else the stored
    // pageBlocks (needed to rebuild searchText on a title-only edit).
    const nextBlocks = hasBlocks
      ? (patch.blocks as unknown[])
      : await readPageBlocks(ctx, doc);
    if (hasBlocks) {
      // Replacing a page's blocks is the most destructive non-delete call in
      // this surface: the previous body is simply gone. Checkpoint first, so
      // `snapshots_restore` is a real undo and not a suggestion. Skipped when
      // there is nothing to lose, so creating a page doesn't burn a slot.
      // "Nothing to lose" is not `length === 0` — a freshly created page
      // already carries one empty paragraph, and snapshotting that on the
      // very first write would spend a retention slot on a blank page.
      const prior = await readPageBlocks(ctx, doc);
      const priorHasContent =
        prior.length > 1 || buildSearchText("", prior).trim().length > 0;
      if (priorHasContent) await captureSnapshot(ctx, doc, "before MCP overwrite", args.userId); // wrathnote: P12

      // Block edit → split writer (writes pageBlocks + denorm, empties doc).
      const rest: Record<string, unknown> = { ...patch };
      delete rest.blocks;
      await writePageBlocks(ctx, args.pageId as Id<"pages">, nextBlocks, {
        ...rest,
        searchText: buildSearchText(nextTitle, nextBlocks),
      });
    } else {
      await ctx.db.patch(args.pageId as Id<"pages">, {
        ...patch,
        ...(touchesContent ? { searchText: buildSearchText(nextTitle, nextBlocks) } : {}),
        updatedAt: Date.now(),
      });
    }
    return { ok: true };
  },
});

/** wrathnote: `start` and every page above it, whatever their workspace. Stops at
 *  a loop, so an already corrupt chain cannot hang the caller (P12). */
async function ancestorIds(ctx: MutationCtx, start: Id<"pages">): Promise<Set<string>> {
  const seen = new Set<string>();
  for (let id: Id<"pages"> | null = start; id && !seen.has(id);) {
    seen.add(id);
    const page: Doc<"pages"> | null = await ctx.db.get(id);
    id = page?.parentId ?? null;
  }
  return seen;
}

export const movePage = internalMutation({
  args: { userId: v.id("users"), pageId: v.string(), parentId: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const doc = await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12

    // Same reparent validation `pages.update` performs. It was missing here,
    // so the REST surface (which has dispatched movePage all along) could
    // reparent a page under its own descendant — detaching the whole subtree
    // from the root and making every parentId walk loop forever.
    const newParentId = args.parentId as Id<"pages"> | null;
    if (newParentId != null && newParentId !== doc.parentId) {
      if (String(newParentId) === args.pageId) throw new Error("A page cannot be its own parent");
      // Not-found-vs-forbidden collapse, as everywhere else in this module.
      const target = await requireWrite(ctx, args.userId, "pages", newParentId); // wrathnote: P12
      if (target.trashed) throw new Error("Not found");
      if ((target.workspaceId ?? null) !== (doc.workspaceId ?? null)) {
        throw new Error("Not found");
      }
      // wrathnote: walks up from the target, so a page of another workspace in
      // between cannot hide the cycle from a scoped subtree walk (P12)
      if ((await ancestorIds(ctx, newParentId)).has(args.pageId)) {
        throw new Error("A page cannot be moved under its own descendant");
      }
    }

    await ctx.db.patch(args.pageId as Id<"pages">, { parentId: newParentId, updatedAt: Date.now() });
    return { ok: true };
  },
});

export const trashPage = internalMutation({
  args: { userId: v.id("users"), pageId: v.string() },
  handler: async (ctx, args) => {
    await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    await ctx.db.patch(args.pageId as Id<"pages">, { trashed: true, updatedAt: Date.now() });
    return { ok: true };
  },
});

export const duplicatePage = internalMutation({
  args: { userId: v.id("users"), pageId: v.string() },
  handler: async (ctx, args) => {
    const src = await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    const now = Date.now();
    const srcBlocks = await readPageBlocks(ctx, src);
    const cloned = structuredClone(srcBlocks) as BlockLike[];
    const blocks = regenAllBlockIds(cloned);
    const title = src.title ? `${src.title} (copy)` : "";
    const newPageId = await ctx.db.insert("pages", {
      userId: args.userId,
      // wrathnote: exactly the source's workspace. An unstamped source stays
      // creator-only instead of landing in a possibly shared active one (P12)
      workspaceId: src.workspaceId,
      parentId: src.parentId,
      title,
      icon: src.icon,
      cover: src.cover,
      ...newPageBlockFields(blocks),
      favorite: false,
      trashed: false,
      isPublic: false,
      rowOfDatabaseId: src.rowOfDatabaseId,
      rowProps: src.rowProps ? structuredClone(src.rowProps) : undefined,
      searchText: buildSearchText(title, blocks),
      createdAt: now,
      updatedAt: now,
    });
    await insertPageBlocks(ctx, newPageId, blocks);
    return newPageId;
  },
});

export const createDatabase = internalMutation({
  args: {
    userId: v.id("users"),
    name: v.optional(v.string()),
    icon: v.optional(v.string()),
    properties: v.optional(v.array(v.any())),
    views: v.optional(v.array(v.any())),
    hostPageId: v.optional(v.string()), // wrathnote: P12
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    // wrathnote: an inline database belongs to its page's workspace (P12)
    const workspaceId = await stampFor(ctx, args.userId, "pages", args.hostPageId);
    const titleProp = { id: uid(), name: "Name", type: "text" };
    const properties = args.properties?.length ? args.properties : [titleProp];
    const defaultView = { id: uid(), name: "Table", type: "table", sorts: [], filters: [], search: "" };
    const views = args.views?.length ? args.views : [defaultView];
    return await ctx.db.insert("databases", {
      userId: args.userId,
      workspaceId,
      name: args.name ?? "Untitled database",
      icon: args.icon ?? "🗂️",
      properties,
      rowIds: [],
      views,
      activeViewId: views[0].id,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const updateDatabase = internalMutation({
  args: { userId: v.id("users"), dbId: v.string(), patch: v.any() },
  handler: async (ctx, args) => {
    await requireWrite(ctx, args.userId, "databases", args.dbId); // wrathnote: P12
    await ctx.db.patch(args.dbId as Id<"databases">, { ...args.patch, updatedAt: Date.now() });
    return { ok: true };
  },
});

export const createRow = internalMutation({
  args: {
    userId: v.id("users"),
    dbId: v.string(),
    rowProps: v.optional(v.any()),
    title: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const db = await requireWrite(ctx, args.userId, "databases", args.dbId); // wrathnote: P12
    const now = Date.now();
    const blocks = [{ id: uid(), type: "paragraph", text: "" }];
    const rowId = await ctx.db.insert("pages", {
      userId: args.userId,
      workspaceId: db.workspaceId, // wrathnote: the board's, not the caller's active one (P12)
      parentId: null,
      title: args.title ?? "",
      icon: "📄",
      cover: null,
      ...newPageBlockFields(blocks),
      favorite: false,
      trashed: false,
      rowOfDatabaseId: args.dbId as Id<"databases">,
      rowProps: args.rowProps ?? {},
      searchText: buildSearchText(args.title, blocks),
      createdAt: now,
      updatedAt: now,
    });
    await insertPageBlocks(ctx, rowId, blocks);
    await ctx.db.patch(args.dbId as Id<"databases">, {
      rowIds: [...db.rowIds, rowId],
      updatedAt: now,
    });
    return rowId;
  },
});

export const updateRow = internalMutation({
  args: { userId: v.id("users"), rowPageId: v.string(), rowProps: v.any() },
  handler: async (ctx, args) => {
    const doc = await requireWrite(ctx, args.userId, "pages", args.rowPageId); // wrathnote: P12
    const merged = { ...(doc.rowProps ?? {}), ...(args.rowProps ?? {}) };
    await ctx.db.patch(args.rowPageId as Id<"pages">, { rowProps: merged, updatedAt: Date.now() });
    return { ok: true };
  },
});

// wrathnote: rows written over MCP before P9 hold option LABELS, which match no
// option in the app. Rewrites them to option ids, one bounded page at a time.
// Dates written before P14 are plain text; those become date objects.
const REPAIR_BATCH = 200;
export const repairSelectRows = internalMutation({
  args: { userId: v.id("users"), dbId: v.string(), offset: v.number() },
  handler: async (ctx, args) => {
    const db = await requireWrite(ctx, args.userId, "databases", args.dbId); // wrathnote: P12
    const props = (db.properties as Array<PropLike & { id: string }>).filter((p) => isSelectType(p.type) || p.type === "date"); // wrathnote: P14
    const end = args.offset + REPAIR_BATCH;
    let repaired = 0;
    for (const rowId of db.rowIds.slice(args.offset, end)) {
      // wrathnote: any member's row, if this caller may write it (P12)
      const row = await readable(ctx, args.userId, "pages", rowId);
      if (!row || !isRowOf(row, db) || (await roleOn(ctx, args.userId, row)) === "viewer") continue;
      const next: Record<string, unknown> = { ...(row.rowProps ?? {}) };
      let changed = false;
      for (const p of props) {
        const cur = next[p.id];
        if (!needsRepair(p, cur)) continue;
        let enc: unknown;
        try { enc = encodeValue(p, cur); } catch { continue; } // unknown label or unreadable date: leave it as is
        if (JSON.stringify(enc) !== JSON.stringify(cur)) { next[p.id] = enc; changed = true; }
      }
      if (!changed) continue;
      await ctx.db.patch(row._id, { rowProps: next });
      repaired++;
    }
    return { repaired, next: end < db.rowIds.length ? end : null };
  },
});

/** Append markdown to the end of a page. Server-side parses via
 *  `_shared/markdown.markdownToBlocks` so the MCP client emits ONE
 *  call instead of N add-block round-trips. Drops the trailing empty
 *  paragraph that newly-created pages ship with so appended content
 *  doesn't render with an empty gap above. */
export const appendMarkdownAs = internalMutation({
  args: { userId: v.id("users"), pageId: v.string(), markdown: v.string() },
  handler: async (ctx, args) => {
    const page = await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    const parsed = markdownToBlocks(args.markdown);
    const cur = (await readPageBlocks(ctx, page)) as Array<{ id: string; type?: string; text?: string }>;
    const trimmed = cur.length === 1 && cur[0].type === "paragraph" && cur[0].text === ""
      ? []
      : cur;
    const blocks = [...trimmed, ...parsed];
    if (blocks.length > COUNT_CAPS.blocksPerPage) {
      throw new Error(`Page would exceed block cap (${COUNT_CAPS.blocksPerPage})`);
    }
    await writePageBlocks(ctx, args.pageId as Id<"pages">, blocks, {
      searchText: buildSearchText(page.title, blocks),
    });
    return parsed.length;
  },
});

/** Set page title only. Idempotent — same title → same final state. */
export const setTitleAs = internalMutation({
  args: { userId: v.id("users"), pageId: v.string(), title: v.string() },
  handler: async (ctx, args) => {
    const page = await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    if (args.title.length > CHAR_CAPS.pageTitle) throw new Error("Title too long");
    // Title-only change — rebuild searchText from the stored blocks, but a
    // plain patch keeps `pageBlocks` untouched (don't empty content here).
    const blocks = await readPageBlocks(ctx, page);
    await ctx.db.patch(args.pageId as Id<"pages">, {
      title: args.title,
      searchText: buildSearchText(args.title, blocks),
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});

/** Append an INLINE DATABASE block to a page (embed an existing
 *  database inside the page's block stream — the Notion "inline DB"
 *  pattern). Block shape: { id, type:"database", text:"", databaseId }. */
export const embedDatabaseAs = internalMutation({
  args: { userId: v.id("users"), pageId: v.string(), dbId: v.string() },
  handler: async (ctx, args) => {
    const page = await requireWrite(ctx, args.userId, "pages", args.pageId, "Page not found"); // wrathnote: P12
    const db = await requireRead(ctx, args.userId, "databases", args.dbId, "Database not found"); // wrathnote: P12
    // wrathnote: never embed across audiences (P12)
    if (!(await sameAudience(ctx, args.userId, db, page))) throw new Error("Database not found");
    const cur = (await readPageBlocks(ctx, page)) as Array<{ id: string; type?: string; text?: string }>;
    // Drop the stub empty paragraph that new pages ship with so the
    // embed renders flush with the page top.
    const trimmed = cur.length === 1 && cur[0].type === "paragraph" && cur[0].text === ""
      ? []
      : cur;
    const block = { id: uid(), type: "database", text: "", databaseId: args.dbId };
    const blocks = [...trimmed, block];
    if (blocks.length > COUNT_CAPS.blocksPerPage) {
      throw new Error(`Page would exceed block cap (${COUNT_CAPS.blocksPerPage})`);
    }
    await writePageBlocks(ctx, args.pageId as Id<"pages">, blocks, {
      searchText: buildSearchText(page.title, blocks),
    });
    return { ok: true, blockId: block.id };
  },
});

/** Append a COLUMNS section (side-by-side blocks). Each item in
 *  `columns` is markdown for one column. Stamps a new layout entry +
 *  blocks with `layoutGroup` + `layoutCol`. */
export const appendColumnsAs = internalMutation({
  args: {
    userId: v.id("users"),
    pageId: v.string(),
    columns: v.array(v.string()),
    widths: v.optional(v.array(v.number())),
  },
  handler: async (ctx, args) => {
    if (args.columns.length < 2 || args.columns.length > 4) {
      throw new Error("columns must be 2..4 entries");
    }
    const page = await requireWrite(ctx, args.userId, "pages", args.pageId, "Page not found"); // wrathnote: P12
    const layoutId = uid();
    const newLayout = {
      id: layoutId,
      type: "columns" as const,
      count: args.columns.length,
      ...(args.widths && args.widths.length === args.columns.length ? { widths: args.widths } : {}),
    };
    const newBlocks: Array<Record<string, unknown>> = [];
    for (let col = 0; col < args.columns.length; col++) {
      const md = args.columns[col];
      const parsed = markdownToBlocks(md.trim() || " ");
      for (const b of parsed) {
        newBlocks.push({ ...b, layoutGroup: layoutId, layoutCol: col });
      }
    }
    const cur = (await readPageBlocks(ctx, page)) as Array<{ id: string; type?: string; text?: string }>;
    const trimmed = cur.length === 1 && cur[0].type === "paragraph" && cur[0].text === ""
      ? []
      : cur;
    const blocks = [...trimmed, ...newBlocks];
    if (blocks.length > COUNT_CAPS.blocksPerPage) {
      throw new Error(`Page would exceed block cap (${COUNT_CAPS.blocksPerPage})`);
    }
    const layouts = [...(page.layouts ?? []), newLayout];
    await writePageBlocks(ctx, args.pageId as Id<"pages">, blocks, {
      layouts,
      searchText: buildSearchText(page.title, blocks),
    });
    return { ok: true, layoutId, blocksInserted: newBlocks.length };
  },
});

/** Set page icon (emoji). Idempotent. */
export const setIconAs = internalMutation({
  args: { userId: v.id("users"), pageId: v.string(), icon: v.string() },
  handler: async (ctx, args) => {
    const page = await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    const icon = args.icon.trim().slice(0, 8) || "📄";
    await ctx.db.patch(args.pageId as Id<"pages">, { icon, updatedAt: Date.now() });
    return { ok: true };
  },
});

// ─── Memory graph ──────────────────────────────────────────────────
//
// Read queries answer the graph_* MCP tools; write mutations make the
// graph a WRITABLE agent memory. All gate ownership inline via the
// explicit `userId` arg (same pattern as the rest of this file — the
// Convex auth ctx is empty on the MCP bearer path).
// wrathnote: a graph read covers ONE workspace: the anchor page's own, or for
// graph_global / graph_tags / graph_by_tag the one `readScope` picks (P12).

/** Max backlink/outgoing edge rows returned for one page. */
const GRAPH_LINKS_CAP = 1_000;
/** Max pages scanned when assembling the per-user graph (global/neighbors/related). */
const GRAPH_PAGE_CAP = 1_000;
/** Max outgoing edges collected per source page during that assembly. */
const GRAPH_EDGES_PER_PAGE = 200;
/** Default / hard-max node count for `graph_global`. */
const GRAPH_NODE_LIMIT_DEFAULT = 500;
const GRAPH_NODE_LIMIT_MAX = 2_000;
/** Local-graph BFS depth ceiling. */
const GRAPH_DEPTH_MAX = 3;
/** Max related notes returned by `graph_related`. */
const RELATED_MAX = 20;

/** `#tag` char rule — mirrors `TAG_RE` capture in `_shared/links.ts`. */
const TAG_CHAR_RE = /^[A-Za-z0-9_][A-Za-z0-9_/-]*$/;

/** Strip a leading `#`, trim, validate. Returns null when not a legal tag. */
function normalizeTag(raw: string): string | null {
  const t = String(raw ?? "").replace(/^#+/, "").trim();
  return t && TAG_CHAR_RE.test(t) ? t : null;
}

function cleanTags(tags?: string[]): string[] {
  const out: string[] = [];
  for (const raw of tags ?? []) {
    const n = normalizeTag(raw);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

/** Strip surrounding `[[ ]]` if the caller already wrapped the target. */
function stripWikiBrackets(s: string): string {
  return String(s ?? "").replace(/^\s*\[\[/, "").replace(/\]\]\s*$/, "").trim();
}

/** Assemble one workspace's graph: every live page in it (node meta) plus
 *  its outgoing `pageLinks` rows (edges). Bounded by the caps above — the
 *  source-edge fan-out uses the `by_source` index per page. */
// wrathnote: was every page the user created, in any workspace (P12)
async function collectGraph(
  ctx: QueryCtx,
  userId: Id<"users">,
  ws: Doc<"workspaces"> | null,
): Promise<{ edges: Doc<"pageLinks">[]; pages: GraphPageMeta[] }> {
  const allPages = ws
    ? (await pagesInActiveWorkspace(ctx, userId, ws)).slice(0, GRAPH_PAGE_CAP)
    : [];
  const live = allPages.filter((p) => !p.trashed);
  const pages: GraphPageMeta[] = live.map((p) => ({
    _id: p._id,
    title: p.title,
    icon: p.icon,
    wiki: p.wiki,
  }));
  const edges: Doc<"pageLinks">[] = [];
  for (const p of live) {
    const rows = await ctx.db
      .query("pageLinks")
      .withIndex("by_source", (q) => q.eq("sourcePageId", p._id))
      .take(GRAPH_EDGES_PER_PAGE);
    for (const r of rows) edges.push(r);
  }
  return { edges, pages };
}

/** Pages linking TO this page (incoming resolved edges). `by_target`. */
export const graphBacklinks = internalQuery({
  args: { userId: v.id("users"), pageId: v.string() },
  handler: async (ctx, args) => {
    const target = await readable(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    const home = target && (await homeOf(ctx, args.userId, target));
    if (!home) return { backlinks: [] };
    const rows = await ctx.db
      .query("pageLinks")
      .withIndex("by_target", (q) => q.eq("targetPageId", args.pageId as Id<"pages">))
      .take(GRAPH_LINKS_CAP);
    const backlinks: Array<{
      pageId: string; title: string; icon: string; kind: string; blockId?: string;
    }> = [];
    for (const r of rows) {
      const src = await ctx.db.get(r.sourcePageId);
      if (!src || !inScope(src, home, args.userId) || src.trashed) continue; // wrathnote: P12
      backlinks.push({
        pageId: src._id,
        title: src.title || "Untitled",
        icon: src.icon,
        kind: r.kind,
        blockId: r.sourceBlockId || undefined,
      });
    }
    return { backlinks };
  },
});

/** Outgoing links from this page — resolved page targets, unresolved
 *  ghost titles, and tags. `by_source`. */
export const graphOutgoing = internalQuery({
  args: { userId: v.id("users"), pageId: v.string() },
  handler: async (ctx, args) => {
    const page = await readable(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    const home = page && (await homeOf(ctx, args.userId, page));
    if (!home) return { links: [] };
    const rows = await ctx.db
      .query("pageLinks")
      .withIndex("by_source", (q) => q.eq("sourcePageId", args.pageId as Id<"pages">))
      .take(GRAPH_LINKS_CAP);
    const links: Array<Record<string, unknown>> = [];
    for (const r of rows) {
      if (r.kind === "tag") {
        links.push({ kind: "tag", tag: r.tag, resolved: true, blockId: r.sourceBlockId || undefined });
        continue;
      }
      let targetTitle = r.targetTitle;
      let icon: string | undefined;
      if (r.resolved && r.targetPageId) {
        const t = await ctx.db.get(r.targetPageId);
        if (t && inScope(t, home, args.userId) && !t.trashed) { // wrathnote: P12
          targetTitle = t.title || "Untitled";
          icon = t.icon;
        }
      }
      links.push({
        kind: r.kind,
        resolved: r.resolved,
        targetPageId: r.targetPageId ?? undefined,
        targetTitle,
        icon,
        blockId: r.sourceBlockId || undefined,
      });
    }
    return { links };
  },
});

/** Local (ego) subgraph — BFS n-hop around a page. */
export const graphNeighbors = internalQuery({
  args: { userId: v.id("users"), pageId: v.string(), depth: v.optional(v.number()) },
  handler: async (ctx, args): Promise<Graph> => {
    const root = await readable(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    if (!root) return { nodes: [], edges: [] };
    const depth = Math.min(Math.max(Math.floor(args.depth ?? 1), 1), GRAPH_DEPTH_MAX);
    const { edges, pages } = await collectGraph(ctx, args.userId, await homeOf(ctx, args.userId, root)); // wrathnote: P12
    const full = buildGraphFromEdges(edges, pages, {
      includeTags: true,
      includeGhosts: true,
      includeOrphans: true,
    });
    const rootId = String(root._id);
    if (!full.nodes.some((n) => n.id === rootId)) return { nodes: [], edges: [] };
    const adj = buildAdjacency(full.edges);
    const keep = bfs(adj, rootId, depth);
    return {
      nodes: full.nodes.filter((n) => keep.has(n.id)),
      edges: full.edges.filter((e) => keep.has(e.source) && keep.has(e.target)),
    };
  },
});

/** Whole memory graph (nodes + edges), highest-degree first up to `limit`. */
export const graphGlobal = internalQuery({
  args: {
    userId: v.id("users"),
    limit: v.optional(v.number()),
    includeTags: v.optional(v.boolean()),
    workspaceId: v.optional(v.string()), // wrathnote: P12
  },
  handler: async (ctx, args): Promise<Graph & { workspace: ReturnType<typeof workspaceLabel> }> => {
    const ws = await readScope(ctx, args.userId, args.workspaceId); // wrathnote: P12
    const { edges, pages } = await collectGraph(ctx, args.userId, ws);
    const limit = Math.min(
      Math.max(Math.floor(args.limit ?? GRAPH_NODE_LIMIT_DEFAULT), 1),
      GRAPH_NODE_LIMIT_MAX,
    );
    const graph = buildGraphFromEdges(edges, pages, {
      includeTags: args.includeTags ?? false,
      includeGhosts: true,
      includeOrphans: true,
      limit,
    });
    return { ...graph, workspace: workspaceLabel(ws) };
  },
});

/** All tags + page counts, from the denormalized `pages.tags`. */
export const graphTags = internalQuery({
  args: { userId: v.id("users"), workspaceId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    // wrathnote: one workspace, any member's pages (P12)
    const ws = await readScope(ctx, args.userId, args.workspaceId);
    const pages = ws ? (await pagesInActiveWorkspace(ctx, args.userId, ws)).slice(0, GRAPH_PAGE_CAP) : [];
    const counts = new Map<string, number>();
    for (const p of pages) {
      if (p.trashed) continue;
      for (const t of p.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    const tags = Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
    return { tags, workspace: workspaceLabel(ws) };
  },
});

/** Pages carrying a given tag (denormalized `pages.tags`). */
export const graphByTag = internalQuery({
  args: { userId: v.id("users"), tag: v.string(), workspaceId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    // wrathnote: one workspace, any member's pages (P12)
    const ws = await readScope(ctx, args.userId, args.workspaceId);
    const tag = normalizeTag(args.tag);
    if (!tag) return { pages: [], workspace: workspaceLabel(ws) };
    const pages = ws ? (await pagesInActiveWorkspace(ctx, args.userId, ws)).slice(0, GRAPH_PAGE_CAP) : [];
    const out: Array<{ pageId: string; title: string; icon: string }> = [];
    for (const p of pages) {
      if (p.trashed) continue;
      if ((p.tags ?? []).includes(tag)) {
        out.push({ pageId: p._id, title: p.title || "Untitled", icon: p.icon });
      }
    }
    return { pages: out, workspace: workspaceLabel(ws) };
  },
});

/** Notes that mention this page's TITLE in their text but don't link it.
 *  Full-text search on the title minus pages that already link here. */
export const graphUnlinkedMentions = internalQuery({
  args: { userId: v.id("users"), pageId: v.string() },
  handler: async (ctx, args) => {
    const page = await readable(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    const home = page && (await homeOf(ctx, args.userId, page));
    if (!home) return { mentions: [] };
    const title = (page.title ?? "").trim();
    if (!title) return { mentions: [] };
    // Pages already linking to this one — exclude them (they're "linked").
    const linkedRows = await ctx.db
      .query("pageLinks")
      .withIndex("by_target", (q) => q.eq("targetPageId", args.pageId as Id<"pages">))
      .take(GRAPH_LINKS_CAP);
    const linked = new Set<string>(linkedRows.map((r) => String(r.sourcePageId)));
    const results = await searchWorkspace(ctx, args.userId, home, title, COUNT_CAPS.searchResultMax); // wrathnote: P12
    const mentions: Array<{ pageId: string; title: string; icon: string; snippet: string }> = [];
    for (const r of results) {
      if (String(r._id) === String(page._id)) continue;
      if (linked.has(String(r._id))) continue;
      mentions.push({
        pageId: r._id,
        title: r.title || "Untitled",
        icon: r.icon,
        snippet: (r.searchText ?? "").slice(0, 200),
      });
    }
    return { mentions };
  },
});

/** Notes related by shared tags / co-citation — 2-hop BFS neighbours,
 *  ranked by global degree (recall for an agent). */
export const graphRelated = internalQuery({
  args: { userId: v.id("users"), pageId: v.string() },
  handler: async (ctx, args) => {
    const root = await readable(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    if (!root) return { related: [] };
    const { edges, pages } = await collectGraph(ctx, args.userId, await homeOf(ctx, args.userId, root)); // wrathnote: P12
    const full = buildGraphFromEdges(edges, pages, {
      includeTags: true,
      includeGhosts: false,
      includeOrphans: false,
    });
    const rootId = String(root._id);
    if (!full.nodes.some((n) => n.id === rootId)) return { related: [] };
    const adj = buildAdjacency(full.edges);
    const within2 = bfs(adj, rootId, 2);
    const direct = bfs(adj, rootId, 1);
    const nodeById = new Map(full.nodes.map((n) => [n.id, n]));
    const related: Array<{
      pageId: string; title: string; icon: string; direct: boolean; score: number;
    }> = [];
    for (const id of within2) {
      if (id === rootId) continue;
      const node = nodeById.get(id);
      if (!node || node.kind !== "page") continue;
      related.push({
        pageId: id,
        title: node.title,
        icon: node.icon,
        direct: direct.has(id),
        score: node.degree,
      });
    }
    related.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
    return { related: related.slice(0, RELATED_MAX) };
  },
});

/** Create a note already wired into the graph — body markdown + appended
 *  `[[links]]` + `#tags`, then reindex so its edges land in `pageLinks`. */
export const createLinkedNote = internalMutation({
  args: {
    userId: v.id("users"),
    title: v.string(),
    markdown: v.optional(v.string()),
    links: v.optional(v.array(v.string())),
    tags: v.optional(v.array(v.string())),
    icon: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const title = args.title;
    if (title.length > CHAR_CAPS.pageTitle) throw new Error("Title too long");
    const workspaceId = await stampFor(ctx, args.userId, "pages", null); // wrathnote: active, writable (P12)

    // Assemble body: base markdown, then a wikilink line per link, then a
    // single line of #tags. `#tag` (no space) stays a paragraph — a lone
    // `# ` at line start would become an h1, so we never emit that.
    const parts: string[] = [];
    if (args.markdown && args.markdown.trim()) parts.push(args.markdown.trim());
    const links = (args.links ?? []).map(stripWikiBrackets).filter(Boolean);
    if (links.length) parts.push(links.map((l) => `[[${l}]]`).join("\n"));
    const tags = cleanTags(args.tags);
    if (tags.length) parts.push(tags.map((t) => `#${t}`).join(" "));
    const bodyMd = parts.join("\n\n");

    const blocks: BlockLike[] = bodyMd.trim()
      ? (markdownToBlocks(bodyMd) as BlockLike[])
      : [{ id: uid(), type: "paragraph", text: "" }];
    if (blocks.length > COUNT_CAPS.blocksPerPage) {
      throw new Error(`Page would exceed block cap (${COUNT_CAPS.blocksPerPage})`);
    }

    const now = Date.now();
    const pageId = await ctx.db.insert("pages", {
      userId: args.userId,
      workspaceId,
      parentId: null,
      title,
      icon: args.icon?.trim() || "📄",
      cover: null,
      ...newPageBlockFields(blocks),
      favorite: false,
      trashed: false,
      isPublic: false,
      titleKey: slug(title),
      searchText: buildSearchText(title, blocks),
      createdAt: now,
      updatedAt: now,
    });
    await insertPageBlocks(ctx, pageId, blocks);
    // Reindex AFTER the doc is patched so edges reference the final blocks.
    const doc = await ctx.db.get(pageId);
    if (doc) await reindexPageLinks(ctx, doc, blocks);
    return pageId;
  },
});

/** Append `[[to]]` into a note and reindex. `to` may be a pageId (linked
 *  by that page's title so it resolves) or a literal title (ghost until
 *  a page with that title exists). */
export const addLink = internalMutation({
  args: {
    userId: v.id("users"),
    fromPageId: v.string(),
    to: v.string(),
    alias: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const page = await requireWrite(ctx, args.userId, "pages", args.fromPageId); // wrathnote: P12

    let title = stripWikiBrackets(args.to);
    const maybeId = ctx.db.normalizeId("pages", args.to);
    if (maybeId) {
      const target = await ctx.db.get(maybeId);
      // wrathnote: the title is WRITTEN into `page`, so it may only come from a
      // page with the same audience. A missing page answers the same (P12)
      if (!target || !(await sameAudience(ctx, args.userId, target, page))) throw new Error("Not found");
      title = target.title || title;
    }
    if (!title) throw new Error("link target is empty");

    const alias = args.alias?.trim();
    const token = alias ? `[[${title}|${alias}]]` : `[[${title}]]`;
    const blocks: BlockLike[] = [
      ...((await readPageBlocks(ctx, page)) as BlockLike[]),
      { id: uid(), type: "paragraph", text: token },
    ];
    if (blocks.length > COUNT_CAPS.blocksPerPage) {
      throw new Error(`Page would exceed block cap (${COUNT_CAPS.blocksPerPage})`);
    }
    await writePageBlocks(ctx, page._id, blocks, {
      searchText: buildSearchText(page.title, blocks),
    });
    const doc = await ctx.db.get(page._id);
    if (doc) await reindexPageLinks(ctx, doc, blocks);
    return { ok: true, linkedTitle: title };
  },
});

/** Add a `#tag` to a note and reindex. Idempotent on the denormalized
 *  `pages.tags` — a second call with the same tag is a no-op write. */
export const addTag = internalMutation({
  args: { userId: v.id("users"), pageId: v.string(), tag: v.string() },
  handler: async (ctx, args) => {
    const page = await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    const tag = normalizeTag(args.tag);
    if (!tag) throw new Error("Invalid tag");
    if ((page.tags ?? []).includes(tag)) {
      return { ok: true, tag, alreadyPresent: true };
    }

    const token = `#${tag}`;
    const blocks = [...((await readPageBlocks(ctx, page)) as BlockLike[])];
    // Prefer appending to the last paragraph so tags cluster; never touch a
    // heading/other block type (would rewrite its rendered text).
    let idx = -1;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i];
      if ((b.type === "paragraph" || b.type === undefined) && typeof b.text === "string") {
        idx = i;
        break;
      }
    }
    if (idx >= 0) {
      const b = blocks[idx] as BlockLike & { text: string };
      blocks[idx] = { ...b, text: b.text ? `${b.text} ${token}` : token };
    } else {
      blocks.push({ id: uid(), type: "paragraph", text: token });
    }
    if (blocks.length > COUNT_CAPS.blocksPerPage) {
      throw new Error(`Page would exceed block cap (${COUNT_CAPS.blocksPerPage})`);
    }
    await writePageBlocks(ctx, page._id, blocks, {
      searchText: buildSearchText(page.title, blocks),
    });
    const doc = await ctx.db.get(page._id);
    if (doc) await reindexPageLinks(ctx, doc, blocks);
    return { ok: true, tag };
  },
});

// ─────────────────────────────────────────────────────────────────────
// structure_upsert — idempotent bulk page-tree ingest for MCP.
//
// The cross-project case this exists for: another system (konglo-os,
// CareerPack, …) owns a body of best-practice structure and wants to
// publish it INTO an open-silong workspace, repeatedly, as its own source
// evolves. The per-node tools (`pages_create` + `pages_append_markdown`)
// can express that, but only as N round-trips with no identity — a second
// send duplicates the whole tree.
//
// So each node carries a caller-assigned `key`, namespaced by `source` and
// stored as `pages.externalKey`. Re-sending the same (source, key) UPDATES
// that page. Nothing a human created is ever matched, because only this
// mutation ever writes the field.
// ─────────────────────────────────────────────────────────────────────

/** One node of the incoming tree. `v.any()` for children because Convex
 *  validators cannot express recursion; depth and shape are enforced in
 *  the handler instead. */
const STRUCTURE_NODE = v.object({
  key: v.string(),
  title: v.string(),
  icon: v.optional(v.string()),
  markdown: v.optional(v.string()),
  children: v.optional(v.array(v.any())),
});

type StructureNode = {
  key: string;
  title: string;
  icon?: string;
  markdown?: string;
  children?: StructureNode[];
};

const MAX_NODES = 200;
const MAX_DEPTH = 6;

export const structureUpsert = internalMutation({
  args: {
    userId: v.id("users"),
    source: v.string(),
    parentId: v.optional(v.union(v.string(), v.null())),
    nodes: v.array(STRUCTURE_NODE),
  },
  handler: async (ctx, args) => {
    const source = args.source.trim();
    if (!source || !/^[a-zA-Z0-9_.-]{1,64}$/.test(source)) {
      throw new Error("source must be 1-64 chars of [A-Za-z0-9_.-]");
    }
    // wrathnote: the graft point's workspace, else the active one; writable (P12)
    const workspaceId = await stampFor(ctx, args.userId, "pages", args.parentId);
    const now = Date.now();

    let created = 0, updated = 0, visited = 0;

    const walk = async (
      nodes: StructureNode[],
      parentId: Id<"pages"> | null,
      depth: number,
      above: Set<string>, // wrathnote: ids of every ancestor, to refuse cycles (P12)
    ): Promise<void> => {
      if (depth > MAX_DEPTH) throw new Error(`Structure deeper than ${MAX_DEPTH} levels`);
      for (const node of nodes) {
        if (++visited > MAX_NODES) throw new Error(`Structure exceeds ${MAX_NODES} nodes`);
        if (!node?.key || typeof node.key !== "string") throw new Error("every node needs a string `key`");
        const title = String(node.title ?? "Untitled").slice(0, CHAR_CAPS.pageTitle);
        const externalKey = `${source}:${node.key}`;

        const blocks: BlockLike[] = node.markdown
          ? (markdownToBlocks(node.markdown) as BlockLike[])
          : [{ id: uid(), type: "paragraph", text: "" }];
        if (blocks.length > COUNT_CAPS.blocksPerPage) {
          throw new Error(`Node "${node.key}" exceeds block cap (${COUNT_CAPS.blocksPerPage})`);
        }

        // Idempotency probe — one indexed lookup per node.
        const matches = ctx.db
          .query("pages")
          .withIndex("by_workspace_externalKey", (q) =>
            q.eq("workspaceId", workspaceId).eq("externalKey", externalKey),
          );
        // wrathnote: unstamped pages of every user share this index range (P12)
        const existing = workspaceId
          ? await matches.first()
          : await matches.filter((q) => q.eq(q.field("userId"), args.userId)).first();

        let pageId: Id<"pages">;
        if (existing && !existing.trashed) {
          pageId = existing._id;
          // wrathnote: the same cycle guard `movePage` has (P12)
          if (above.has(pageId)) throw new Error("A page cannot be moved under its own descendant");
          // wrathnote: overwriting another member's page leaves a restore point (P12)
          if (node.markdown && existing.userId !== args.userId) {
            await captureSnapshot(ctx, existing, "before MCP overwrite", args.userId);
          }
          await ctx.db.patch(pageId, {
            title,
            ...(node.icon ? { icon: node.icon } : {}),
            // Body is replaced, not appended: the external system is the
            // owner of this content, so a re-send is a sync, not an edit.
            ...(node.markdown ? newPageBlockFields(blocks) : {}),
            ...(node.markdown ? { searchText: buildSearchText(title, blocks) } : {}),
            parentId,
            updatedAt: now,
          });
          if (node.markdown) await writePageBlocks(ctx, pageId, blocks);
          updated++;
        } else {
          pageId = await ctx.db.insert("pages", {
            userId: args.userId,
            workspaceId,
            parentId,
            title,
            icon: node.icon ?? "📄",
            cover: null,
            ...newPageBlockFields(blocks),
            favorite: false,
            trashed: false,
            isPublic: false,
            searchText: buildSearchText(title, blocks),
            externalKey,
            createdAt: now,
            updatedAt: now,
          });
          await insertPageBlocks(ctx, pageId, blocks);
          created++;
        }
        // Keep the knowledge graph consistent: wikilinks/tags in the
        // incoming markdown must resolve like any human-authored page.
        const fresh = await ctx.db.get(pageId);
        if (fresh) await reindexPageLinks(ctx, fresh, blocks);

        if (Array.isArray(node.children) && node.children.length) {
          await walk(node.children as StructureNode[], pageId, depth + 1, new Set([...above, pageId]));
        }
      }
    };

    // wrathnote: access to the graft point was checked by stampFor above (P12)
    const rootParent = args.parentId ? (args.parentId as Id<"pages">) : null;
    const above = rootParent ? await ancestorIds(ctx, rootParent) : new Set<string>();
    await walk(args.nodes as StructureNode[], rootParent, 1, above);

    return { created, updated, total: visited, source };
  },
});

// ─────────────────────────────────────────────────────────────────────
// Lifecycle completion.
//
// The MCP surface could TRASH a page but not restore it, permanently delete
// it, or even list what was trashed — so an agent that made a mistake had no
// way to undo it, and a user asking "put that back" could not be served. A
// half a delete lifecycle is worse than none: it invites the destructive call
// while withholding the repair.
// ─────────────────────────────────────────────────────────────────────

/** Inverse of `trashPage`. Idempotent — restoring a live page is a no-op. */
export const restorePage = internalMutation({
  args: { userId: v.id("users"), pageId: v.string() },
  handler: async (ctx, args) => {
    const doc = await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    await ctx.db.patch(args.pageId as Id<"pages">, { trashed: false, updatedAt: Date.now() });
    return { ok: true, pageId: args.pageId, title: doc.title };
  },
});

/** Irreversible. Cascades over the whole subtree using the SAME walk
 *  `pages.permanentlyDelete` uses — imported rather than reimplemented, because
 *  two copies of a cascade drift and the failure mode is orphaned rows.
 *
 *  Deliberately requires the page to be trashed first: an agent must take the
 *  reversible step and then confirm, rather than being one tool call away from
 *  destroying a live subtree. */
export const permanentlyDeletePage = internalMutation({
  args: { userId: v.id("users"), pageId: v.string() },
  handler: async (ctx, args) => {
    const page = await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    if (!page.trashed) {
      throw new Error("Page must be trashed before it can be permanently deleted — call pages_trash first");
    }
    const ids = await collectDescendantIds(ctx, args.pageId as Id<"pages">, args.userId, page.workspaceId);
    for (const id of ids) {
      const snaps = await ctx.db
        .query("snapshots")
        .withIndex("by_user_page", (q) => q.eq("userId", args.userId).eq("pageId", id))
        .take(100);
      for (const snap of snaps) await ctx.db.delete(snap._id);
      await deletePageBlocks(ctx, id);
      await deletePageGrantsForPage(ctx, id);
      await ctx.db.delete(id);
    }
    return { ok: true, deletedCount: ids.length };
  },
});

/** What is in the trash, so `pages_restore` has something to aim at. */
export const listTrash = internalQuery({
  args: { userId: v.id("users"), limit: v.optional(v.number()), workspaceId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const limit = Math.min(Math.max(args.limit ?? 50, 1), 200);
    // wrathnote: one workspace, any member's pages (P12)
    const ws = await readScope(ctx, args.userId, args.workspaceId);
    const rows = ws ? await pagesInActiveWorkspace(ctx, args.userId, ws) : [];
    const items = rows
      .filter((p) => p.trashed)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map((p) => ({
        pageId: p._id,
        title: p.title,
        icon: p.icon,
        updatedAt: p.updatedAt,
        isDatabaseRow: p.rowOfDatabaseId !== undefined,
      }));
    return { items, workspace: workspaceLabel(ws) };
  },
});

/** Star / unstar. Small, but it is the one page attribute an agent could read
 *  (via pages_list) and not write. */
export const setFavorite = internalMutation({
  args: { userId: v.id("users"), pageId: v.string(), favorite: v.boolean() },
  handler: async (ctx, args) => {
    await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    await ctx.db.patch(args.pageId as Id<"pages">, { favorite: args.favorite, updatedAt: Date.now() });
    return { ok: true, favorite: args.favorite };
  },
});

/** Restore a trashed database. Mirrors `databases.restore`; row pages were
 *  never trashed with it, so nothing to un-cascade. */
export const restoreDatabase = internalMutation({
  args: { userId: v.id("users"), dbId: v.string() },
  handler: async (ctx, args) => {
    const doc = await requireWrite(ctx, args.userId, "databases", args.dbId); // wrathnote: P12
    await ctx.db.patch(args.dbId as Id<"databases">, { trashed: false, updatedAt: Date.now() });
    return { ok: true, dbId: args.dbId, name: doc.name };
  },
});

// ─────────────────────────────────────────────────────────────────────
// Comments, version history, workspaces.
//
// The three surfaces an agent could see the *effects* of but never touch:
// it could read a page whose review notes lived in comments it couldn't
// fetch, overwrite a page with no way to take or restore a checkpoint,
// and write into "the workspace" without being able to name which one.
// ─────────────────────────────────────────────────────────────────────

/** Comment authorship. MCP callers act AS the token's owner, so comments
 *  carry that user's display name — same as if they'd typed it in the UI. */
async function authorNameFor(ctx: QueryCtx, userId: Id<"users">): Promise<string> {
  const user = await ctx.db.get(userId);
  return user?.name ?? user?.email ?? "Anonim";
}

/** wrathnote: resolving and deleting a comment is moderation: its author or the
 *  page's creator, as in `features/comments/mutations`. On top of that the
 *  caller must still be able to write the page, so leaving the workspace ends
 *  it (the app does not check that) (P12). */
async function requireModeratable(ctx: QueryCtx, userId: Id<"users">, commentId: string) {
  const id = ctx.db.normalizeId("comments", commentId);
  const c = id ? await ctx.db.get(id) : null;
  if (!c) throw new Error("Not found");
  const page = await requireWrite(ctx, userId, "pages", c.pageId);
  if (c.userId !== userId && page.userId !== userId) throw new Error("Not found");
  return c;
}

/** wrathnote: version history is the page creator's alone, as in `snapshots.ts`
 *  (`requireOwned`), and they must still have access to the page (P12). */
function assertCreator(userId: Id<"users">, page: Doc<"pages">) {
  if (page.userId !== userId) throw new Error("Not found");
}

export const listComments = internalQuery({
  args: {
    userId: v.id("users"),
    pageId: v.string(),
    includeResolved: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    await requireRead(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    const rows = await ctx.db
      .query("comments")
      .withIndex("by_page", (q) => q.eq("pageId", args.pageId as Id<"pages">))
      .take(COUNT_CAPS.commentsPerPage);
    return rows
      .filter((c) => args.includeResolved === true || !c.resolved)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((c) => ({
        commentId: c._id,
        pageId: c.pageId,
        blockId: c.blockId ?? null,
        text: c.text,
        authorName: c.authorName,
        resolved: c.resolved,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
      }));
  },
});

export const createComment = internalMutation({
  args: {
    userId: v.id("users"),
    pageId: v.string(),
    text: v.string(),
    blockId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const text = args.text.trim();
    if (!text) throw new Error("text is required");
    if (text.length > CHAR_CAPS.commentText) throw new Error("Comment too long");
    const page = await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    const now = Date.now();
    const commentId = await ctx.db.insert("comments", {
      userId: args.userId,
      workspaceId: page.workspaceId,
      pageId: page._id,
      blockId: args.blockId,
      text,
      authorName: await authorNameFor(ctx, args.userId),
      authorIcon: "",
      resolved: false,
      createdAt: now,
      updatedAt: now,
    });
    return { ok: true, commentId, pageId: page._id };
  },
});

/** Resolve or reopen. `resolved: false` is the reopen, so one tool covers
 *  both directions rather than shipping a near-duplicate. */
export const setCommentResolved = internalMutation({
  args: { userId: v.id("users"), commentId: v.string(), resolved: v.boolean() },
  handler: async (ctx, args) => {
    const c = await requireModeratable(ctx, args.userId, args.commentId); // wrathnote: P12
    await ctx.db.patch(c._id, { resolved: args.resolved, updatedAt: Date.now() });
    return { ok: true, commentId: c._id, resolved: args.resolved };
  },
});

export const deleteComment = internalMutation({
  args: { userId: v.id("users"), commentId: v.string() },
  handler: async (ctx, args) => {
    const c = await requireModeratable(ctx, args.userId, args.commentId); // wrathnote: P12
    await ctx.db.delete(c._id);
    return { ok: true, commentId: args.commentId };
  },
});

/** wrathnote: restore points kept per page for an author other than its creator (P12). */
const SNAPSHOTS_PER_OTHER_AUTHOR = 10;

/** Capture a page's CURRENT state as a restore point.
 *
 *  One implementation shared by the `snapshots_create` tool and the
 *  automatic pre-overwrite capture in `updatePage` — two copies of the
 *  retention prune would drift and quietly stop bounding the table. */
async function captureSnapshot(
  ctx: MutationCtx,
  page: Doc<"pages">,
  authorName: string,
  actorId: Id<"users">, // wrathnote: who triggered it; may not be the creator (P12)
): Promise<Id<"snapshots">> {
  const blocks = await readPageBlocks(ctx, page);
  const id = await ctx.db.insert("snapshots", {
    userId: page.userId,
    workspaceId: page.workspaceId,
    pageId: page._id,
    authorId: actorId, // wrathnote: P12
    authorName,
    takenAt: Date.now(),
    title: page.title,
    icon: page.icon,
    cover: page.cover ?? null,
    blocks: structuredClone(blocks),
    rowProps: page.rowProps,
  });
  // Same retention rule as `snapshots.create`: keep the newest N.
  // wrathnote: per author, so one member's overwrites cannot push out the
  // creator's restore points; fewer for non-creators, so they cannot fill the
  // creator's version list either (P12)
  const keep = actorId === page.userId ? COUNT_CAPS.snapshotsPerPage : SNAPSHOTS_PER_OTHER_AUTHOR;
  const recent = await ctx.db
    .query("snapshots")
    .withIndex("by_user_page", (q) => q.eq("userId", page.userId).eq("pageId", page._id))
    .order("desc")
    .filter((q) => q.eq(q.field("authorId"), actorId))
    .take(keep + 10);
  for (const stale of recent.slice(keep)) {
    await ctx.db.delete(stale._id);
  }
  return id;
}

export const listSnapshots = internalQuery({
  args: { userId: v.id("users"), pageId: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    assertCreator(args.userId, await requireRead(ctx, args.userId, "pages", args.pageId)); // wrathnote: P12
    const limit = Math.min(Math.max(args.limit ?? 20, 1), COUNT_CAPS.snapshotsPerPage);
    const rows = await ctx.db
      .query("snapshots")
      .withIndex("by_user_page", (q) =>
        q.eq("userId", args.userId).eq("pageId", args.pageId as Id<"pages">),
      )
      .order("desc")
      .take(limit);
    return rows.map((s) => ({
      snapshotId: s._id,
      pageId: s.pageId,
      title: s.title,
      takenAt: s.takenAt,
      authorName: s.authorName,
      blockCount: s.blocks.length,
    }));
  },
});

export const createSnapshot = internalMutation({
  args: { userId: v.id("users"), pageId: v.string(), label: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const page = await requireWrite(ctx, args.userId, "pages", args.pageId); // wrathnote: P12
    assertCreator(args.userId, page);
    const label = (args.label ?? "").trim().slice(0, 120);
    const snapshotId = await captureSnapshot(
      ctx,
      page,
      label || (await authorNameFor(ctx, args.userId)),
      args.userId, // wrathnote: P12
    );
    return { ok: true, snapshotId, pageId: page._id, title: page.title };
  },
});

/** Roll a page back. Snapshots the pre-restore state first, so restoring
 *  the wrong version is itself undoable — the alternative is an "undo"
 *  that destroys the thing you might have wanted. */
export const restoreSnapshot = internalMutation({
  args: { userId: v.id("users"), snapshotId: v.string() },
  handler: async (ctx, args) => {
    // wrathnote: access to the snapshot AND its page, then creator-only (P12)
    const snap = await requireRead(ctx, args.userId, "snapshots", args.snapshotId);
    const page = await requireWrite(ctx, args.userId, "pages", snap.pageId);
    assertCreator(args.userId, page);
    if (snap.userId !== args.userId) throw new Error("Not found");

    await captureSnapshot(ctx, page, "before restore", args.userId);

    const blocks = structuredClone(snap.blocks);
    await writePageBlocks(ctx, page._id, blocks, {
      title: snap.title,
      icon: snap.icon,
      cover: snap.cover,
      rowProps: snap.rowProps ? structuredClone(snap.rowProps) : page.rowProps,
      searchText: buildSearchText(snap.title, blocks),
    });
    await reindexPageLinks(ctx, (await ctx.db.get(page._id))!);
    return { ok: true, pageId: page._id, restoredTo: snap.takenAt, title: snap.title };
  },
});

/** Which workspaces exist and which one new content lands in.
 *  Read-only on purpose: switching the active workspace from a tool call
 *  would silently move the surface under a human who is looking at it. */
export const listWorkspaces = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    const [all, active] = await Promise.all([
      listMyWorkspaces(ctx, args.userId),
      readActiveWorkspace(ctx, args.userId),
    ]);
    return all.map((w) => ({
      workspaceId: w._id,
      name: w.name,
      emoji: w.emoji,
      slug: w.slug ?? null,
      role: w.role,
      isPersonal: w.isPersonal === true,
      isActive: active?._id === w._id,
    }));
  },
});
