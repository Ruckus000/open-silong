// wrathnote: sign-up allowlist gate (patch P1). Only emails listed in
// WRATHNOTE_ALLOWED_EMAILS, and verified by Google, may sign in or create an
// account. An empty or unset list refuses everyone (fails closed).
import { ConvexError } from "convex/values";

export const NOT_INVITED_MESSAGE =
  "This Google account isn't invited to WrathNote. Ask the owner to add you.";

function normalize(email: string): string {
  return email.trim().toLowerCase();
}

/** Comma-separated list -> set of trimmed, lower-cased emails (blanks dropped). */
export function parseAllowlist(raw: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const part of (raw ?? "").split(",")) {
    const email = normalize(part);
    if (email) out.add(email);
  }
  return out;
}

/** Returns the normalized email, or throws the refusal copy. */
export function assertEmailAllowed(
  email: string | null | undefined,
  emailVerified: unknown,
  raw: string | undefined = process.env.WRATHNOTE_ALLOWED_EMAILS,
): string {
  const normalized = typeof email === "string" ? normalize(email) : "";
  const verified = emailVerified === true || emailVerified === "true";
  if (!normalized || !verified || !parseAllowlist(raw).has(normalized)) {
    throw new ConvexError(NOT_INVITED_MESSAGE);
  }
  return normalized;
}
