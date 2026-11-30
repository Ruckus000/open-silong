// wrathnote: rebrand Silong -> WrathNote (P4)
"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { toast } from "sonner";
import { Check, Copy, ExternalLink } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/shared/ui/tabs";
import { siteUrl, mcpUrl } from "@/shared/lib/siteUrl";

/** Per-user MCP integrations panel.
 *  Tabs per client (ChatGPT / Claude / Others) — each shows that
 *  client's specific setup recipe. Token table shared at the bottom;
 *  tokens minted via OAuth are bearer-equivalent and resolved by the
 *  MCP route just like nsn_ script tokens. */

type Row = {
  _id: Id<"oauthAccessTokens">;
  tokenPreview: string;
  userId: string;
  clientId: string;
  scope: string | null;
  resource: string | null;
  expiresAt: number;
  createdAt: number;
  lastUsedAt: number | null;
  revokedAt: number | null;
  label: string | null;
};

// Resolved at render from the browser's own origin, so a one-click clone
// shows ITS domain here — never the upstream maintainer's.
const SITE = siteUrl();
// Convex self-hosted exposes httpActions on the `site-*` origin (separate
// from the `api-*` origin used by queries / mutations). Override via env
// when running your own deploy.
// Derived from NEXT_PUBLIC_CONVEX_URL (injected by `build:auto`). Null only
// when the backend URL is unset, in which case the panel says so rather than
// handing the user a plausible-looking wrong endpoint to paste into ChatGPT.
const MCP = mcpUrl() ?? "(set NEXT_PUBLIC_CONVEX_URL to see your MCP endpoint)";

type Field = { label: string; value: string; copyable: boolean; hint?: string };
type Group = { title: string; fields: Field[] };

// wrathnote: translated to English (P5)
const CHATGPT_GROUPS: Group[] = [
  {
    title: "Connection",
    fields: [
      { label: "MCP Server URL", value: MCP, copyable: true },
      { label: "Authentication", value: "OAuth", copyable: false, hint: "pick from the dropdown" },
      { label: "Registration method", value: "User-Defined OAuth Client", copyable: false, hint: "pick from the dropdown" },
    ],
  },
  {
    title: "OAuth Client",
    fields: [
      { label: "OAuth Client ID", value: "chatgpt-silong", copyable: true, hint: "free-form — any string" },
      { label: "OAuth Client Secret", value: "(leave empty)", copyable: false, hint: "public client — leave empty" },
      { label: "Token endpoint auth method", value: "none", copyable: false },
    ],
  },
  {
    title: "Endpoints",
    fields: [
      { label: "Auth URL", value: `${SITE}/oauth/authorize`, copyable: true },
      { label: "Token URL", value: `${SITE}/api/oauth/token`, copyable: true },
      { label: "Authorization server base", value: SITE, copyable: true },
      { label: "Resource", value: MCP, copyable: true },
    ],
  },
  {
    title: "Optional",
    fields: [
      { label: "Registration URL", value: "(leave empty)", copyable: false, hint: "DCR not advertised" },
      { label: "Scope", value: "(leave empty)", copyable: false, hint: "mcp.read mcp.write available" },
    ],
  },
];

