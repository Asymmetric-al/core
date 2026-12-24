import "@asym/env";
import { POLICY_PAGE_PATHS } from "@asym/auth/policy-pages";
import { PortalSegmentBoundary } from "@asym/auth/portal-document";
import { DocumentPolicyBoundary } from "@asym/auth/tenant-navigation";
import { siteConfig } from "@asym/config/site";
import { QueryProvider } from "@asym/database/providers";
import { MotionProvider } from "@asym/lib/motion-provider";
import { FragmentHistory } from "@asym/ui/components/fragment-history";
import { ScopeReloadNotices } from "@asym/ui/components/scope-reload-notices";
import { Toaster } from "@asym/ui/components/shadcn/sonner";
import { TooltipProvider } from "@asym/ui/components/shadcn/tooltip";
import { fontVariables } from "@asym/ui/fonts";
import { SessionRetainedDraftProvider } from "@asym/ui/hooks";
import { ThemeProvider } from "@asym/ui/lib/theme-provider";
import { NuqsAdapter } from "nuqs/adapters/next/app";

import type { Metadata, Viewport } from "next";

import { OpenPolicyProvider } from "@/components/providers/openpolicy-provider";

import "./globals.css";

export const metadata: Metadata = {
  formatDetection: {
    email: false,
    address: false,
    telephone: false,
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#020617" },
  ],
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang={siteConfig.language} suppressHydrationWarning>
      <head>
        <meta name="theme-color" content="#ffffff" />
      </head>
      <body className={`${fontVariables} font-sans antialiased`}>
        <ThemeProvider
          attribute="class"
          defaultTheme="light"
          forcedTheme="light"
          enableSystem={false}
          storageKey="donor-theme"
          disableTransitionOnChange
        >
          <div className="app-root">
            <TooltipProvider delay={0}>
              <QueryProvider>
                <MotionProvider>
                  {/* Do not wrap this tree in <Suspense>: a boundary here drops
                      every donor route out of the static shell, so public HTML
                      ships inside <div hidden> and only appears once inline JS
                      runs. Pinned by
                      tests/unit/apps/donor/static-shell-contract.test.ts. */}
                  <NuqsAdapter>
                    <SessionRetainedDraftProvider>
                      <OpenPolicyProvider>
                        {/* Crossing into or out of the donor portal is one
                            document load at its source (AL-2675, BR2). */}
                        <ScopeReloadNotices>
                          <PortalSegmentBoundary>
                            <DocumentPolicyBoundary
                              pages={POLICY_PAGE_PATHS.donor}
                            >
                              {children}
                            </DocumentPolicyBoundary>
                          </PortalSegmentBoundary>
                        </ScopeReloadNotices>
                      </OpenPolicyProvider>
                    </SessionRetainedDraftProvider>
                  </NuqsAdapter>
                </MotionProvider>
              </QueryProvider>
            </TooltipProvider>
            <FragmentHistory />
            <Toaster />
          </div>
        </ThemeProvider>
      </body>
    </html>
  );
}
