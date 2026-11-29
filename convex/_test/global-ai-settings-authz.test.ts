// @vitest-environment edge-runtime
//
// wrathnote: P3 — global AI settings are superadmin-only. The global row's
// baseUrl and key serve every user without a key of their own, so only the
// instance superadmin may set or clear it; an `admin` may not.
import { afterEach, beforeEach, expect, test } from "vitest";
import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { testCtx, seedUser } from "../testHarness.test";

type Ctx = ReturnType<typeof testCtx>;

const ENV = "AI_KEY_ENCRYPTION_SECRET";
const original = process.env[ENV];

beforeEach(() => {
  process.env[ENV] = "0123456789abcdef0123456789abcdef"; // 32 chars
});

afterEach(() => {
  if (original === undefined) delete process.env[ENV];
  else process.env[ENV] = original;
});

async function setRole(t: Ctx, userId: Id<"users">, role: "admin" | "superadmin") {
  await t.run(async (ctx) => {
    await ctx.db.insert("userProfiles", { userId, role, createdAt: Date.now() });
  });
}

const settingsArgs = {
  provider: "openrouter",
  model: "openai/gpt-4o-mini",
  apiKey: "sk-test-1234",
  enabled: true,
};

const readRow = (t: Ctx) => t.run(async (ctx) => ctx.db.query("globalAISettings").first());

test("superadmin can set global AI settings", async () => {
  const t = testCtx();
  const boss = await seedUser(t, { email: "boss@example.com" });
  await setRole(t, boss.userId, "superadmin");

  await boss.asUser.mutation(api.ai.mutations.setGlobalAISettings, settingsArgs);
  const row = await readRow(t);
  expect(row?.model).toBe("openai/gpt-4o-mini");
  expect(row?.apiKey.startsWith("enc:v1:")).toBe(true);
});

test("admin cannot change global AI settings; stored row unchanged", async () => {
  const t = testCtx();
  const boss = await seedUser(t, { email: "boss@example.com" });
  await setRole(t, boss.userId, "superadmin");
  await boss.asUser.mutation(api.ai.mutations.setGlobalAISettings, settingsArgs);
  const before = await readRow(t);

  const admin = await seedUser(t, { email: "admin@example.com" });
  await setRole(t, admin.userId, "admin");
  await expect(
    admin.asUser.mutation(api.ai.mutations.setGlobalAISettings, {
      ...settingsArgs,
      provider: "custom",
      apiKey: "",
      baseUrl: "https://other.example/v1",
    }),
  ).rejects.toThrow(/Only the instance superadmin can change global AI settings/);
  await expect(
    admin.asUser.mutation(api.ai.mutations.clearGlobalAISettings, {}),
  ).rejects.toThrow(/Only the instance superadmin can change global AI settings/);

  expect(await readRow(t)).toEqual(before);
});

test("admin cannot create global AI settings when none exist", async () => {
  const t = testCtx();
  const admin = await seedUser(t, { email: "admin@example.com" });
  await setRole(t, admin.userId, "admin");
  await expect(
    admin.asUser.mutation(api.ai.mutations.setGlobalAISettings, settingsArgs),
  ).rejects.toThrow(/superadmin/);
  expect(await readRow(t)).toBeNull();
});

test("superadmin can clear global AI settings", async () => {
  const t = testCtx();
  const boss = await seedUser(t, { email: "boss@example.com" });
  await setRole(t, boss.userId, "superadmin");
  await boss.asUser.mutation(api.ai.mutations.setGlobalAISettings, settingsArgs);
  await boss.asUser.mutation(api.ai.mutations.clearGlobalAISettings, {});
  expect(await readRow(t)).toBeNull();
});