const formatTime = (ms: number | null): string => {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("en-US", {
    day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
};

const status = (r: Row): "active" | "expired" | "revoked" => {
  if (r.revokedAt) return "revoked";
  if (r.expiresAt < Date.now()) return "expired";
  return "active";
};

const STATUS_CLS: Record<ReturnType<typeof status>, string> = {
  active: "bg-success/15 text-success border-success/30",
  expired: "bg-muted text-muted-foreground border-border",
  revoked: "bg-destructive/10 text-destructive border-destructive/30",
};

// ───────────────────────── building blocks ─────────────────────────

function CopyRow({ field }: { field: Field }) {
  const [copied, setCopied] = useState(false);
  const onCopy = async () => {
    if (!field.copyable) return;
    try {
      await navigator.clipboard.writeText(field.value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
      toast.success(`${field.label} copied`, { id: `copy-${field.label}` });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Clipboard unavailable");
    }
  };
  return (
    <div className="grid grid-cols-1 sm:grid-cols-[200px_1fr] gap-2 sm:gap-3 items-start">
      <div className="flex flex-col">
        <span className="text-xs font-medium text-foreground">{field.label}</span>
        {field.hint && <span className="text-[10px] text-muted-foreground">{field.hint}</span>}
      </div>
      <button
        type="button"
        onClick={onCopy}
        disabled={!field.copyable}
        title={field.copyable ? "Click to copy" : "Informational only"}
        className={`group flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-left transition-colors ${
          field.copyable
            ? "border-border bg-background hover:border-foreground/40 hover:bg-muted/50 cursor-pointer"
            : "border-border/50 bg-muted/20 cursor-default"
        }`}
      >
        <code className="text-xs font-mono break-all text-foreground/90">{field.value}</code>
        {field.copyable && (
          <span className="shrink-0 inline-flex items-center gap-1 text-[10px] uppercase text-muted-foreground group-hover:text-foreground">
            {copied ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
            {copied ? "copied" : "copy"}
          </span>
        )}
      </button>
    </div>
  );
}

function GroupCard({ group }: { group: Group }) {
  const copyAll = async () => {
    const text = group.fields.filter((f) => f.copyable).map((f) => `${f.label}: ${f.value}`).join("\n");
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${group.title} copied`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Clipboard unavailable");
    }
  };
  const copyableCount = group.fields.filter((f) => f.copyable).length;
  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border px-4 py-2">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{group.title}</h4>
        {copyableCount > 0 && (
          <Button variant="ghost" size="sm" className="h-7 px-2 text-[10px]" onClick={copyAll}>
            <Copy className="size-3 mr-1" /> Copy group
          </Button>
        )}
      </div>
      <div className="p-4 space-y-3">
        {group.fields.map((f) => <CopyRow key={f.label} field={f} />)}
      </div>
    </div>
  );
}

function CopySnippet({ title, code }: { title: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
      toast.success(`${title} copied`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Clipboard unavailable");
    }
  };
  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="flex items-center justify-between border-b border-border px-4 py-2">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{title}</h4>
        <Button variant="ghost" size="sm" className="h-7 px-2 text-[10px]" onClick={onCopy}>
          {copied ? <Check className="size-3 mr-1 text-success" /> : <Copy className="size-3 mr-1" />}
          {copied ? "copied" : "copy"}
        </Button>
      </div>
      <pre className="p-4 text-xs font-mono whitespace-pre-wrap break-all text-foreground/90">{code}</pre>
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children?: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <span className="shrink-0 inline-flex h-7 w-7 items-center justify-center rounded-full bg-foreground text-background text-xs font-semibold">{n}</span>
        <div className="space-y-2 flex-1 min-w-0">
          <p className="text-sm font-semibold">{title}</p>
          {children && <div className="text-xs text-muted-foreground space-y-2">{children}</div>}
        </div>
      </div>
    </section>
  );
}

// ───────────────────────── per-client tab content ─────────────────────────

function ChatGPTTab() {
  return (
    <div className="space-y-6">
      <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-foreground/90">
        <p>
          <strong>OAuth — not a pasted token.</strong> The token is auto-minted after you
          click <em>Allow</em> on the consent page. <strong>DO NOT</strong> paste an nsn_
          script token into the ChatGPT form. Script tokens are only for Claude Desktop /
          Cursor / curl (Script tokens tab in the sidebar).
        </p>
      </div>
      <Step n={1} title="Open ChatGPT → Settings → Connectors → New App">
        <p>Authentication = OAuth, Registration method = User-Defined OAuth Client.</p>
      </Step>
      <section className="space-y-3">
        <p className="text-sm font-semibold">Step 2 — Paste these fields</p>
        <div className="grid gap-3">
          {CHATGPT_GROUPS.map((g) => <GroupCard key={g.title} group={g} />)}
        </div>
      </section>
      <Step n={3} title="Click Create → Connect → Allow on the consent page">
        <p>
          ChatGPT redirects to <code className="text-xs">/oauth/authorize</code>. Review the params, click Allow.
          The token is valid for 1 year.
        </p>
      </Step>
    </div>
  );
}

function ClaudeTab() {
  // wrathnote: Claude Code plugin install commands (P8)
  const claudeCodeCommands = `/plugin marketplace add Ruckus000/open-silong
/plugin install wrathnote@wrathnote`;
  const desktopJson = `{
  "mcpServers": {
    "silong": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "${MCP}",
        "--header",
        "Authorization: Bearer YOUR_TOKEN_HERE"
      ]
    }
  }
}`;
  return (
    <div className="space-y-6">
      {/* wrathnote: Claude can't use this server's OAuth (ChatGPT redirect hosts only, no
          dynamic client registration), so the Claude tab points to script tokens and the
          Claude Code plugin instead of a claude.ai OAuth connector (P8). */}
      <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-xs text-foreground/90">
        <p>
          <strong>Claude connects with a script token, not OAuth.</strong> WrathNote&apos;s OAuth
          sign-in only works for ChatGPT, so a claude.ai custom connector can&apos;t connect. Issue an
          nsn_ token in <strong>Script tokens</strong> (settings sidebar) and use it with Claude Code
          or Claude Desktop below.
        </p>
      </div>

      <section className="space-y-3">
        <p className="text-sm font-semibold">Claude Code — WrathNote plugin</p>
        <Step n={1} title="Issue a script token">
          <p>Settings → <strong>Script tokens</strong>. Copy it; it&apos;s shown once.</p>
        </Step>
        <Step n={2} title="Install the plugin in Claude Code">
          <p>Claude Code asks for the token when the plugin is enabled and stores it securely.</p>
        </Step>
        <CopySnippet title="In Claude Code" code={claudeCodeCommands} />
        <Step n={3} title="Restart Claude Code">
          <p>
            Run <code>/mcp</code> and check that <code>wrathnote</code> is connected. To change the
            token later: <code>/plugin configure wrathnote@wrathnote</code>.
          </p>
        </Step>
      </section>

      <section className="space-y-3">
        <p className="text-sm font-semibold">Claude Desktop — stdio bridge</p>
        <p className="text-xs text-muted-foreground">
          Issue an nsn_ token first in <strong>Script tokens</strong> (settings sidebar). Paste it into{" "}
          <code>YOUR_TOKEN_HERE</code> in the JSON. Save the file at:
        </p>
        <ul className="text-xs text-muted-foreground list-disc pl-5 space-y-0.5">
          <li>macOS: <code>~/Library/Application Support/Claude/claude_desktop_config.json</code></li>
          <li>Windows: <code>%APPDATA%\Claude\claude_desktop_config.json</code></li>
        </ul>
        <CopySnippet title="claude_desktop_config.json" code={desktopJson} />
        <p className="text-[11px] text-muted-foreground">
          <code>mcp-remote</code> bridges HTTP MCP → stdio. Auto-installs via <code>npx -y</code>.
        </p>
      </section>
    </div>
  );
}

function OthersTab() {
  const cursorJson = `{
  "mcpServers": {
    "silong": {
      "url": "${MCP}",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN_HERE"
      }
    }
  }
}`;
  const curlSnippet = `curl -X POST ${MCP} \\
  -H "Authorization: Bearer YOUR_TOKEN_HERE" \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`;
  return (
    <div className="space-y-6">
      <p className="text-sm text-muted-foreground">
        Cursor / Cline / Windsurf / Continue etc. — all use the standard JSON config. Issue an nsn_
        token first in <strong>Script tokens</strong>, then paste it into <code>YOUR_TOKEN_HERE</code>.
      </p>
      <CopySnippet title="Cursor / Cline / Windsurf — mcp config" code={cursorJson} />
      <CopySnippet title="Test via curl" code={curlSnippet} />
      {/* The two links below are RFC 8414 / RFC 9728 discovery documents served
          as raw JSON, not app routes — next/link would prefetch them as RSC
          payloads, and they are meant to open in a new tab. */}
      <div className="rounded-md border border-border bg-muted/30 p-3 text-xs text-muted-foreground space-y-1">
        <p className="font-semibold text-foreground">Discovery (for new MCP-aware clients)</p>
        <p>
          {/* rules-allow: raw-internal-link — RFC 8414 discovery JSON, not an app route */}
          <a href="/.well-known/oauth-authorization-server" target="_blank" rel="noopener" className="inline-flex items-center gap-1 underline underline-offset-4 hover:text-foreground">
            <ExternalLink className="size-3" /> /.well-known/oauth-authorization-server
          </a>{" "}· RFC 8414
        </p>
        <p>
          {/* rules-allow: raw-internal-link — RFC 9728 discovery JSON, not an app route */}
          <a href="/.well-known/oauth-protected-resource" target="_blank" rel="noopener" className="inline-flex items-center gap-1 underline underline-offset-4 hover:text-foreground">
            <ExternalLink className="size-3" /> /.well-known/oauth-protected-resource
          </a>{" "}· RFC 9728
        </p>
      </div>
    </div>
  );
}

// ───────────────────────── main ─────────────────────────

export function MCPSection() {
  const rows = useQuery(api.oauth.queries.listMine, {}) as Row[] | undefined;
  const revoke = useMutation(api.oauth.mutations.revokeToken);

  const onRevoke = async (id: Id<"oauthAccessTokens">, label: string) => {
    if (!window.confirm(`Revoke "${label}"? Apps using this token lose access immediately.`)) return;
    try {
      await revoke({ id });
      toast.success("Token revoked");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Revoke failed");
    }
  };

  return (
    <div className="space-y-8">
      <p className="text-sm text-muted-foreground max-w-2xl">
        Connect your workspace to MCP-aware clients (ChatGPT, Claude, Cursor, etc.) via OAuth
        2.1 + PKCE or a static bearer token. Tokens are scoped per user — a client can only see /
        edit your pages.
      </p>

      <Tabs defaultValue="chatgpt">
        <TabsList className="w-full justify-start bg-muted/40">
          <TabsTrigger value="chatgpt">ChatGPT</TabsTrigger>
          <TabsTrigger value="claude">Claude</TabsTrigger>
          <TabsTrigger value="others">Others</TabsTrigger>
        </TabsList>
        <TabsContent value="chatgpt" className="mt-6"><ChatGPTTab /></TabsContent>
        <TabsContent value="claude" className="mt-6"><ClaudeTab /></TabsContent>
        <TabsContent value="others" className="mt-6"><OthersTab /></TabsContent>
      </Tabs>

      <section className="space-y-2">
        <h3 className="text-sm font-semibold">My OAuth tokens</h3>
        <p className="text-xs text-muted-foreground">
          {/* wrathnote: OAuth is ChatGPT-only; Claude uses script tokens (P8) */}
          Tokens from the OAuth flow (ChatGPT). For nsn_ script tokens (Claude Code / Cursor /
          Claude Desktop / curl), open the <strong>Script tokens</strong> tab in the sidebar.
        </p>
        {rows === undefined ? (
          <div className="border border-border rounded-lg p-6 text-sm text-muted-foreground">Loading…</div>
        ) : rows.length === 0 ? (
          <div className="border border-border rounded-lg p-8 text-center text-sm text-muted-foreground">
            No OAuth tokens yet. Connect via a tab above to mint your first token.
          </div>
        ) : (
          <div className="overflow-x-auto border border-border rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-muted/40">
                <tr>
                  <th className="px-3 py-3 text-left text-xs font-medium">Status</th>
                  <th className="px-3 py-3 text-left text-xs font-medium">Label / Client</th>
                  <th className="px-3 py-3 text-left text-xs font-medium">Token</th>
                  <th className="px-3 py-3 text-left text-xs font-medium">Created</th>
                  <th className="px-3 py-3 text-left text-xs font-medium">Last used</th>
                  <th className="px-3 py-3 text-left text-xs font-medium">Expires</th>
                  <th className="px-3 py-3" />
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => {
                  const s = status(r);
                  return (
                    <tr key={r._id} className="align-top">
                      <td className="px-3 py-3">
                        <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium uppercase ${STATUS_CLS[s]}`}>
                          {s}
                        </span>
                      </td>
                      <td className="px-3 py-3">
                        <div className="font-medium text-sm">{r.label ?? "—"}</div>
                        <div className="text-xs text-muted-foreground font-mono">{r.clientId}</div>
                        {r.scope && <div className="text-[10px] text-muted-foreground mt-0.5">scope: {r.scope}</div>}
                      </td>
                      <td className="px-3 py-3"><code className="text-xs font-mono">{r.tokenPreview}</code></td>
                      <td className="px-3 py-3 text-xs text-muted-foreground tabular-nums">{formatTime(r.createdAt)}</td>
                      <td className="px-3 py-3 text-xs text-muted-foreground tabular-nums">{formatTime(r.lastUsedAt)}</td>
                      <td className="px-3 py-3 text-xs text-muted-foreground tabular-nums">{formatTime(r.expiresAt)}</td>
                      <td className="px-3 py-3 text-right">
                        {s === "active" ? (
                          <Button size="sm" variant="destructive" className="h-7 px-2 text-[10px]" onClick={() => onRevoke(r._id, r.label ?? r.clientId)}>
                            Revoke
                          </Button>
                        ) : (
                          <span className="text-[10px] text-muted-foreground">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
