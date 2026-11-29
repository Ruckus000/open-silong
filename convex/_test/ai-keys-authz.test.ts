// @vitest-environment edge-runtime
//
// wrathnote: P3 — AI key hardening. A workspace-scoped ("shared") AI key is
// used by every teammate who has no key of their own, so whoever writes it
// decides where everyone's prompts and private page content are sent. These
// cases pin: only the instance superadmin (who is also a member) may write a
// shared key, a shared key may not point at a custom endpoint, the write
// mutations are internal-only (no client can bypass `save`), and keys are
// stored encrypted.
import { afterEach, beforeEach, expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { insertNew, upsertExisting } from "../aiKeys/write";
import { testCtx, seedUser } from "../testHarness.test";

type Ctx = ReturnType<typeof testCtx>;
type User = Awaited<ReturnType<typeof seedUser>>;

const ENV = "AI_KEY_ENCRYPTION_SECRET";
const original = process.env[ENV];

beforeEach(() => {
  process.env[ENV] = "0123456789abcdef0123456789abcdef"; // 32 chars
});

afterEach(() => {
  if (original === undefined) delete process.env[ENV];
  else process.env[ENV] = original;
});

/** Owner of a fresh non-personal workspace, made active (same pattern as
 *  authz-workspaces.test.ts). */
async function seedOwnedWorkspace(t: Ctx) {
  const owner = await seedUser(t, { email: "owner@example.com" });
  const workspaceId = await owner.asUser.mutation(api.workspaces.create, { name: "Team" });
  await owner.asUser.mutation(api.workspaces.setActive, { workspaceId });
  return { owner, workspaceId };
}

async function joinWorkspace(
  owner: User,
  workspaceId: Id<"workspaces">,
  member: User,
  role: "editor" | "viewer",
) {
  const { code } = await owner.asUser.mutation(api.invites.create, { workspaceId, role });
  await member.asUser.mutation(api.invites.accept, { code });
}

/** Insert or patch the user's profile to superadmin. `ensureUserProfile`
 *  never demotes, so this survives the write mutation's own call. */
async function makeSuperadmin(t: Ctx, userId: Id<"users">) {
  await t.run(async (ctx) => {
    const existing = await ctx.db
      .query("userProfiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (existing) await ctx.db.patch(existing._id, { role: "superadmin" });
    else await ctx.db.insert("userProfiles", { userId, role: "superadmin", createdAt: Date.now() });
  });
}

const keyCount = (t: Ctx) => t.run(async (ctx) => (await ctx.db.query("aiUserKeys").collect()).length);

const sharedKeyArgs = (workspaceId: Id<"workspaces">) => ({
  scope: "workspace" as const,
  workspaceId,
  provider: "openrouter" as const,
  plaintextKey: "sk-test-1234",
  enabledModels: [],
  preferOwn: false,
});

test("workspace owner who is not superadmin cannot add a shared key", async () => {
  const t = testCtx();
  const { owner, workspaceId } = await seedOwnedWorkspace(t);
  await expect(owner.asUser.action(api.aiKeys.save.save, sharedKeyArgs(workspaceId))).rejects.toThrow(
    /superadmin/i,
  );
  expect(await keyCount(t)).toBe(0);
});

test("superadmin member can add a shared key, stored encrypted", async () => {
  const t = testCtx();
  const { owner, workspaceId } = await seedOwnedWorkspace(t);
  const admin = await seedUser(t, { email: "admin@example.com" });
  await joinWorkspace(owner, workspaceId, admin, "editor");
  await makeSuperadmin(t, admin.userId);

  const { id } = await admin.asUser.action(api.aiKeys.save.save, sharedKeyArgs(workspaceId));
  const row = await t.run(async (ctx) => ctx.db.get(id));
  expect(row?.scope).toBe("workspace");
  expect(row?.encryptedKey.startsWith("enc:v1:")).toBe(true);
  expect(row?.encryptedKey).not.toContain("sk-test-1234");
});

test("superadmin who is not a member cannot add a shared key", async () => {
  const t = testCtx();
  const { workspaceId } = await seedOwnedWorkspace(t);
  const outsider = await seedUser(t, { email: "outsider@example.com" });
  await makeSuperadmin(t, outsider.userId);

  await expect(
    outsider.asUser.action(api.aiKeys.save.save, sharedKeyArgs(workspaceId)),
  ).rejects.toThrow(/not a member/i);
  expect(await keyCount(t)).toBe(0);
});

test("shared key with an endpoint is rejected", async () => {
  const t = testCtx();
  const { owner, workspaceId } = await seedOwnedWorkspace(t);
  const admin = await seedUser(t, { email: "admin@example.com" });
  await joinWorkspace(owner, workspaceId, admin, "editor");
  await makeSuperadmin(t, admin.userId);

  await expect(
    admin.asUser.action(api.aiKeys.save.save, {
      ...sharedKeyArgs(workspaceId),
      endpoint: "https://other.example/v1",
    }),
  ).rejects.toThrow(/endpoint/i);
  expect(await keyCount(t)).toBe(0);
});

test("personal key may still set an endpoint", async () => {
  const t = testCtx();
  const me = await seedUser(t, { email: "me@example.com" });
  const { id } = await me.asUser.action(api.aiKeys.save.save, {
    scope: "personal",
    provider: "openrouter",
    plaintextKey: "sk-test-1234",
    endpoint: "https://my-proxy.example/v1",
    enabledModels: [],
    preferOwn: false,
  });
  const row = await t.run(async (ctx) => ctx.db.get(id));
  expect(row?.endpoint).toBe("https://my-proxy.example/v1");
});

// wrathnote: P3 — the edit path (`save` with an `id` -> upsertExisting) enforces
// the same rules as the create path.
test("editing own personal key into a shared key is rejected for a non-superadmin", async () => {
  const t = testCtx();
  const { owner, workspaceId } = await seedOwnedWorkspace(t);
  const { id } = await owner.asUser.action(api.aiKeys.save.save, {
    scope: "personal",
    provider: "openrouter",
    plaintextKey: "sk-test-1234",
    enabledModels: [],
    preferOwn: false,
  });
  const before = await t.run(async (ctx) => ctx.db.get(id));

  await expect(
    owner.asUser.action(api.aiKeys.save.save, { id, ...sharedKeyArgs(workspaceId) }),
  ).rejects.toThrow(/superadmin/i);
  expect(await t.run(async (ctx) => ctx.db.get(id))).toEqual(before);
});

test("editing a superadmin's shared key to add an endpoint is rejected", async () => {
  const t = testCtx();
  const { owner, workspaceId } = await seedOwnedWorkspace(t);
  const admin = await seedUser(t, { email: "admin@example.com" });
  await joinWorkspace(owner, workspaceId, admin, "editor");
  await makeSuperadmin(t, admin.userId);
  const { id } = await admin.asUser.action(api.aiKeys.save.save, sharedKeyArgs(workspaceId));
  const before = await t.run(async (ctx) => ctx.db.get(id));

  await expect(
    admin.asUser.action(api.aiKeys.save.save, {
      id,
      ...sharedKeyArgs(workspaceId),
      endpoint: "https://elsewhere.example/v1",
    }),
  ).rejects.toThrow(/endpoint/i);
  const after = await t.run(async (ctx) => ctx.db.get(id));
  expect(after).toEqual(before);
  expect(after?.endpoint).toBeUndefined();
});

test("write mutations are not client-callable", () => {
  // Convex sets `isInternal = true` on internalMutation registrations
  // (node_modules/convex/dist/esm/server/impl/registration_impl.js).
  expect((insertNew as { isInternal?: boolean }).isInternal).toBe(true);
  expect((upsertExisting as { isInternal?: boolean }).isInternal).toBe(true);
});
