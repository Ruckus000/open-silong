# open-silong MCP

Notion-canonical Model Context Protocol surface — lets Claude Desktop,
Claude Code, or any MCP-compatible client drive open-silong the same way
it drives Notion.

## Architecture

```
Claude Desktop / Claude Code
        │  (HTTP MCP / JSON-RPC)
        │  POST /mcp/v1
        ▼
convex/http.ts      ←  Mounts the route
        │
        ▼
convex/mcp/http.ts  ←  Tool dispatcher + Bearer-token auth
        │
        ├──→ convex/mcp/internal.ts  (internalQuery / internalMutation)
        │
        └──→ convex/_shared/notionShape.ts  (JSON shape adapter)
                  │
                  ▼
              docs/api/notion-shape.md
```

Two layers:

1. **HTTPS endpoint `/mcp/v1`** (`convex/mcp/http.ts`) — single POST
   accepts `{tool, params}`, returns `{ok, data | error}`. Bearer
   token auth.
2. **JSON-RPC surface** (`convex/mcp/jsonrpc.ts`) — `tools/list` +
   `tools/call` over the same endpoint, for MCP clients that speak
   JSON-RPC directly.

Both layers are in-repo Convex HTTP routes. `curl` against `/mcp/v1`
works for ad-hoc scripting.

## Tool catalog

| name | purpose | required params |
|---|---|---|
| `nosion-search` | Full-text search across pages | `query` |
| `nosion-list-pages` | List pages, cursor pagination | — |
| `nosion-list-databases` | List all databases | — |
| `nosion-fetch` | Fetch any page (with blocks) or database by id | `id` |
| `nosion-list-rows` | List rows of a database | `database_id` |
| `nosion-create-page` | Create page; `children` is Notion-shape blocks array | — |
| `nosion-update-page` | Patch title/icon/cover/children | `page_id` |
| `nosion-move-page` | Reparent | `page_id` |
| `nosion-trash-page` | Soft-delete | `page_id` |
| `nosion-duplicate-page` | Deep-clone with fresh ids | `page_id` |
| `nosion-create-database` | Create db (defaults to single Title column) | — |
| `nosion-update-database` | Patch db title/icon/properties | `database_id` |
| `nosion-create-row` | Insert row; `properties` is Notion-shape envelope map | `database_id` |
| `nosion-update-row` | Patch row properties (partial merge) | `page_id` |

Tool discovery is served over JSON-RPC `tools/list` from the client
catalog (`convex/mcp/jsonrpc.ts:98` — `TOOLS`, JSON Schema).

## Wire format

Every response wraps the payload:

```json
{ "ok": true, "data": <Notion-shape JSON> }
```

Errors:

```json
{ "ok": false, "error": { "message": "Invalid token" } }
```

The `data` shape mirrors Notion's API:

- **page** — `{object:"page", id, created_time, last_edited_time, parent, archived, icon, cover, properties:{title:{...}, ...}}`
- **page (with blocks)** — adds `blocks: NotionBlock[]`
- **database** — `{object:"database", id, title:[...], properties:{name → schema entry}}`
- **list** — `{object:"list", results:[...], has_more, next_cursor}`

See `docs/api/notion-shape.md` for the per-shape conversion rules.

## Auth model

Single shared token (single-tenant cut):

```env
# convex deployment
MCP_API_KEY=<long random string>   # MCP_API_TOKEN still accepted as a fallback
MCP_USER_ID=<convex users._id this token represents>
```

This env pair is the **single-tenant fallback**; every request under it
is performed as `MCP_USER_ID`. **Per-user tokens ship today** — the
`mcpTokens` table (`convex/schema.ts:477`) stores hashed, scoped tokens
with last-used timestamps; issue and revoke them from Settings
(`convex/mcp/tokens.ts`).

## Rate limits

The MCP layer does **not** apply Convex's UI rate limits — those run
inside the public mutations (`pages.create`, `databases.addRow`,
etc.). The MCP internal mutations are separate (`mcp/internal.ts`)
and intentionally unlimited so an LLM agent can batch.

