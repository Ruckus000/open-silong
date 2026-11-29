import { mutation } from "../_generated/server";
import { v } from "convex/values";
// wrathnote: P3 — global AI settings are superadmin-only (ensureUserProfile role check).
import { ensureUserProfile, requireAdmin, requireAuth } from "../_shared/auth";
import { AI_PROVIDERS } from "../_shared/aiProviders";
import { encryptApiKey } from "../_shared/aiCrypto";
import type { MutationCtx } from "../_generated/server";

// wrathnote: P3 — the global row's baseUrl + key serve every non-BYOK user, so
// only the instance superadmin (not any `admin`) may set or clear it.
async function requireSuperadmin(ctx: MutationCtx) {
  const userId = await requireAuth(ctx);
  if ((await ensureUserProfile(ctx, userId)).role !== "superadmin") {
    throw new Error("Only the instance superadmin can change global AI settings");
  }
  return userId;
}

/** Admin — upsert the singleton global AI config row. When `apiKey` is
 *  empty the existing key is preserved (so admin can update model/provider
 *  without re-pasting the secret). When `enabled === true`, a key is
 *  required (either pre-existing or newly supplied). */
export const setGlobalAISettings = mutation({
  args: {
    provider: v.string(),
    model: v.string(),
    apiKey: v.string(),
    baseUrl: v.optional(v.string()),
    enabled: v.boolean(),
  },
  handler: async (ctx, args) => {
    const adminId = await requireSuperadmin(ctx); // wrathnote: P3 — superadmin-only

    const spec = AI_PROVIDERS[args.provider];
    if (!spec) throw new Error(`Unknown provider: ${args.provider}`);

    const model = args.model.trim();
    if (!model) throw new Error("Model is required");

    const rawKey = args.apiKey.trim();
    const baseUrl = args.baseUrl?.trim() || undefined;
    if (args.provider === "custom" && !baseUrl) {
      throw new Error("Custom provider requires a Base URL");
    }

    const existing = await ctx.db.query("globalAISettings").first();
    // New key supplied → encrypt before write. Blank input preserves the
    // existing stored value (encrypted or legacy plaintext — either is
    // fine, decryptApiKey passes plaintext through).
    const apiKey = rawKey
      ? await encryptApiKey(rawKey)
      : (existing?.apiKey || "");
    if (args.enabled && !apiKey) {
      throw new Error("API key is required when enabling global AI");
    }

    const patch = {
      provider: args.provider,
      model,
      apiKey,
      baseUrl,
      enabled: args.enabled,
      updatedBy: adminId,
      updatedAt: Date.now(),
    };

    if (existing) {
      await ctx.db.patch(existing._id, patch);
      return existing._id;
    }
    return await ctx.db.insert("globalAISettings", patch);
  },
});

/** Admin — clear the global config row. After this the resolver falls
 *  back to the env var (`OPENROUTER_API_KEY`). */
export const clearGlobalAISettings = mutation({
  args: {},
  handler: async (ctx) => {
    await requireSuperadmin(ctx); // wrathnote: P3 — superadmin-only
    const existing = await ctx.db.query("globalAISettings").first();
    if (existing) await ctx.db.delete(existing._id);
  },
});

/** Admin — assign a user (by email) a specific model. Inherits provider +
 *  apiKey from `globalAISettings`. Singleton-per-user (one row per
 *  userId). Used to route premium users to a beefier model on the shared
 *  key. */
export const setUserAIModelOverride = mutation({
  args: { email: v.string(), model: v.string() },
  handler: async (ctx, args) => {
    const adminId = await requireAdmin(ctx);

    const email = args.email.trim().toLowerCase();
    if (!email) throw new Error("Email is required");
    const model = args.model.trim();
    if (!model) throw new Error("Model is required");

    // @convex-dev/auth's users table ships an "email" index — use it
    // instead of a full-table .filter() scan (was O(all users)).
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", email))
      .first();
    if (!user) throw new Error(`No user with email ${email}`);

    const existing = await ctx.db
      .query("aiUserModelOverrides")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .first();

    const patch = {
      userId: user._id,
      model,
      setBy: adminId,
      updatedAt: Date.now(),
      emailAtAssign: (user.email as string | undefined) ?? email,
      nameAtAssign: (user.name as string | undefined) ?? undefined,
    };

    if (existing) {
      await ctx.db.patch(existing._id, patch);
    } else {
      await ctx.db.insert("aiUserModelOverrides", patch);
    }
    return { userId: user._id, email };
  },
});

/** Admin — remove a single per-user override. */
export const clearUserAIModelOverride = mutation({
  args: { userId: v.id("users") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const existing = await ctx.db
      .query("aiUserModelOverrides")
      .withIndex("by_user", (q) => q.eq("userId", args.userId))
      .first();
    if (existing) await ctx.db.delete(existing._id);
  },
});
