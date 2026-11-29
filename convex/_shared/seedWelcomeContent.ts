/** First-run demo seed — inserts a few attractive welcome pages into
 *  a freshly-created personal workspace. Fired ONCE per user from
 *  `ensurePersonalWorkspace` when the workspace is just being created
 *  (never on idempotent re-calls). Keeps the bar low — text-shape
 *  blocks only, no databases / no embedded media — so the seed is
 *  self-contained and won't drift if block-renderer plumbing changes.
 *
 *  Skipped entirely when the env var SILONG_DISABLE_SEED is "1" — lets
 *  self-hosters opt out without forking. */

import type { MutationCtx } from "../_generated/server";
import type { Id } from "../_generated/dataModel";
import { uid } from "./uid";
import { newPageBlockFields, insertPageBlocks } from "./pageContent";

type Block = { id: string; type: string; text: string };

function p(text: string): Block { return { id: uid(), type: "paragraph", text }; }
function h2(text: string): Block { return { id: uid(), type: "h2", text }; }
function h3(text: string): Block { return { id: uid(), type: "h3", text }; }
function bullet(text: string): Block { return { id: uid(), type: "bullet", text }; }
function quote(text: string): Block { return { id: uid(), type: "quote", text }; }
function divider(): Block { return { id: uid(), type: "divider", text: "" }; }

// wrathnote: seeded welcome pages rewritten for WrathNote (private team workspace, Google-only sign-in); no licensing / self-hosting / version claims
const SEED_PAGES: Array<{ title: string; icon: string; blocks: Block[] }> = [
  {
    title: "👋 Welcome to WrathNote",
    icon: "👋",
    blocks: [
      p("WrathNote — private team workspace. Notes, docs and databases for a small invited group, all in one place."),
      h2("What you can do here"),
      bullet("**Write** pages with rich blocks — headings, lists, quotes, code, math, callouts."),
      bullet("**Organise** with nested sub-pages and drag-and-drop reorder."),
      bullet("**Databases** — view the same data as a Table, Board (kanban), List, Gallery, Calendar, Feed or Timeline."),
      bullet("**Share** a page with a link when you want someone to see it. Pages stay private until you turn sharing on."),
      bullet("**Collaborate** — invite teammates to a workspace, then use comments and @mentions."),
      bullet("**Connect AI tools** — create an MCP token in Settings → MCP to use Claude, Cursor and similar apps with your pages."),
      bullet("**Use your own AI key** — add it in Settings → AI."),
      h2("Open the side menu"),
      p("Hover the sidebar to see all your pages. Click `+` to add new ones. Drag to reorder."),
      quote("Tip: press `/` inside any block to open the slash menu — every block type, one keystroke away."),
    ],
  },
  {
    title: "✨ Try the slash menu",
    icon: "✨",
    blocks: [
      p("This page is your playground. Edit it, delete it, reorganise it — it is only yours."),
      h2("Keystrokes worth learning"),
      bullet("`/` — slash menu (block-type picker)"),
      bullet("`**bold**`, `_italic_`, `~~strike~~`, `` `code` ``, `$math$`, `[label](url)` — inline markdown shortcuts (rendered live, the source stays plain)"),
      bullet("`⌘K` — command palette (find anything, fast)"),
      h2("Try this"),
      p("Click the end of this paragraph, hit Enter, type `/heading 2` then Enter — instant heading."),
      h3("Like this one"),
      p("Or type `/database` to embed a Table / Board / Gallery view inline."),
      divider(),
      p("When you're done exploring, delete this page (sidebar → ⋯ → Move to trash) or keep it as a cheat sheet."),
    ],
  },
  {
    title: "🤝 Invite your team",
    icon: "🤝",
    blocks: [
      p("WrathNote is invite-only. Sign-in is Google only, and the owner manages who is allowed in."),
      h2("Getting teammates in"),
      bullet("Ask the owner to add a teammate's Google email to the allowlist — they can't sign in until then."),
      bullet("Once they can sign in, open the workspace members dialog and send them an invite link."),
      bullet("They open the link, sign in with Google, and join the workspace."),
      h2("Working together"),
      bullet("Keep shared pages in a shared workspace; keep drafts in your personal one."),
      bullet("Leave a comment, or type `@` to mention someone."),
      bullet("Snapshots let you go back to an earlier version of a page."),
      p("Questions about access? Ask the workspace owner."),
    ],
  },
];

export async function seedWelcomeContent(
  ctx: MutationCtx,
  userId: Id<"users">,
  workspaceId: Id<"workspaces">,
): Promise<void> {
  // Opt-out env var lets self-hosters disable the seed without forking.
  // Convex env vars are env-injected via `bunx convex env set`.
  if (process.env.SILONG_DISABLE_SEED === "1") return;

  const now = Date.now();
  for (const page of SEED_PAGES) {
    const pageId = await ctx.db.insert("pages", {
      userId,
      workspaceId,
      parentId: null,
      title: page.title,
      icon: page.icon,
      cover: null,
      ...newPageBlockFields(page.blocks),
      favorite: false,
      trashed: false,
      isPublic: false,
      searchText: `${page.title} ${page.blocks.map((b) => b.text).join(" ")}`,
      createdAt: now,
      updatedAt: now,
    });
    await insertPageBlocks(ctx, pageId, page.blocks);
  }
}
