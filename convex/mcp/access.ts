/** wrathnote: P12. The one authorization gate for the MCP surface.
 *
 *  Same rules as `requireWorkspaceAccess` in `_shared/auth.ts`, but `userId` is
 *  an argument: the Convex auth context is empty on the bearer-token path.
 *
 *    - a doc in a workspace: any member reads; owner and editor write
 *    - a doc with no `workspaceId`: its creator only
 *    - missing, forbidden and malformed ids are all "Not found"; a viewer, who
 *      can already see the doc, gets "Not authorized" on a write
 *
 *  Grant-blind on purpose (like the app's trash/delete gates): a per-page grant
 *  opens nothing over MCP.
 *
 *  Ids arrive as untrusted strings. They go through `normalizeId`, because a
 *  bare `db.get(id as Id<"pages">)` happily returns a row of ANY table, and
 *  several (workspaceMembers, aiUserKeys) carry a `workspaceId` that would then
 *  satisfy a membership check. */

import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { readActiveWorkspace, readPersonalWorkspace, requireActiveWorkspaceWritable } from "../_shared/workspace";

type Ctx = QueryCtx | MutationCtx;
type Table = "pages" | "databases" | "snapshots";
type Scoped = { userId: Id<"users">; workspaceId?: Id<"workspaces"> };
type Role = Doc<"workspaceMembers">["role"];

const NOT_FOUND = "Not found";
const FORBIDDEN = "Not authorized";

async function memberRole(ctx: Ctx, userId: Id<"users">, workspaceId: Id<"workspaces">): Promise<Role | null> {
  const m = await ctx.db
    .query("workspaceMembers")
    .withIndex("by_user_workspace", (q) => q.eq("userId", userId).eq("workspaceId", workspaceId))
    .unique();
  return m?.role ?? null;
}

export async function roleOn(ctx: Ctx, userId: Id<"users">, doc: Scoped): Promise<Role | null> {
  if (doc.workspaceId) return await memberRole(ctx, userId, doc.workspaceId);
  return doc.userId === userId ? "owner" : null;
}

/** The doc if the caller may read it, else null. */
export async function readable<T extends Table>(
  ctx: Ctx, userId: Id<"users">, table: T, id: string,
): Promise<Doc<T> | null> {
  const docId = ctx.db.normalizeId(table, id);
  const doc = docId ? ((await ctx.db.get(docId)) as Doc<T> | null) : null;
  return doc && (await roleOn(ctx, userId, doc as unknown as Scoped)) ? doc : null;
}

export async function requireRead<T extends Table>(
  ctx: Ctx, userId: Id<"users">, table: T, id: string, notFound = NOT_FOUND,
): Promise<Doc<T>> {
  const doc = await readable(ctx, userId, table, id);
  if (!doc) throw new Error(notFound);
  return doc;
}

export async function requireWrite<T extends Table>(
  ctx: Ctx, userId: Id<"users">, table: T, id: string, notFound = NOT_FOUND,
): Promise<Doc<T>> {
  const doc = await requireRead(ctx, userId, table, id, notFound);
  if ((await roleOn(ctx, userId, doc as unknown as Scoped)) === "viewer") throw new Error(FORBIDDEN);
  return doc;
}

/** Workspace stamp for something created under `hostId`: exactly the host's,
 *  including none. A host with no workspace must NOT fall back to the active
 *  one: that could be shared, and the content is creator-only. With no host,
 *  the active workspace, which the caller must be able to write to. */
export async function stampFor(
  ctx: MutationCtx, userId: Id<"users">, table: "pages" | "databases", hostId: string | null | undefined,
): Promise<Id<"workspaces"> | undefined> {
  if (hostId) return (await requireWrite(ctx, userId, table, hostId)).workspaceId;
  return (await requireActiveWorkspaceWritable(ctx, userId))._id;
}

/** The single workspace a list or search covers: the one named, else the active
 *  one. Never a union, so private and shared content cannot arrive mixed. */
export async function readScope(
  ctx: QueryCtx, userId: Id<"users">, workspaceId?: string,
): Promise<Doc<"workspaces"> | null> {
  if (workspaceId !== undefined) {
    const id = ctx.db.normalizeId("workspaces", workspaceId);
    const ws = id && (await memberRole(ctx, userId, id)) ? await ctx.db.get(id) : null;
    if (!ws) throw new Error(NOT_FOUND);
    return ws;
  }
  const active = await readActiveWorkspace(ctx, userId);
  return active && (await memberRole(ctx, userId, active._id)) ? active : null;
}

/** Workspace a page belongs to. Unstamped pages belong to their creator's
 *  personal workspace, the only place the app shows them. */
export async function homeOf(
  ctx: QueryCtx, userId: Id<"users">, page: Scoped,
): Promise<Doc<"workspaces"> | null> {
  if (page.workspaceId) return await ctx.db.get(page.workspaceId);
  const personal = await readPersonalWorkspace(ctx, userId);
  return personal?.isPersonal ? personal : null;
}

/** Is `doc` part of `ws` as `userId` sees it? Stricter than
 *  `rowInActiveWorkspace`, which would place a guest's own unstamped rows in a
 *  personal workspace they were invited to. */
export function inScope(doc: Scoped, ws: Doc<"workspaces">, userId: Id<"users">): boolean {
  if (doc.workspaceId) return doc.workspaceId === ws._id;
  return ws.isPersonal === true && (ws.ownerId ?? ws.userId) === userId && doc.userId === userId;
}

/** What a scoped reply says about the workspace it covered. */
export const workspaceLabel = (ws: Doc<"workspaces"> | null) =>
  ws ? { workspaceId: ws._id, name: ws.name } : null;

/** Are two docs read by exactly the same people? Used before anything from one
 *  is written into the other. Equal stamps, or both unstamped and the caller's.
 *  An unstamped doc also matches the caller's personal workspace, but only while
 *  nobody else is in it: guests there cannot see unstamped docs. */
export async function sameAudience(ctx: Ctx, userId: Id<"users">, a: Scoped, b: Scoped): Promise<boolean> {
  if (a.workspaceId && b.workspaceId) return a.workspaceId === b.workspaceId;
  const bare = [a, b].filter((d) => !d.workspaceId);
  if (bare.some((d) => d.userId !== userId)) return false;
  const stamp = a.workspaceId ?? b.workspaceId;
  if (!stamp) return true;
  const personal = await readPersonalWorkspace(ctx as QueryCtx, userId);
  if (!personal?.isPersonal || personal._id !== stamp) return false;
  const members = await ctx.db
    .query("workspaceMembers")
    .withIndex("by_workspace", (q) => q.eq("workspaceId", stamp))
    .take(2);
  return members.length === 1 && members[0].userId === userId;
}

/** The link between a row and its database has to hold from both ends, since a
 *  teammate can write either one: `rowIds` through `databases.update`, and
 *  `rowOfDatabaseId` on a page they create. A row in the database's own scope
 *  needs only its own claim, because copies are not added to `rowIds`. */
export function isRowOf(row: Doc<"pages">, db: Doc<"databases">): boolean {
  if (row.rowOfDatabaseId !== db._id) return false;
  const sameScope = row.workspaceId === db.workspaceId && (!!row.workspaceId || row.userId === db.userId);
  return sameScope || db.rowIds.includes(row._id);
}
