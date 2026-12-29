import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { isProtectedActionDoorwayPath } from "./protected-action-doorway";
import { isListedRouteMatch, matchesProtectedPrefix } from "./route-matching";
import { stripTenantAddress } from "./tenant-address";

const API_ROOTS = ["/api", "/web-studio/api", "/eve"];

const RETRY_AFTER_SECONDS = "5";

const STYLE = `:root{color-scheme:light dark;--background:oklch(0.985 0.002 265);--foreground:oklch(0.145 0.015 265);--muted-foreground:oklch(0.45 0.008 265);--border:oklch(0.915 0.003 265);--ring:oklch(0.205 0.015 265);--radius:1rem}@media (prefers-color-scheme:dark){:root{--background:oklch(0.145 0.015 265);--foreground:oklch(0.94 0.002 265);--muted-foreground:oklch(0.6 0.005 265);--border:oklch(0.28 0.008 265);--ring:oklch(0.94 0.002 265)}}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--background);color:var(--foreground);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}main{width:100%;max-width:400px;border:1px solid var(--border);border-radius:var(--radius);padding:24px;display:flex;flex-direction:column;gap:16px}h1{margin:0;font-size:20px;font-weight:600}p{margin:0;color:var(--muted-foreground)}:focus-visible{outline:2px solid var(--ring);outline-offset:2px}a{color:var(--foreground)}`;

const TITLE = "We can’t open this page right now";

const PAGE_BODY = `<h1>${TITLE}</h1><p>Wait a moment, then try again. Opening this page didn’t change anything you saved.</p><p><a href="">Try again</a></p>`;

const MAILED_LINK_BODY = `<h1>${TITLE}</h1><p>Wait a moment, then open your link again. This visit didn’t use it up.</p>`;

const HTML_RANGE = /^\s*text\/html\s*(?:;|$)/i;
const REFUSED_RANGE = /;\s*q=0(?:\.0*)?\s*(?:;|$)/i;

function acceptsHtml(accept: string | null): boolean {
  return (accept ?? "")
    .split(",")
    .some((range) => HTML_RANGE.test(range) && !REFUSED_RANGE.test(range));
}

export function isPageLoad({ method, headers, nextUrl }: NextRequest): boolean {
  if (method !== "GET" && method !== "HEAD") {
    return false;
  }

  const pathname = stripTenantAddress(nextUrl.pathname);

  if (isListedRouteMatch(pathname, API_ROOTS, matchesProtectedPrefix)) {
    return false;
  }

  const destination = headers.get("sec-fetch-dest");

  return destination === null
    ? acceptsHtml(headers.get("accept"))
    : destination === "document";
}

function newNonce(): string {
  return btoa(
    String.fromCodePoint(...crypto.getRandomValues(new Uint8Array(16))),
  );
}

export function sessionUnavailablePage({
  method,
  nextUrl,
}: NextRequest): NextResponse {
  const nonce = newNonce();

  const body = isProtectedActionDoorwayPath(nextUrl.pathname)
    ? MAILED_LINK_BODY
    : PAGE_BODY;

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>${TITLE}</title><style nonce="${nonce}">${STYLE}</style></head><body><main>${body}</main></body></html>`;

  return new NextResponse(method === "HEAD" ? null : html, {
    status: 503,
    headers: {
      ...SESSION_CACHE_HEADERS,
      "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      "Content-Type": "text/html; charset=utf-8",
      "Retry-After": RETRY_AFTER_SECONDS,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
