# WrathNote: fork ledger

WrathNote is a private, Google-only team instance of
[rahmanef63/open-silong](https://github.com/rahmanef63/open-silong), carried as the fork
`Ruckus000/open-silong`. This file is the single place that records how the fork differs from
upstream, how to deploy it, and how to keep it in sync. Agents: read this first, then
`CLAUDE.local.md`.

Every divergence carries a `// wrathnote: <why>` comment at the edit site (`{/* wrathnote: ... */}`
in JSX), and each patch is its own commit. To list every edit site (this file, the agent rules and
local docs excluded):

```sh
git grep -n "wrathnote:" -- ':!WRATHNOTE.md' ':!CLAUDE.local.md' ':!docs'
```

Baseline (clean checkout of upstream `3a1b030`, 2026-11-28): `bun install --frozen-lockfile &&
bun run check:rules && bun run typecheck && bun run test` is green with **90 test files, 1197
tests passed, 1 skipped (1198 total)**. Upstream's own reported figure was 87 files / 1175 tests;
the actual numbers are the ones above. Tests run on vitest: use `bun run test`, never `bun test`.

Upstream: security fixes reported privately to the maintainer (status: draft, owner to send).

## Patch ledger

| # | Patch | Files | Status | Upstream |
|---|---|---|---|---|
| P1 | Sign-up allowlist, Google only. The Password and Anonymous providers are removed. Google `profile()` refuses emails not in `WRATHNOTE_ALLOWED_EMAILS` and unverified emails, and refuses everyone when the var is empty, so no account is created for a refused email. A behavioral test pins exactly one provider (Google) and the allowlist check. | `convex/auth.ts`, `convex/_shared/signupAllowlist.ts` + test | landed | reported privately |
| P2 | Hide the password form. `/auth` shows only "Continue with Google". | `app/(app)/auth/AuthForm.tsx` | landed | none |
| P3 | Shared AI keys: superadmin-only, no custom endpoint; key writes internal-only; encryption required; global AI settings superadmin-only. Concretely: only a superadmin who is a workspace member can create or edit a `scope:"workspace"` key; workspace keys can't set `endpoint`; `insertNew` / `upsertExisting` are `internalMutation`s called from `save.ts`; `encryptApiKey` throws when `AI_KEY_ENCRYPTION_SECRET` is missing or short; `setGlobalAISettings` / `clearGlobalAISettings` require the superadmin role (an `admin` is refused). | `convex/aiKeys/write.ts`, `convex/aiKeys/save.ts`, `convex/_shared/aiCrypto.ts` + test, `convex/ai/mutations.ts`, `convex/_test/ai-keys-authz.test.ts`, `convex/_test/global-ai-settings-authz.test.ts` | landed | reported privately |
| P4 | Rebrand "Silong" to "WrathNote" in user-visible strings and `public/` brand assets (same filenames and formats). Strings landed; artwork is still upstream's (see Open items). `public/manifest.webmanifest` is part of this patch but carries no marker, because JSON has no comments. | ~24 files, incl. `public/manifest.webmanifest`, `convex/_shared/seedWelcomeContent.ts` | landed (strings, incl. welcome seed); artwork planned | none |
| P5 | Fully English: every Indonesian user-facing string translated, and the tests that assert them updated. Gate literals are now "Not authorized" / "Not signed in" / "Not found". AI trigger phrases users type in Indonesian stay, marked `wrathnote: id-ok`. | 31 files + 8 tests, plus `frontend/shared/components/DemoRibbon.tsx` | landed | none |
| P6 | English-text merge gate: `scripts/wrathnote-check-english.mjs` (scans `.ts .tsx .js .jsx .mjs .cjs` under `app frontend convex scripts`; the `id-ok` marker counts only in comments), its vitest file, and `.github/workflows/wrathnote-english.yml`. Branch protection on `main` requires the checks `english` and `rules · typecheck · test · build`. | 3 files + GitHub setting | landed (branch protection: planned, needs owner OK) | none |
| P7 | Agent guardrails for this fork: this file and `CLAUDE.local.md`. | `WRATHNOTE.md`, `CLAUDE.local.md` | landed | none |
| P8 | Claude Code plugin + marketplace. This repo is a plugin marketplace (`/plugin marketplace add Ruckus000/open-silong`); the `wrathnote` plugin points Claude Code at the production `/mcp` endpoint and sends the user's `nsn_` script token (a sensitive plugin option, not stored in the repo) as a Bearer header. Bearer, because Claude can't use the OAuth flow: it allows ChatGPT redirect hosts only and has no dynamic client registration. Settings → MCP's Claude tab now points to script tokens and the plugin instead of a claude.ai OAuth connector that can't connect. The JSON files carry no marker (no comments in JSON); the marker is in the plugin README. | `.claude-plugin/marketplace.json`, `plugins/wrathnote/**`, `app/(app)/dashboard/(account)/settings/MCPSection.tsx` | landed | none |
| P9 | MCP select values. `databases_create*` stored options as `{id, value}` and rows as raw labels; the app renders `{id, name, color}` and matches by option id, so pills were blank and boards were empty. Options and values are now translated at the MCP boundary, unknown labels are refused, and `databases_set_schema` also adds/recolors options and repairs rows written before the fix. | `convex/mcp/selectValues.ts` + test, `convex/mcp/jsonrpc.ts`, `convex/mcp/internal.ts`, `convex/_test/mcp-select-values.test.ts` | landed | none |
| P10 | Board lanes. A board can split into lanes by a second select property (View options, "Lanes by"), e.g. Status columns with one lane per Owner. Board cards wrap titles, hide empty properties and the default page icon, and can show text properties. | `frontend/slices/databases/views/board/{BoardLanes.tsx,lanes.ts}` + test, `BoardCard.tsx`, `BoardView.tsx`, `view-options/cards.tsx`, `frontend/shared/types/domain.ts`, `databaseActions/{db,properties}.ts`, `database-json/lib/serialize/remap.ts` | landed | none |
| P11 | Pages that embed a database can be read. `databaseHostFor` lists every database a page embeds, but the page editor treated it as "legacy host page": it redirected to the database and rendered nothing, so the rest of the page was unreachable (and with a trashed database, the page title renamed the database). The redirect and full-page mode are removed from the editor and `useLegacyHostRedirect` is deleted. The marker itself stays; the Library uses it. On sync, keep the deletion. | `frontend/slices/editor/PageEditor.tsx` + test, `frontend/slices/editor/hooks/useLegacyHostRedirect.ts` (deleted) | landed | none |
| P12 | MCP authorizes by workspace membership, not row creator. Any member reads; owner and editor write; viewer gets "Not authorized"; everyone else "Not found". Rows with no `workspaceId` stay creator-only, and anything derived from them stays unstamped. Lists, search and graph reads cover one workspace (the active one, or the `workspaceId` passed) and name it; they used to span every workspace. New rows, copies, subpages, inline databases and grafted trees take their host's workspace. Rows are listed, updated or repaired only if row and database point at each other, so a planted `rowIds` or `rowOfDatabaseId` does nothing. Snapshot retention is per author, in `snapshots.create` too. Ids go through `normalizeId`, so an id from another table is refused. As strict as the app: comment resolve/delete is author or page creator, snapshots are page creator only. Page grants open nothing over MCP. | `convex/mcp/access.ts`, `convex/mcp/internal.ts`, `convex/mcp/jsonrpc.ts`, `convex/mcp/http.ts`, `convex/snapshots.ts`, `convex/_test/mcp-membership.test.ts`, `convex/_test/mcp-lifecycle.test.ts`, `docs/api/mcp.md` | landed | none |
| P13 | App functions authorize by workspace membership and take only content from clients. A database row is copied or cascade-deleted only if it names that database and is in its workspace. `databases.update` and `databases.addRow` keep whitelisted fields and drop the rest (blocks sent with a new row become its body, cleaned and indexed; a row imported from JSON starts private). A page's creator reads it, snapshots it, edits its wiki state and handles its comments only while a member (moderating others' comments needs write access); pages with no workspace stay creator-only, and page grants still work. Nobody grants themself a page (grants made that way earlier count for nothing), leaving a workspace drops the leaver's page grants there, and grants on a deleted workspace's pages end. Nobody is invited into a personal workspace, and older invites to one are dead. Comment, page and notification ids are checked against their own table, and block comments against their page. `pages.create` needs write access to its parent and database, which must share a workspace. Rows, subpages and copies take the workspace of their database, parent or source, none included. The move check walks up from the target, and a cascade from an unstamped page touches unstamped pages only. On sync, any new field the app sends to `databases.update` or `addRow` must be added to the whitelist in `convex/databases.ts`. | `convex/databases.ts`, `convex/pages.ts`, `convex/_shared/pageGrants.ts`, `convex/_shared/auth.ts`, `convex/features/comments/{mutations,queries}.ts`, `convex/features/inbox/mutations.ts`, `convex/pageGrants.ts`, `convex/workspaces.ts`, `convex/invites.ts`, `convex/_shared/workspace.ts`, `frontend/slices/workspace-members/{MembersDialog,members-dialog/InviteLists}.tsx`, `app/(app)/dashboard/(account)/settings/WorkspacesSection.tsx`, `convex/_test/authz-membership.test.ts`, `docs/api/{databases,workspaces}.md` | in review | none |
| P14 | MCP date values. `database_rows_create` and `database_rows_update` stored a date as the caller's text; the app reads `{date, end?, time?, endTime?}` and showed it as "Empty". Plain days, day plus time, and the object form are stored as the object; anything else (including a timezone or offset) is refused. `databases_set_schema` also repairs dates already stored as text, and leaves unreadable ones alone. P13 is a separate patch. | `convex/mcp/selectValues.ts` + test, `convex/mcp/jsonrpc.ts`, `convex/mcp/internal.ts`, `convex/_test/mcp-select-values.test.ts` | in review | none |
| P15 | Paste a Hevy workout. Text from Hevy's "copy workout" (date line, exercises, quoted notes, `Set n:` lines, link) pasted into a page becomes a heading per exercise, its note in italics and a bullet per set, the layout the imported sessions use. On a database row it also fills the properties still empty, matched by name and type: Date, Routine (an existing select option only), Start, Exercises, Hevy and Notes, and names an untitled page "Routine · Mon D". Values already there are never overwritten; the link stays on the page when no property took it. Other pastes behave as before. The editor gained a `pasteInterceptor` registry slot, wired in `DashboardShell`. | `frontend/slices/workout-paste/` (new) + tests, `convex/features/workouts/{fill,mutations}.ts` + tests, `convex/_test/workout-fill.test.ts`, `convex/_generated/api.d.ts`, `frontend/slices/editor/{BlockEditor.tsx,index.ts,lib/componentsRegistry.tsx,block-editor/pasteHandler.ts}` + test, `frontend/slices/notion/NotionAppProvider.tsx`, `app/(app)/dashboard/DashboardShell.tsx` | in review | none |

