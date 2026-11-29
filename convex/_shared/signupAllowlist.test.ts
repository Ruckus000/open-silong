// @vitest-environment node
// wrathnote: tests for the sign-up allowlist gate (patch P1).
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import { assertEmailAllowed, parseAllowlist } from "./signupAllowlist";

const ENV = "WRATHNOTE_ALLOWED_EMAILS";
const original = process.env[ENV];

// The `undefined` case falls back to process.env, so keep it unset here.
beforeEach(() => {
  delete process.env[ENV];
});
afterEach(() => {
  if (original === undefined) delete process.env[ENV];
  else process.env[ENV] = original;
});

describe("parseAllowlist", () => {
  it("normalizes entries and drops blanks", () => {
    expect([...parseAllowlist(" Owner@Gmail.com, mate@team.io ,")]).toEqual([
      "owner@gmail.com",
      "mate@team.io",
    ]);
    expect(parseAllowlist(undefined).size).toBe(0);
  });
});

describe("assertEmailAllowed", () => {
  const list = " Owner@Gmail.com, mate@team.io ,";
  it("allows a listed, verified email, case- and space-insensitively", () => {
    expect(assertEmailAllowed("owner@gmail.com", true, list)).toBe("owner@gmail.com");
    expect(assertEmailAllowed(" MATE@team.io ", true, list)).toBe("mate@team.io");
  });
  it("refuses an unlisted email", () => {
    expect(() => assertEmailAllowed("stranger@x.com", true, list)).toThrow(/isn't invited to WrathNote/);
  });
  it("fails closed when the list is empty or unset", () => {
    expect(() => assertEmailAllowed("owner@gmail.com", true, "")).toThrow();
    expect(() => assertEmailAllowed("owner@gmail.com", true, undefined)).toThrow();
  });
  it("never lets an empty email through a trailing comma", () => {
    expect(() => assertEmailAllowed("", true, list)).toThrow();
    expect(() => assertEmailAllowed(undefined, true, list)).toThrow();
  });
  it("refuses unverified Google emails", () => {
    for (const v of [false, undefined, "false", null]) {
      expect(() => assertEmailAllowed("owner@gmail.com", v, list)).toThrow();
    }
    expect(assertEmailAllowed("owner@gmail.com", "true", list)).toBe("owner@gmail.com");
  });
});

// wrathnote: P1 guard — capture the config convex/auth.ts hands to convexAuth,
// so an upstream merge that adds a provider or drops the allowlist check fails.
const captured = vi.hoisted(() => ({ config: undefined as unknown }));
vi.mock("@convex-dev/auth/server", () => ({
  convexAuth: (config: unknown) => {
    captured.config = config;
    return { auth: {}, signIn: {}, signOut: {}, store: {}, isAuthenticated: {} };
  },
}));

type GoogleProvider = {
  id: string;
  // @auth/core/providers/google.js returns { id, ..., options } — the profile
  // callback we pass lands on `options.profile`.
  options: { profile: (p: Record<string, unknown>) => Record<string, unknown> };
};

describe("convex/auth.ts provider config", () => {
  async function providers() {
    await import("../auth");
    return (captured.config as { providers: GoogleProvider[] }).providers;
  }

  it("registers exactly one provider, and it is Google", async () => {
    const list = await providers();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("google");
    expect(typeof list[0].options.profile).toBe("function");
  });

  it("Google profile() refuses an email that is not on the allowlist", async () => {
    process.env[ENV] = "owner@example.com";
    const [google] = await providers();
    expect(() =>
      google.options.profile({ sub: "1", email: "x@y.z", email_verified: true }),
    ).toThrow(/isn't invited/);
  });

  it("Google profile() accepts an allowlisted, verified email", async () => {
    process.env[ENV] = "x@y.z";
    const [google] = await providers();
    expect(google.options.profile({ sub: "1", email: "x@y.z", email_verified: true })).toMatchObject({
      id: "1",
      email: "x@y.z",
    });
  });
});

// Guards upstream syncs: a merge that re-adds these providers reopens sign-up.
test("convex/auth.ts registers no Password or Anonymous provider", () => {
  const src = fs.readFileSync(fileURLToPath(new URL("../auth.ts", import.meta.url)), "utf8");
  expect(src).not.toMatch(/providers\/(Password|Anonymous)/);
});