If MCP traffic becomes a concern, add `RATE_LIMITS.mcpDispatch` to
`_shared/limits.ts` and call `rateLimit(ctx, userId, ...)` at the
top of `mcpHandler`.

## Curl recipes

```bash
# Search
curl $CONVEX_SITE_URL/mcp/v1 \
  -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -d '{"tool":"nosion-search","params":{"query":"meeting notes"}}'

# Create a page
curl $CONVEX_SITE_URL/mcp/v1 \
  -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -d '{
    "tool":"nosion-create-page",
    "params":{
      "parent_id": null,
      "title": "Hello from MCP",
      "icon": "👋",
      "children": [
        { "object":"block", "type":"paragraph",
          "paragraph": { "rich_text": [
            { "type":"text", "text":{"content":"This is a paragraph"},
              "annotations":{"bold":false,"italic":false,"strikethrough":false,"underline":false,"code":false,"color":"default"} }
          ]} }
      ]
    }
  }'

# Insert a row in a database
curl $CONVEX_SITE_URL/mcp/v1 \
  -H "authorization: Bearer $TOKEN" \
  -H "content-type: application/json" \
  -d '{
    "tool":"nosion-create-row",
    "params":{
      "database_id":"<dbId>",
      "properties":{
        "Name": { "type":"title", "title":[{"type":"text","text":{"content":"New row"},"plain_text":"New row","annotations":{"bold":false,"italic":false,"strikethrough":false,"underline":false,"code":false,"color":"default"},"href":null}] },
        "Status": { "type":"select", "select":{ "id":"opt1" } }
      }
    }
  }'
```

## Lifecycle tools

`trash` used to be a one-way door: there was no restore, no permanent delete,
and no way to see what had been trashed. The set is now complete.

| tool | notes |
|---|---|
| `pages_move` | Reparent, or omit `parentId` for top level. Rejects a move into the page's own subtree. |
| `pages_restore` | Undo `pages_trash`. Idempotent. |
| `pages_delete_permanent` | **Irreversible.** Cascades over the subtree plus snapshots, blocks and share grants. **Requires the page to be trashed first** — destroying content always takes two deliberate steps. |
| `trash_list` | What is recoverable, newest first. Call before `pages_restore`. |
| `pages_set_favorite` | Star / unstar. |
| `databases_restore` | Undo `databases_trash`. |

`pages_move` is not new backend code — `movePage` existed and the REST surface
dispatched it, but it was never wired into JSON-RPC, so `curl` could reparent
a page and ChatGPT could not. It was also missing the reparent validation
`pages.update` performs, which meant a page could be moved under its own
descendant and detach the subtree from the root; that guard is now shared.

Covered by `convex/_test/mcp-lifecycle.test.ts`.

## Collaboration & history tools

Three surfaces an agent could see the *effects* of but never touch: review
notes it could not fetch, an overwrite it could not undo, and a workspace it
could not name.

| tool | notes |
|---|---|
| `comments_list` | Open comments oldest-first; `includeResolved` for settled ones. |
| `comments_create` | Page-level, or anchored to one block via `blockId`. Authored as the token's owner. |
| `comments_resolve` | `resolved: false` reopens — one tool, both directions. |
| `comments_delete` | Outright delete. Resolving keeps the record; this does not. |
| `snapshots_list` | Version history, newest first. |
| `snapshots_create` | Named restore point before a multi-step rewrite. |
| `snapshots_restore` | Roll back title/icon/cover/blocks. |
| `workspaces_list` | Which workspaces exist, and which one new content lands in. |

