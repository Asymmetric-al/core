import { parseTenantAddress } from "@asym/auth/tenant-address";
import { isWebStudioPagePath } from "@asym/auth/web-studio";
import type { NextRequest } from "next/server";

import { runProxy } from "./lib/proxy-pipeline";

export async function proxy(request: NextRequest) {
  if (isWebStudioPagePath(request.nextUrl.pathname)) {
    request.headers.set("x-asym-web-studio-search", request.nextUrl.search);
  }

  return await runProxy(request, parseTenantAddress);
}

export const config = {
  matcher: [
    "/",
    // Every path the app can answer runs the proxy, pages and API routes
    // alike, whatever the path ends in: a dynamic route answers
    // `/contributions/x.json` and `/api/x/y.json` too, and a request that
    // skipped the proxy would keep the scope headers the client sent (plan
    // 5.1, 5.2; council round 1: WP2a F5 and WP2b A3). Exactly these paths
    // answer without it (council round 2, AR7):
    // - `/_next/*`: Next.js's own assets; `/api/monitoring`: the error tunnel;
    // - `/maplibre/*`: the files of `public/maplibre`, the app's one public
    //   folder, and the global not-found page for any other path there;
    // - one file name at the root with a static extension: the app icon
    //   (`/icon.svg`), and the global not-found page for any other
    //   (`/favicon.ico`, `/robots.txt`, `/x.json`): no page route has a
    //   dynamic segment at the root.
    // None of them renders a layout or reads a header the proxy sets.
    "/((?!_next/(?:(?:(?:\\.?(?:[^/.%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))|\\.\\.(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd])))(?:[^/%\\\\]|%(?:20|28|29|2[BbCc]|3[Aa]|40|5[BbDd]))*)(?:/|$))*$|maplibre/|api/monitoring$|[^/]+\\.(?:ico|svg|png|jpg|jpeg|gif|webp|webmanifest|json|txt|xml)$).*)",
    {
      source: "/:path*",
      has: [{ type: "header", key: "service-worker" }],
    },
  ],
};
