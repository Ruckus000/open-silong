"use client";

/** Right-column context panel for the settings page.
 *  Per-section: quick help, related links, discovery URLs, status.
 *  Hidden on mobile/tablet; appears at lg+ where the 3rd column fits. */

import type { ComponentType } from "react";
import Link from "next/link";
import {
  ExternalLink, HelpCircle, KeyRound, Plug, FileText, Save, User,
  Palette, Webhook, LifeBuoy, ShieldCheck, Sparkles, Bot,
} from "lucide-react";
import type { SettingsKey } from "./SettingsSidebar";
import { mcpUrl } from "@/shared/lib/siteUrl";

type Tip = { icon: ComponentType<{ className?: string }>; label: string; href?: string; external?: boolean };

type AsideContent = {
  title: string;
  blurb: string;
  tips?: Tip[];
  links?: { label: string; href: string; external?: boolean }[];
};

// Docs live with the project, not on any one deployment's domain.
const SITE_DOCS = "https://github.com/rahmanef63/open-silong";

// wrathnote: translated to English (P5)
const ASIDE: Record<SettingsKey, AsideContent> = {
  workspace: {
    title: "About workspaces",
    blurb: "Workspace = collaboration boundary. Every user gets 1 personal workspace + can join other workspaces via invite.",
    tips: [
      { icon: User, label: "The workspace slug appears in share URLs" },
      { icon: ShieldCheck, label: "The owner role handles transfer + delete" },
    ],
  },
  appearance: {
    title: "Theme + density",
    blurb: "The theme applies to the whole dashboard. Density affects sidebar + list view row height.",
    tips: [
      { icon: Palette, label: "System mode follows your OS preference" },
    ],
  },
  ai: {
    title: "Bring your own AI keys",
    blurb: "If the admin key runs out of quota or you want a premium model, add your own key here. A personal key is only for you; a workspace key is shared with members.",
    tips: [
      { icon: KeyRound, label: "Plaintext keys are encrypted before they are stored (AES-GCM-256)" },
      { icon: Bot, label: "Resolver order: personal preferOwn → workspace shared → admin fallback" },
      // wrathnote: P3 made workspace-scope AI keys superadmin-only
      { icon: ShieldCheck, label: "Only the instance superadmin can add workspace keys" },
    ],
    links: [
      { label: "OpenRouter API keys", href: "https://openrouter.ai/keys", external: true },
      { label: "Anthropic console", href: "https://console.anthropic.com/settings/keys", external: true },
      { label: "OpenAI platform", href: "https://platform.openai.com/api-keys", external: true },
    ],
  },
  pages: {
    title: "Editor + sort defaults",
    blurb: "New defaults apply to pages you create afterwards. Existing pages are not changed.",
    tips: [
      { icon: FileText, label: "The default sort only applies to the side nav, not database views" },
    ],
  },
  backup: {
    title: "Export + import",
    blurb: "The JSON export contains all your pages + databases + views (snapshots + share slugs + wiki included). Import remaps ids automatically.",
    tips: [
      { icon: Save, label: "Re-importing is safe — slug collisions are dropped, the rest passes through" },
      { icon: ShieldCheck, label: "Max 8 MB JSON / 50 MB ZIP / 3 imports per minute" },
    ],
  },
  "mcp-apps": {
    title: "MCP — Model Context Protocol",
    blurb: "The standard for agentic AI clients (ChatGPT / Claude / Cursor / etc.) to talk to your workspace. OAuth 2.1 + PKCE or a static bearer token.",
    tips: [
      { icon: ShieldCheck, label: "Tokens are scoped per user — a client can only access your pages" },
      { icon: Sparkles, label: "Tools: pages_list, pages_search, pages_get, pages_create, pages_append_markdown" },
    ],
    links: [
      { label: "/.well-known/oauth-authorization-server", href: "/.well-known/oauth-authorization-server", external: true },
      { label: "/.well-known/oauth-protected-resource", href: "/.well-known/oauth-protected-resource", external: true },
      { label: "MCP spec (modelcontextprotocol.io)", href: "https://modelcontextprotocol.io/specification/2025-11-25", external: true },
    ],
  },
  mcp: {
    title: "Script tokens (nsn_)",
    blurb: "Plain-text bearer tokens used from scripts / Claude Desktop / Cursor. The plaintext is shown ONCE at mint — store it safely.",
    tips: [
      { icon: KeyRound, label: "Max 10 active tokens per user" },
      { icon: ShieldCheck, label: "Only the SHA-256 hash is stored; revoke any time" },
    ],
    links: [
      { label: "MCP server URL", href: mcpUrl() ?? "#", external: true },
    ],
  },
  webhooks: {
    title: "Outbound webhooks",
    blurb: "POSTs events to your URL (HMAC-SHA256 signature). Good for syncing data to an external system.",
    tips: [
      { icon: Webhook, label: "Events: page.created / page.updated / page.deleted" },
      { icon: ShieldCheck, label: "Delivery log is retained for 30 days" },
    ],
  },
  tickets: {
    title: "Bug + feature requests",
    blurb: "Tickets go to the admin queue. Admin replies appear inline here.",
    tips: [
      { icon: LifeBuoy, label: "Priority low/med/high — admin override on review" },
    ],
  },
};

export function SettingsAside({ k }: { k: SettingsKey }) {
  const content = ASIDE[k];
  if (!content) return null;
  return (
    <aside className="space-y-4 xl:sticky xl:top-6 xl:max-h-[calc(100vh-3rem)] xl:overflow-y-auto xl:scrollbar-thin xl:pr-1">
      <div className="rounded-xl border border-border bg-card p-4 space-y-3">
        <div className="flex items-start gap-2">
          <HelpCircle className="size-4 mt-0.5 text-muted-foreground shrink-0" />
          <div className="space-y-1">
            <h3 className="text-sm font-semibold">{content.title}</h3>
            <p className="text-xs text-muted-foreground leading-relaxed">{content.blurb}</p>
          </div>
        </div>
        {content.tips && content.tips.length > 0 && (
          <ul className="space-y-2 pt-2 border-t border-border">
            {content.tips.map((t, i) => {
              const Icon = t.icon;
              return (
                <li key={i} className="flex items-start gap-2 text-xs text-muted-foreground">
                  <Icon className="size-3.5 mt-0.5 shrink-0 text-foreground/60" />
                  <span>{t.label}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {content.links && content.links.length > 0 && (
        <div className="rounded-xl border border-border bg-card p-4 space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Links</h3>
          <ul className="space-y-1.5">
            {content.links.map((l) => (
              <li key={l.href}>
                {l.external ? (
                  <a href={l.href} target="_blank" rel="noopener" className="inline-flex items-center gap-1 text-xs text-foreground/80 hover:text-foreground underline underline-offset-4">
                    <ExternalLink className="size-3" /> {l.label}
                  </a>
                ) : (
                  <Link href={l.href} className="inline-flex items-center gap-1 text-xs text-foreground/80 hover:text-foreground underline underline-offset-4">
                    {l.label}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-[10px] text-muted-foreground/70 pl-1">
        Need more help? <Link href="/dashboard/settings?s=tickets" className="underline underline-offset-4">Open a ticket</Link>.
      </p>
    </aside>
  );
}
