import { convexAuth } from "@convex-dev/auth/server";
import Google from "@auth/core/providers/google";
// wrathnote: allowlist gate for every Google sign-in (patch P1).
import { assertEmailAllowed } from "./_shared/signupAllowlist";

// wrathnote: Google is the only provider (patch P1). The Password and
// Anonymous providers are removed so nobody can create an account outside
// WRATHNOTE_ALLOWED_EMAILS. Google's profile() runs on every OAuth callback,
// before @convex-dev/auth creates or links the user; a throw aborts the
// sign-in. Registered unconditionally: this instance is Google-only.
export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [
    Google({
      profile(p) {
        const email = assertEmailAllowed(p.email, p.email_verified);
        return { id: p.sub, email, name: p.name, image: p.picture };
      },
    }),
  ],
});