When upstream ships an equivalent of a patch, drop our copy at the next sync and update its row.

## Open items

- **P4 brand artwork (owner to supply).** Upstream's Silong images are still shipped. Replace these in `public/`, same filenames and pixel sizes: PNG/WebP `apple-touch-icon` 180x180 (PNG only), `icon-192` 192x192, `icon-512` 512x512, `maskable-icon-512` 512x512, `logo-wordmark-{light,dark}` 560x143, `banner-{light,dark}` 1200x630, `banner-sq-dark` 1200x1200; SVG `logo-wordmark-{light,dark}`, `logo-mark-{fill,outline}-{black,white}`, `favicon.svg`, `banner-{light,dark}`; and `favicon.ico`.
- Untouched Silong text outside the P4 file list (the welcome-page seed is now rebranded, done): export filenames (`silong-export*`), AI template-prompt text, webhook placeholder URL, and the "open-silong" docs link in Settings. Decide with the owner whether to rebrand these.

## Environment

**Convex env** (production deployment). Names and purposes only; never write values in this repo.

| Var | Value / purpose |
|---|---|
| `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | Google OAuth client (Web app). Redirect URI `https://<project>.convex.site/api/auth/callback/google`; JS origins: the Vercel URL and `http://localhost:3000` |
| `SUPER_ADMIN_EMAIL` | The owner's Google email. Promotes the owner to superadmin on sign-in |
| `WRATHNOTE_ALLOWED_EMAILS` | Comma-separated sign-up allowlist read by P1. **The owner's email only, until the owner is superadmin**; teammates are added afterwards |
| `ADMIN_BOOTSTRAP_EMAILS` | Leave unset |
| `AI_KEY_ENCRYPTION_SECRET` | `openssl rand -hex 32`. **Required before anyone saves an AI key** (P3 enforces it) |
| `AI_DAILY_TOKEN_CAP` | Optional; the default is 200,000 tokens per user per day |
| `SILONG_DISABLE_SEED` | Leave unset (the owner wants templates and the demo content) |
| `OPENROUTER_API_KEY` *(optional)* | Only if the owner wants a server-paid key everyone can use. Otherwise people bring their own key (BYOK) |
| `UNSPLASH_ACCESS_KEY` *(optional)* | Cover-picker Unsplash tab |
| `SITE_URL`, `JWT_PRIVATE_KEY`, `JWKS` | Set automatically by `scripts/setup-auth.mjs` on every Vercel build |

