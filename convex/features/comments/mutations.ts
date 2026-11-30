import { mutation } from "../../_generated/server";
import type { MutationCtx } from "../../_generated/server";
import { v } from "convex/values";
import { requireAuth, requireOwned } from "../../_shared/auth";
import { canReadPage, canWritePage } from "../../_shared/pageGrants"; // wrathnote: P13
import { rateLimit } from "../../_shared/rateLimit";
import { CHAR_CAPS, RATE_LIMITS } from "../../_shared/limits";
import { Id } from "../../_generated/dataModel";

export const create = mutation({
  args: {
    pageId: v.id("pages"),
    blockId: v.optional(v.string()),
    text: v.string(),
    authorName: v.string(),
    authorIcon: v.string(),
  },
  handler: async (ctx, args) => {
    if (args.text.length > CHAR_CAPS.commentText) throw new Error("Comment too long");
    const { userId, doc: page } = await requireOwned(
      ctx,
      "pages",
      args.pageId as Id<"pages">,
    );
    await rateLimit(ctx, userId, RATE_LIMITS.commentsCreate);
    await rateLimit(ctx, userId, RATE_LIMITS.commentsCreateDay);
    const now = Date.now();
    return await ctx.db.insert("comments", {
      userId,
      // Inherit workspace scope from the parent page so per-workspace
      // listings (and future workspace-scoped exports) bucket cleanly.
      // Legacy pages without a workspaceId stamp leave this field unset
      // and are visible only via the rowInActiveWorkspace legacy passthrough.
      workspaceId: page.workspaceId,
      pageId: args.pageId,
      blockId: args.blockId,
      text: args.text,
      authorName: args.authorName,
      authorIcon: args.authorIcon,
      resolved: false,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const update = mutation({
  args: { id: v.string(), text: v.string() },
  handler: async (ctx, args) => {
    if (args.text.length > CHAR_CAPS.commentText) throw new Error("Comment too long");
    const userId = await requireAuth(ctx);
    const c = await loadComment(ctx, userId, args.id); // wrathnote: P13
    if (!c || c.userId !== userId) throw new Error("Not found");
    await ctx.db.patch(c._id, {
      text: args.text,
      updatedAt: Date.now(),
    });
  },
});

// wrathnote: the id is a client string and `db.get` accepts an id of ANY table,
// so it is normalized first. The caller must be able to read the page as it is
// today; an author keeps comments whose page is gone (P13)
async function loadComment(ctx: MutationCtx, userId: Id<"users">, id: string) {
  const commentId = ctx.db.normalizeId("comments", id);
  const c = commentId && (await ctx.db.get(commentId));
  if (!c) return null;
  const page = await ctx.db.get(c.pageId as Id<"pages">);
  return !page || (await canReadPage(ctx, userId, page)) ? c : null;
}

/** Allow when the actor is either the comment author OR the page owner.
 *  Page-owner moderation is what closes the public-write audit gap. */
async function loadAndAuthorize(
  ctx: MutationCtx,
  userId: Id<"users">,
  commentId: string,
) {
  const c = await loadComment(ctx, userId, commentId); // wrathnote: P13
  if (!c) return null;
  if (c.userId === userId) return c;
  const page = await ctx.db.get(c.pageId as Id<"pages">);
  // wrathnote: moderating others needs write access, not just read (P13)
  if (page && page.userId === userId && (await canWritePage(ctx, userId, page))) return c;
  return null;
}

export const resolve = mutation({
  args: { id: v.string(), resolved: v.boolean() },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    const c = await loadAndAuthorize(ctx, userId, args.id);
    if (!c) throw new Error("Not found");
    await ctx.db.patch(c._id, {
      resolved: args.resolved,
      updatedAt: Date.now(),
    });
  },
});

export const remove = mutation({
  args: { id: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireAuth(ctx);
    const c = await loadAndAuthorize(ctx, userId, args.id);
    if (!c) return;
    await ctx.db.delete(c._id);
  },
});
