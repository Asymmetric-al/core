import { APP_BASE_PATHS } from "../release/serve-under-paths.mjs";

/**
 * The security headers of the three apps: one list, read by each app's
 * `next.config.ts` in both modes (N6 part 3, control C2). The content policy
 * is nonce-free, because Cache Components prerender each page's shell, and
 * goes out as `Content-Security-Policy-Report-Only` until a release has run
 * with it and its reports are read; then it is enforced.
 *
 * A host from elsewhere is admitted only where a page needs it: the giving
 * hosts on checkout, the map tiles on Mission Control's locations, the older
 * PDF editor on PDF Studio. A policy belongs to the document, so those pages
 * render inside `DocumentPolicyBoundary` (`@asym/auth/document-policy`),
 * which loads a document reached by a client-side link again.
 */

/** Where each app takes its reports, under its own base path. */
export const POLICY_REPORT_PATH = "/api/csp-report";

/** The reporting group the policy names in `report-to`. */
export const POLICY_REPORT_GROUP = "csp";

/**
 * Supabase Storage, by path, on the project's own host only (ruling 1): the
 * public objects for images, the signed upload address for uploads. Never
 * PostgREST, Auth or Realtime, in either mode.
 */
export const STORAGE_PATHS = Object.freeze({
  images: "/storage/v1/object/public/",
  uploads: "/storage/v1/object/upload/sign/",
});

const STRIPE_AND_TURNSTILE = Object.freeze({
  "script-src": [
    "https://js.stripe.com",
    "https://*.js.stripe.com",
    "https://challenges.cloudflare.com",
  ],
  "frame-src": [
    "https://js.stripe.com",
    "https://*.js.stripe.com",
    "https://hooks.stripe.com",
    "https://challenges.cloudflare.com",
  ],
  "connect-src": ["https://api.stripe.com"],
});

const CARTO = [
  "https://basemaps.cartocdn.com",
  "https://*.basemaps.cartocdn.com",
];

const MAP = Object.freeze({
  "img-src": CARTO,
  "connect-src": CARTO,
  "worker-src": ["'self'"],
});

const UNLAYER = Object.freeze({
  "script-src": ["https://editor.unlayer.com"],
  "frame-src": ["https://editor.unlayer.com"],
});

/** A page address may start with its tenant: an id with a sub-role, or, on a name, the sub-role alone. */
const ADDRESS_PREFIX =
  "(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?:~[a-z_]+)?|~[a-z_]+)";

/**
 * The pages that admit a host from elsewhere, by app. `path` is the page's
 * path inside the app; `tenant` says whether its address carries the tenant.
 */
export const POLICY_PAGES = Object.freeze({
  admin: [
    { path: "/pdf", tenant: true, adds: UNLAYER },
    { path: "/mobilize/locations", tenant: true, adds: MAP },
  ],
  donor: [{ path: "/checkout", tenant: false, adds: STRIPE_AND_TURNSTILE }],
  missionary: [],
});

/** The map's worker reads tiles under its own policy, which its file's response carries. */
const MAP_WORKER_FILES = "/maplibre/:file*";

const STORAGE_USE = Object.freeze({
  admin: ["images", "uploads"],
  donor: ["images"],
  missionary: ["images", "uploads"],
});