**Vercel env**:
- `CONVEX_DEPLOY_KEY`: a Convex **production** deploy key whose creator is a project admin (otherwise
  the env writes fail with a 403). Set it for the **Production** environment only. A production key
  on Preview builds makes `setup-auth` and `convex deploy` run against production, or fail there.
- `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`: `openssl rand -hex 32`.
- **Do not** set `NEXT_PUBLIC_DEMO`.
- **Preview deployments are off** (project setting `previewDeploymentsDisabled`, set 2026-11-29).
  Preview builds have no Convex env (the deploy key is Production-only), so every PR preview
  failed at build. PRs are checked by GitHub CI instead. To turn previews back on, first give the
  Preview environment `NEXT_PUBLIC_CONVEX_URL` for the dev deployment.

**Not used**: `docker-compose.yml`, `scripts/install-pre-push.sh` (the Vercel build deploys
Convex), `EMAIL_INBOUND_*`, `MCP_API_KEY` / `MCP_USER_ID` fallback realm tokens (per-user
MCP tokens from Settings → MCP are enough. Fewer shared secrets).

## First deploy

Order matters: the allowlist must hold only the owner until the owner is superadmin.

1. In the Convex production deployment, set the env **before the first deploy**:
   `WRATHNOTE_ALLOWED_EMAILS` = the owner's email only, `SUPER_ADMIN_EMAIL` = the owner's email,
   `AI_KEY_ENCRYPTION_SECRET`, and `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET`.
