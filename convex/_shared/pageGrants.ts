/** Per-page grants authz surface (v1, flat — no cascade).
 *
 *  This module is the ONLY place the `pageGrants` table is consulted for
 *  authorization, so an editor-grant's total power stays small + grep-able:
 *    - READ  via `canReadPage`         → wired into `pages.getById`
 *    - WRITE via `requirePageWritable` → wired into the 9 CONTENT mutations
 *      in `pages.ts` (update + block ops).
 *
 *  Everything else (trash / permanentlyDelete / setPublic / share-slug /
 *  grant-management) keeps the grant-BLIND `requireWorkspaceAccess` gate,
 *  so a grantee can never reach those surfaces. Grant MANAGEMENT lives in
 *  `convex/pageGrants.ts`, also behind the grant-blind gate.
 */

import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { requireAuth } from "./auth";
import { COUNT_CAPS } from "./limits";

// wrathnote: user/MCP-facing messages translated to English (P5)
const FORBIDDEN = "Not authorized";
const NOT_FOUND = "Not found";

/** Does this grant give anything? Not when the grantee made it themself, nor
 *  when the page's workspace is deleted (its owner could not revoke it). */
// wrathnote: P13
export async function grantCounts(
  ctx: QueryCtx | MutationCtx,
  grant: Doc<"pageGrants">,
  page: Doc<"pages">,
): Promise<boolean> {
  if (grant.grantedBy === grant.userId) return false;
  return !page.workspaceId || (await ctx.db.get(page.workspaceId)) !== null;
}

/** O(1) grant probe via `by_page_user`. Returns the grant row or null. */
export async function readPageGrant(
  ctx: QueryCtx | MutationCtx,
  page: Doc<"pages">, // wrathnote: was the id; grantCounts needs the page (P13)
  userId: Id<"users">,
): Promise<Doc<"pageGrants"> | null> {
  const grant = await ctx.db
    .query("pageGrants")
    .withIndex("by_page_user", (q) => q.eq("pageId", page._id).eq("userId", userId))
    .unique();
  return grant && (await grantCounts(ctx, grant, page)) ? grant : null;
}

/** Read authorization for a page. True when the viewer is a member of the
 *  page's workspace, the creator of a page that has no workspace, OR holds
 *  ANY grant (viewer|editor).
 *  Never throws — mirrors `getById`'s null-on-deny contract. */
export async function canReadPage(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
  doc: Doc<"pages">,
): Promise<boolean> {
  // wrathnote: creator access covers unstamped rows only. In a workspace the
  // creator reads as a member, and stops when they leave it (P13)
  if (!doc.workspaceId && doc.userId === userId) return true;
  if (doc.workspaceId) {
    const m = await ctx.db
      .query("workspaceMembers")
      .withIndex("by_user_workspace", (q) =>
        q.eq("userId", userId).eq("workspaceId", doc.workspaceId!),
      )
      .unique();
    if (m) return true;
  }
  const grant = await readPageGrant(ctx, doc, userId);
  return !!grant;
}

/** Does the viewer pass the content-write rule below? Never throws. */
// wrathnote: split out of requirePageWritable so comment moderation shares it (P13)
export async function canWritePage(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
  doc: Doc<"pages">,
): Promise<boolean> {
  if (doc.workspaceId) {
    const m = await ctx.db
      .query("workspaceMembers")
      .withIndex("by_user_workspace", (q) =>
        q.eq("userId", userId).eq("workspaceId", doc.workspaceId!),
      )
      .unique();
    if (m && m.role !== "viewer") return true;
  } else if (doc.userId === userId) {
    return true;
  }
  const grant = await readPageGrant(ctx, doc, userId);
  return grant?.role === "editor";
}

/** Write gate for page CONTENT edits. Returns `{ userId, doc }` — a drop-in
 *  for the `{ userId, doc: page }` and `{ doc: page }` destructures at the 9
 *  content mutations. Passes when the viewer is a workspace-WRITABLE member
 *  (role !== "viewer"), a legacy owner (no workspaceId && doc.userId ===
 *  userId), OR holds an EDITOR grant.
 *
 *  On deny it distinguishes forbidden-vs-hidden the same way the workspace
 *  gate does: FORBIDDEN when the viewer can at least READ the page (viewer
 *  member / viewer grant), else NOT_FOUND (never leak existence). */
export async function requirePageWritable(
  ctx: MutationCtx,
  pageId: Id<"pages">,
): Promise<{ userId: Id<"users">; doc: Doc<"pages"> }> {
  const userId = await requireAuth(ctx);
  const doc = await ctx.db.get(pageId);
  if (!doc) throw new Error(NOT_FOUND);

  if (await canWritePage(ctx, userId, doc)) return { userId, doc };
  if (await canReadPage(ctx, userId, doc)) throw new Error(FORBIDDEN);
  throw new Error(NOT_FOUND);
}

/** Delete the grants `userId` holds on pages of `workspaceId`, one batch per
 *  transaction. Returns the cursor to continue from, or null when done. */
// wrathnote: called when they leave it; nothing else ends those grants (P13)
export async function deletePageGrantsInWorkspace(
  ctx: MutationCtx,
  userId: Id<"users">,
  workspaceId: Id<"workspaces">,
  cursor: string | null,
): Promise<string | null> {
  const res = await ctx.db
    .query("pageGrants")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .paginate({ cursor, numItems: COUNT_CAPS.pageGrantsScan });
  for (const g of res.page) {
    const page = await ctx.db.get(g.pageId);
    if (page?.workspaceId === workspaceId) await ctx.db.delete(g._id);
  }
  return res.isDone ? null : res.continueCursor;
}

/** Best-effort delete of every grant on a page — called from
 *  `pages.permanentlyDelete` for orphan hygiene. Bounded by
 *  `COUNT_CAPS.pageGrantsScan`; `sharedWithMe` already filters missing
 *  pages, so a leftover row is harmless — this just keeps the table small. */
export async function deletePageGrantsForPage(
  ctx: MutationCtx,
  pageId: Id<"pages">,
): Promise<void> {
  const rows = await ctx.db
    .query("pageGrants")
    .withIndex("by_page", (q) => q.eq("pageId", pageId))
    .take(COUNT_CAPS.pageGrantsScan);
  for (const r of rows) await ctx.db.delete(r._id);
}