/** @param {string | undefined} value */
function originOf(value) {
  if (!value) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

/**
 * @param {keyof typeof APP_BASE_PATHS} app
 * @param {{ basePath?: string, env?: Record<string, string | undefined> }} [options]
 */
function basePolicy(app, { basePath = "", env = process.env } = {}) {
  const storage = originOf(env.NEXT_PUBLIC_SUPABASE_URL);
  const sentry = originOf(env.NEXT_PUBLIC_SENTRY_DSN);
  const uses = STORAGE_USE[app];
  return {
    "default-src": ["'self'"],
    "base-uri": ["'self'"],
    "object-src": ["'none'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
    "script-src": [
      "'self'",
      "'unsafe-inline'",
      ...(env.NODE_ENV === "development" ? ["'unsafe-eval'"] : []),
    ],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": [
      "'self'",
      "data:",
      "blob:",
      ...(storage && uses.includes("images")
        ? [`${storage}${STORAGE_PATHS.images}`]
        : []),
    ],
    "connect-src": [
      "'self'",
      ...(sentry ? [sentry] : []),
      ...(storage && uses.includes("uploads")
        ? [`${storage}${STORAGE_PATHS.uploads}`]
        : []),
    ],
    "frame-src": ["'none'"],
    "worker-src": ["blob:"],
    "report-uri": [`${basePath}${POLICY_REPORT_PATH}`],
    "report-to": [POLICY_REPORT_GROUP],
  };
}

/**
 * @param {Record<string, string[]>} policy
 * @param {Readonly<Record<string, readonly string[]>>} adds
 */
function withAdds(policy, adds) {
  const next = { ...policy };
  for (const [directive, sources] of Object.entries(adds)) {
    const kept = (next[directive] ?? []).filter(
      (source) => source !== "'none'",
    );
    next[directive] = [...kept, ...sources];
  }
  return next;
}

/** @param {Record<string, string[]>} policy */
function serialize(policy) {
  return Object.entries(policy)
    .map(([directive, sources]) => `${directive} ${sources.join(" ")}`)
    .join("; ");
}

/**
 * The content policy of one app's documents: the base, or the base with a
 * page's hosts.
 *
 * @param {keyof typeof APP_BASE_PATHS} app
 * @param {{ basePath?: string, env?: Record<string, string | undefined>, page?: string }} [options]
 */
export function contentPolicy(app, options = {}) {
  const base = basePolicy(app, options);
  if (!options.page) return serialize(base);
  const page = POLICY_PAGES[app].find((entry) => entry.path === options.page);
  if (!page) throw new Error(`No policy page ${options.page} in ${app}.`);
  return serialize(withAdds(base, page.adds));
}

/**
 * @param {string} policy
 * @param {string} basePath
 */
function securityHeaders(policy, basePath) {
  return [
    { key: "Content-Security-Policy-Report-Only", value: policy },
    {
      key: "Reporting-Endpoints",
      value: `${POLICY_REPORT_GROUP}="${basePath}${POLICY_REPORT_PATH}"`,
    },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    {
      key: "Permissions-Policy",
      value: "camera=(), microphone=(), geolocation=()",
    },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-DNS-Prefetch-Control", value: "off" },
  ];
}

/** @param {{ path: string, tenant: boolean }} page */
function pageSource(page) {
  return page.tenant
    ? `/:prefix(${ADDRESS_PREFIX})?${page.path}/:rest*`
    : `${page.path}/:rest*`;
}

/**
 * The header rules every app's `headers()` starts with: the fixed headers
 * and the base policy on every path, then each policy page's policy, which
 * replaces the base there (Next.js keeps the last value a path is given).
 * Rules an app adds after these, such as a protected link's referrer rule,
 * win in the same way.
 *
 * @param {keyof typeof APP_BASE_PATHS} app
 * @param {{ basePath?: string, env?: Record<string, string | undefined> }} [options]
 */
export function securityHeaderRules(app, options = {}) {
  if (!Object.hasOwn(STORAGE_USE, app)) {
    throw new Error(`Unknown app for securityHeaderRules: ${String(app)}`);
  }
  const basePath = options.basePath ?? "";
  const policyHeader = (/** @type {string | undefined} */ page) => [
    {
      key: "Content-Security-Policy-Report-Only",
      value: contentPolicy(app, { ...options, page }),
    },
  ];
  return [
    {
      source: "/(.*)",
      headers: securityHeaders(contentPolicy(app, options), basePath),
    },
    ...POLICY_PAGES[app].map((page) => ({
      source: pageSource(page),
      headers: policyHeader(page.path),
    })),
    ...(app === "admin"
      ? [
          {
            source: MAP_WORKER_FILES,
            headers: policyHeader("/mobilize/locations"),
          },
        ]
      : []),
  ];
}