2. In Vercel, set `CONVEX_DEPLOY_KEY` (Production environment only) and
   `NEXT_SERVER_ACTIONS_ENCRYPTION_KEY`. Do not set `NEXT_PUBLIC_DEMO`.
3. Deploy production from Vercel. The build log must say `convex-deploy: RUNNING`. If it says
   `SKIPPED`, the backend was not deployed: fix `CONVEX_DEPLOY_KEY` and redeploy.
4. The owner signs in with Google. Confirm the account is superadmin (Convex Data → `userProfiles`:
   their row has `role` = `superadmin`; the admin panel is visible), then seed templates and demo
   content from `/setup`.
5. Only then add teammates' emails to `WRATHNOTE_ALLOWED_EMAILS`.
6. Smoke checks:
   - A Google account not on the allowlist is refused.
   - Anonymous sign-in fails: a client `signIn("anonymous")` call is rejected (no such provider).
   - `/auth` shows no password form.
   - A share link opens while signed out.
   - A per-user MCP token from Settings → MCP works.
   - A saved BYOK key is stored as `enc:v1:...` in `aiUserKeys.encryptedKey`.
   - The owner can add a shared (workspace) AI key; a teammate can't.
   - An `admin` (not superadmin) can't change the global AI settings.

## Local development

The dev deployment needs its own `AUTH_GOOGLE_ID` / `AUTH_GOOGLE_SECRET` and
`WRATHNOTE_ALLOWED_EMAILS` (sign-in refuses everyone without it), and the Google OAuth client
needs the dev redirect URI `https://<dev-deployment>.convex.site/api/auth/callback/google`.

## Troubleshooting

- **Sign-in lands silently back on `/auth`.** Both an allowlist refusal and a missing
  `JWT_PRIVATE_KEY` look like this. Check the `/setup` banner (auth readiness), the Convex logs
  (an allowlist refusal logs "isn't invited"), and that the exact email is in
  `WRATHNOTE_ALLOWED_EMAILS`.

## Syncing upstream

- Cadence: when upstream's `CHANGELOG.md` moves, or monthly.
- **Never use GitHub's *Sync fork* button.** It merges straight into `main` and skips the
  checks. Instead: `git fetch upstream && git switch -c sync/upstream-YYYY-MM-DD origin/main
  && git merge upstream/main`, push, and open a PR into `main`.
