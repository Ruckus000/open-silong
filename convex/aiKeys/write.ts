/** Mutations called by the BYOK key actions. Split out because Convex
 *  actions cannot call `ctx.db.*` directly — they must hop through
 *  a mutation. Authz lives HERE (superadmin-and-member check for shared
 *  keys; owner-only for edits/deletes). */

import { v } from "convex/values";
// wrathnote: P3 — insertNew/upsertExisting are internal (only save.ts calls them).
import { internalMutation, mutation, type MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { getAuthUserId } from "@convex-dev/auth/server";
// wrathnote: P3 — shared-key writes are gated on the instance superadmin role.
import { ensureUserProfile } from "../_shared/auth";

const providerValidator = v.union(
  v.literal("openai"), v.literal("anthropic"), v.literal("google"),
  v.literal("openrouter"), v.literal("custom"),
);

const modelValidator = v.object({
  id: v.string(),
  label: v.string(),
  enabled: v.boolean(),
});

async function assertCanWriteWorkspaceKey(
  ctx: MutationCtx,
  userId: Id<"users">,
  workspaceId: Id<"workspaces">,
): Promise<void> {
  // A shared key is used by every member without a key of their own, so
  // its writer decides where their prompts go. Members can USE (resolver
  // does NOT gate read); only a superadmin who is also the workspace
  // owner or a non-viewer member manages.
  const ws = await ctx.db.get(workspaceId);
  if (!ws) throw new Error("Workspace not found");
  // wrathnote: P3 — owner no longer returns early; the superadmin check below applies to everyone.
  if (ws.ownerId !== userId && ws.userId !== userId) {
    const member = await ctx.db
      .query("workspaceMembers")
      .withIndex("by_user_workspace", (q) =>
        q.eq("userId", userId).eq("workspaceId", workspaceId))
      .first();
    if (!member) throw new Error("Not a member of this workspace");
    // workspaceMembers.role union is owner | editor | viewer. Viewers
    // cannot manage shared keys.
    if (member.role === "viewer") {
      throw new Error("Workspace editor or owner required to manage shared AI keys");
    }
  }
  // wrathnote: P3 — membership alone is not enough: only the instance superadmin manages shared keys.
  const profile = await ensureUserProfile(ctx, userId);
  if (profile.role !== "superadmin") {
    throw new Error("Only the instance superadmin can manage shared AI keys");
  }
}

// wrathnote: P3 — a shared key with a custom endpoint would send every teammate's prompts there.
function assertNoSharedEndpoint(endpoint: string | undefined): void {
  if (endpoint?.trim()) throw new Error("Shared AI keys cannot set a custom endpoint");
}

// wrathnote: P3 — internal so no client can call it directly and skip `save`.
export const insertNew = internalMutation({
  args: {
    ownerUserId: v.id("users"),
    scope: v.union(v.literal("personal"), v.literal("workspace")),
    workspaceId: v.optional(v.id("workspaces")),
    provider: providerValidator,
    label: v.optional(v.string()),
    encryptedKey: v.string(),
    last4: v.string(),
    endpoint: v.optional(v.string()),
    enabledModels: v.array(modelValidator),
    preferOwn: v.boolean(),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    // wrathnote: P3 — auth propagates from the calling `save` action, so this still binds.
    const me = await getAuthUserId(ctx);
    if (!me || me !== args.ownerUserId) throw new Error("Auth mismatch");
    if (args.scope === "workspace") {
      if (!args.workspaceId) throw new Error("workspaceId required");
      assertNoSharedEndpoint(args.endpoint); // wrathnote: P3 — no shared endpoints
      await assertCanWriteWorkspaceKey(ctx, me, args.workspaceId);
    }
    return await ctx.db.insert("aiUserKeys", {
      ownerUserId: args.ownerUserId,
      scope: args.scope,
      workspaceId: args.workspaceId,
      provider: args.provider,
      label: args.label,
      encryptedKey: args.encryptedKey,
      last4: args.last4,
      endpoint: args.endpoint,
      enabledModels: args.enabledModels,
      preferOwn: args.preferOwn,
      createdAt: args.now,
      updatedAt: args.now,
    });
  },
});

// wrathnote: P3 — internal so no client can call it directly and skip `save`.
export const upsertExisting = internalMutation({
  args: {
    id: v.id("aiUserKeys"),
    encryptedKey: v.string(),
    last4: v.string(),
    endpoint: v.optional(v.string()),
    label: v.optional(v.string()),
    enabledModels: v.array(modelValidator),
    preferOwn: v.boolean(),
    scope: v.union(v.literal("personal"), v.literal("workspace")),
    workspaceId: v.optional(v.id("workspaces")),
    provider: providerValidator,
    userId: v.id("users"),
    now: v.number(),
  },
  handler: async (ctx, args) => {
    const me = await getAuthUserId(ctx);
    if (!me || me !== args.userId) throw new Error("Auth mismatch");
    const row = await ctx.db.get(args.id);
    if (!row) throw new Error("Key not found");
    if (row.ownerUserId !== me) throw new Error("Not your key");
    if (args.scope === "workspace") {
      if (!args.workspaceId) throw new Error("workspaceId required");
      assertNoSharedEndpoint(args.endpoint); // wrathnote: P3 — no shared endpoints
      await assertCanWriteWorkspaceKey(ctx, me, args.workspaceId);
    }
    await ctx.db.patch(args.id, {
      encryptedKey: args.encryptedKey,
      last4: args.last4,
      endpoint: args.endpoint,
      label: args.label,
      enabledModels: args.enabledModels,
      preferOwn: args.preferOwn,
      scope: args.scope,
      workspaceId: args.workspaceId,
      provider: args.provider,
      validatedAt: undefined,
      validatedError: undefined,
      updatedAt: args.now,
    });
  },
});

export const remove = mutation({
  args: { id: v.id("aiUserKeys") },
  handler: async (ctx, args) => {
    const me = await getAuthUserId(ctx);
    if (!me) throw new Error("Not signed in");
    const row = await ctx.db.get(args.id);
    if (!row) return;
    if (row.ownerUserId !== me) throw new Error("Not your key");
    await ctx.db.delete(args.id);
  },
});

export const setPreferOwn = mutation({
  args: { id: v.id("aiUserKeys"), preferOwn: v.boolean() },
  handler: async (ctx, args) => {
    const me = await getAuthUserId(ctx);
    if (!me) throw new Error("Not signed in");
    const row = await ctx.db.get(args.id);
    if (!row) throw new Error("Key not found");
    if (row.ownerUserId !== me) throw new Error("Not your key");
    await ctx.db.patch(args.id, { preferOwn: args.preferOwn, updatedAt: Date.now() });
  },
});