**`pages_replace_blocks` now snapshots automatically.** Overwriting a page was
the most destructive non-delete call in the surface — the previous body was
simply gone. It now checkpoints first (skipped when the page is still blank,
so creating a page doesn't burn a retention slot), which is what makes
`snapshots_restore` a real undo rather than a suggestion. `snapshots_restore`
checkpoints too, so restoring the wrong version is itself undoable. Retention
is the same 50-per-page rule `snapshots.create` uses — one shared
implementation, because two copies of a prune drift and quietly stop bounding
the table.

Switching the active workspace is deliberately **not** exposed. A tool call
that moves the surface under a human who is looking at it is a surprise, not
a feature; `workspaces_list` lets an agent say plainly which workspace it is
writing into instead.

Covered by `convex/_test/mcp-collab.test.ts`.

## Access and workspaces

<!-- wrathnote: P11 -->

Access follows workspace membership, the same as the app (`convex/mcp/access.ts`):

- **Read**: any member. **Write**: owner or editor; a viewer gets `Not authorized` (403 on REST).
- **Everyone else**: `Not found`, the same as for an id that does not exist.
- **Rows with no `workspaceId`**: their creator only. Copies, subpages and rows made from them stay unstamped.
- **Comments**: members read and write them; resolving or deleting is for the author or the page's creator.
- **Snapshots**: the page's creator only. Page grants open nothing over MCP.

`pages_list`, `pages_search`, `databases_list`, `trash_list`, `graph_global`,
`graph_tags` and `graph_by_tag` cover **one** workspace and name it in
`workspace`: the active one, or the `workspaceId` passed (`workspace_id` on
REST). Page-anchored graph tools stay in that page's workspace. A row, copy,
subpage, inline database or grafted tree lands in its host's workspace; only
top-level creates use the active one.

Covered by `convex/_test/mcp-membership.test.ts`.

## Cross-project ingest — `structure_upsert`

The per-node tools (`pages_create`, `pages_append_markdown`) express a tree
only as N round-trips with no identity, so a second send duplicates
everything. `structure_upsert` is the tool for the case where **another
project owns a body of structure and republishes it as its own source
evolves** — a playbook, a standard doc set, a best-practice skeleton.

```json
{
  "tool": "structure_upsert",
  "params": {
    "source": "konglo-os",
    "nodes": [
      { "key": "playbook", "title": "Family Office Playbook", "icon": "🏛",
        "markdown": "# Overview\n\nGovernance first.",
        "children": [
          { "key": "playbook/governance", "title": "Governance",
            "markdown": "Board cadence." }
        ] }
    ]
  }
}
```

**Idempotency is the whole point.** Each node carries a caller-assigned
`key`; it is stored as `pages.externalKey` namespaced to `"<source>:<key>"`
and resolved through the `by_workspace_externalKey` index. Re-sending the
same `source` + `key` updates that page. Returns
`{ created, updated, total, source }`.

Semantics worth knowing before wiring a sender:

- **Page bodies are replaced on update, not merged** — the external system is
  the owner of that content, so a re-send is a sync rather than an edit. Do
  not point a sender at pages humans are also editing.
- **Human-authored pages are never adopted.** Matching is by `externalKey`
  alone, and only this tool ever writes that field — a title collision with a
  page someone made by hand does nothing.
- **`source` namespaces the keys**, so konglo-os and CareerPack can both use
  `key: "shared"` without colliding.
- Markdown parses into real blocks, and `[[wikilinks]]` / `#tags` reindex into
  the knowledge graph exactly as for a human-authored page.
- Limits: **200 nodes, 6 levels deep**, standard per-page block cap.

Covered by `convex/_test/mcp-structure-upsert.test.ts`.

## Roadmap

- **Comments / workspaces on the REST surface** — both ship as JSON-RPC
  tools (above). The Notion-canonical REST envelopes
  (`nosion-get-comments`, `nosion-get-users`) are not written yet.
- **Files / uploads** — deliberately absent. Binary over JSON-RPC means
  base64 in a tool argument; the browser upload path stays the right one
  until there is a concrete agent use case.
- **Database schema PATCH** via `properties` MAP (not array) on
  `nosion-update-database`.
- **`nosion-create-view` / `nosion-update-view`** — view CRUD.
- **Streaming** — long fetches (full-tree dump) over Server-Sent
  Events instead of single-shot.
