<!-- wrathnote: Claude Code plugin for the WrathNote MCP endpoint (P8). JSON files in this plugin carry no marker, because JSON has no comments. -->

# WrathNote plugin for Claude Code

Connects Claude Code to the WrathNote workspace through its MCP endpoint, so Claude can list,
search, read, create and edit pages, databases and rows.

The endpoint is the production Convex deployment's `/mcp` route:
`https://beaming-goshawk-968.convex.site/mcp`.

## Why a script token, not OAuth

Claude Code can't use WrathNote's OAuth flow. The server accepts OAuth redirects from ChatGPT
hosts only and doesn't offer dynamic client registration, so Claude's sign-in attempt fails. The
plugin sends a per-user script token (`nsn_…`) as a Bearer header instead, which the endpoint
accepts directly.

## Install

1. In WrathNote, open **Settings → Script tokens**, issue a token (label it e.g. "Claude Code") and
   copy it. It is shown once.
2. In Claude Code, add this repo as a plugin marketplace and install the plugin:

   ```
   /plugin marketplace add Ruckus000/open-silong
   /plugin install wrathnote@wrathnote
   ```

   Claude Code asks for the token when the plugin is enabled. It is a sensitive option, so Claude
   Code keeps it in its secure credential store, never in a file in this repo. To change it later:
   `/plugin configure wrathnote@wrathnote`.
3. Restart Claude Code (or run `/mcp`) and check that `wrathnote` shows as connected.

## Troubleshooting

- **`wrathnote` needs authentication / OAuth error.** The token is missing or wrong, so the
  server answered 401 and Claude Code fell back to OAuth, which WrathNote doesn't support for
  Claude. Re-enter the token (see Install step 2) or issue a new one.
- **Test the token without Claude Code:**

  ```bash
  curl -s -X POST https://beaming-goshawk-968.convex.site/mcp \
    -H "authorization: Bearer $WRATHNOTE_MCP_TOKEN" -H "content-type: application/json" \
    -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
  ```

  A list of tools means the token works. `Invalid or revoked token` means issue a new one.
- **Revoking access.** Revoke the token in Settings → Script tokens. Tokens don't expire on their
  own.
