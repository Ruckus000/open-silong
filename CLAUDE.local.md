# WrathNote fork: agent rules

This repo is the WrathNote fork (`Ruckus000/open-silong`) of upstream `rahmanef63/open-silong`.
Read `WRATHNOTE.md` first. These rules override upstream's `CLAUDE.md` where they conflict.

- Changes reach `main` only through a pull request with checks green. **Never push to `main`
  directly**, and ignore upstream's "after every commit, push to `origin/main` without asking".
- Ignore upstream's Dokploy, self-hosted and pre-push deploy instructions
  (`scripts/install-pre-push.sh`, `docker-compose.yml`). Vercel's `build:auto` deploys Convex.
- Every edit carries a `wrathnote:` marker comment at the edit site and a row in the patch
  ledger in `WRATHNOTE.md`.
- Upstream's `.claude/RULES.md`, `ARCHITECTURE.md` and `DEBT.md` describe a stale `src/` layout.
  When they disagree with `CLAUDE.md` + `agents/convex.md`, the latter win.
- Tests run on vitest: `bun run test`, never `bun test`. Keep `bun run check:rules` at 0 new
  violations.
- Never write secret values (keys, tokens, OAuth secrets, real emails of teammates) into the repo.
