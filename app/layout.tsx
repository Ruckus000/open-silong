// wrathnote: rebrand Silong -> WrathNote (P4)
import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { Inter, Fraunces } from "next/font/google";
import RootProviders from "./providers";
import { HeadHints } from "@/shared/components/HeadHints";
import { InstallPrompt } from "@/shared/components/InstallPrompt";
import { AnalyticsBeacon } from "@/shared/components/AnalyticsBeacon";
import { GoogleAnalytics } from "@/shared/components/GoogleAnalytics";
import "./globals.css";
import { siteUrlFromEnv } from "@/shared/lib/siteUrl";

const inter = Inter({
  subsets: ["latin"],
  // Single variable font file covers every weight 100-900 — saves the
  // multi-weight preload bandwidth and silences the "preloaded but not
  // used within a few seconds" browser warning that fires when one
  // weight's woff2 isn't touched in first paint.
  variable: "--font-inter",
  display: "swap",
});

const fraunces = Fraunces({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-fraunces",
  display: "swap",
  // Opt-in only — applied per-page via `font: "serif"` user setting and
  // a handful of marketing surfaces. Preloading it on every route burns
  // bandwidth + trips the "preloaded but not used" browser warning on
  // typical sans-only pages (dashboard, inbox, settings, …).
  preload: false,
});

// Resolved from env so clones get their OWN absolute og/canonical URLs
// without forking: NEXT_PUBLIC_SITE_URL, else Vercel's auto-injected
// VERCEL_PROJECT_PRODUCTION_URL / VERCEL_URL. The localhost fallback only
// applies to a local build with no env at all — it must never be a real
// third-party domain, or a clone would advertise someone else's site as
// its canonical URL.
const SITE_URL = siteUrlFromEnv() ?? "http://localhost:3000";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "WrathNote — private team workspace",
    template: "%s · WrathNote",
  },
  description:
    "WrathNote is a private team workspace: block-based pages, databases, sharing, comments, and snapshots.",
  authors: [{ name: "WrathNote" }],
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.svg", type: "image/svg+xml" },
      { url: "/favicon.ico", sizes: "any" },
    ],
    apple: "/apple-touch-icon.png",
    other: [{ rel: "mask-icon", url: "/logo-mark-fill-black.svg", color: "#f08a40" }],
  },
  appleWebApp: {
    capable: true,
    title: "WrathNote",
    statusBarStyle: "default",
  },
  openGraph: {
    title: "WrathNote — private team workspace",
    description: "A private team workspace. Block-based, real-time.",
    type: "website",
    url: SITE_URL,
    siteName: "WrathNote",
    images: [{ url: "/banner-dark.png", width: 1200, height: 630 }],
  },
  twitter: {
    card: "summary_large_image",
    title: "WrathNote — private team workspace",
    description: "A private team workspace. Block editor, databases, sharing.",
    images: ["/banner-dark.png"],
  },
  verification: {
    google: "cIVgVzi0xUCpY-4p2HRfbJpvllEnbGu8poddkl3qFng",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f08a40" },
    { media: "(prefers-color-scheme: dark)", color: "#1a1d24" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning className={`${inter.variable} ${fraunces.variable}`}>
      <HeadHints />
      <body>
        <div id="root">
          <RootProviders>
            <Suspense fallback={null}>{children}</Suspense>
          </RootProviders>
        </div>
        <InstallPrompt />
        {/* Cookieless visitor beacon + GA4 — both self-skip /dashboard and
            non-page routes, so analytics load only on public
            marketing/share/site traffic. */}
        <Suspense fallback={null}>
          <AnalyticsBeacon />
          <GoogleAnalytics />
        </Suspense>
      </body>
    </html>
  );
}