- Conflicts can only be in the patch files. For each, re-read the upstream change
  (ponytail: read before you cut), re-apply our intent, and keep the `wrathnote:` marker.
- If the English gate fails, translate the new strings on the sync branch (and update any
  test that asserts them) until it's green. The PR can't merge until it is.
- Before merging, the sync branch must pass: `bun install --frozen-lockfile && bun run
  check:rules && bun run typecheck && bun run test && bun run build && node
  scripts/wrathnote-check-english.mjs` (CI runs the same). After merging, Vercel redeploys;
  rerun the smoke checks from First deploy.
- Branch protection requires the checks `english` and `rules · typecheck · test · build`. If
  upstream renames its CI job, update the required check name, or every merge stays blocked.
- Re-check after each upstream sync:
  - still `@convex-dev/auth`, and still `build:auto` deploying Convex from Vercel;
  - new auth providers or new `users` inserts (any sign-in path the P1 gate wouldn't cover);
  - new writers of `aiUserKeys` or `globalAISettings`;
  - new HTTP routes in `convex/http.ts`;
  - the guard tests (`signupAllowlist.test.ts`, `ai-keys-authz.test.ts`,
    `global-ai-settings-authz.test.ts`) and the English gate stay green.

## Offboarding

Removing someone from the allowlist only blocks their **next Google sign-in**. Nothing else checks
the allowlist: an existing session keeps working for up to 30 days from their last sign-in
(`@convex-dev/auth` 0.0.92 defaults; refreshing the 1-hour access token never re-runs the check),
MCP tokens (`mcpTokens`) never expire, and OAuth access tokens (`oauthAccessTokens`) last 365 days.
There is also no app UI to remove another member from a workspace (members can only leave
themselves). So offboard in the Convex dashboard (Data), in this order:

1. Settings → Environment Variables: remove their email from `WRATHNOTE_ALLOWED_EMAILS`. This
   blocks new sign-ins.
2. `users`: find their row by `email` and copy its `_id`. Do not delete the user row.
3. `workspaceMembers`: filter `userId` = that `_id` (index `by_user`) and delete those rows. If
   they own a shared workspace (`workspaces.ownerId`), decide with the owner what to do with it
   first; there is no ownership-transfer flow.
4. `pageGrants`: filter `userId` = that `_id` (index `by_user`) and delete those rows.
5. `mcpTokens`: filter `userId` = that `_id` (index `by_user`) and set `revoked` = `true` on each
   row.
6. `oauthAccessTokens`: filter `userId` = that `_id` (index `by_user_time`) and set `revokedAt` to
   the current time in ms (`Date.now()`) on each row.
7. `webhookEndpoints`: filter `userId` = that `_id` (index `by_user`) and set `enabled` = `false`
   on each row.
8. `authSessions`: filter `userId` = that `_id` (index `userId`). Note each session `_id`, then
   delete those rows.
9. `authRefreshTokens`: filter `sessionId` = each session `_id` from step 8 (index `sessionId`) and
   delete those rows.
10. Their access ends when their current access token (JWT) expires, within 1 hour, because Convex
    functions only verify the JWT signature. If it must end sooner, rotate the signing keys: remove
    `JWT_PRIVATE_KEY` and `JWKS` from the Convex env, then redeploy from Vercel (`build:auto` runs
    `scripts/setup-auth.mjs`, which mints a new pair when `JWT_PRIVATE_KEY` is unset). That signs
    **everyone** out, and nobody can sign in until the redeploy finishes.

## Known, not patched

Deliberately not carried by this fork:

- Password sign-in removed on this fork (P1), so upstream's password-hashing code is unused here.
- **ChatGPT/Codex OAuth connection** (`convex/aiKeys/codex.ts`): kept. Use at your own risk;
  the code itself calls it a ToS gray area.
- **Unused features** (inbound email, etc.): dormant because their env isn't set.
- The stale `.claude/*.md` rule files: left as upstream ships them. `CLAUDE.local.md` tells
  agents which source wins.
- **`rahman-shared`** (a single-maintainer npm package) is imported only for `cn()`. We note it
  and leave it alone: replacing it diverges from upstream for no user-visible gain.
  *shortcut: we trust a maintainer's package for one helper; revisit if it ever pulls in
  more than `cn` or changes owner.*
