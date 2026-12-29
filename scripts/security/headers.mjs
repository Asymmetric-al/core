import {
  POLICY_PAGE_PATHS,
  POLICY_REPORT_PATH,
} from "../../packages/auth/policy-pages.mjs";

export { POLICY_REPORT_PATH } from "../../packages/auth/policy-pages.mjs";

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

const ADDRESS_PREFIX =
  "(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?:~[a-z_]+)?|~[a-z_]+)";

const PAGE_HOSTS = Object.freeze({
  "/pdf": UNLAYER,
  "/mobilize/locations": MAP,
  "/checkout": STRIPE_AND_TURNSTILE,
});

/** @param {keyof typeof POLICY_PAGE_PATHS} app The app whose policy pages are listed. */
function policyPagesOf(app) {
  return Object.freeze(
    POLICY_PAGE_PATHS[app].map((path) => {
      const adds = PAGE_HOSTS[/** @type {keyof typeof PAGE_HOSTS} */ (path)];

      if (!adds) {
        throw new Error(`No hosts for the policy page ${path}.`);
      }

      return Object.freeze({ path, tenant: app !== "donor", adds });
    }),
  );
}

export const POLICY_PAGES = Object.freeze({
  admin: policyPagesOf("admin"),
  donor: policyPagesOf("donor"),
  missionary: policyPagesOf("missionary"),
});

const VIDEO_PAGES =
  "/((?!(?:admin|api|auth|care|checkout|choose-organization|cookies|donor-dashboard|forgot-password|funds|help|home|index|invite|lang|login|maplibre|missionary|no-access|operator|privacy|projects|register|sign|terms|web-studio|workers)(?:/|$)|(?:give|missionaries)/.+)[a-z0-9/-]*)";

const VIDEO_PLAYERS = Object.freeze({
  "frame-src": ["https://www.youtube-nocookie.com", "https://player.vimeo.com"],
});

const MAP_WORKER_FILES = "/maplibre/:file*";

const PERMISSIONS = Object.freeze({
  camera: "()",
  microphone: "()",
  geolocation: "()",
  "interest-cohort": "()",
  "browsing-topics": "()",
});

/** @type {Readonly<Record<string, Readonly<Record<string, string>>>>} */
const PAGE_PERMISSIONS = Object.freeze({
  "/mobilize/locations": Object.freeze({ geolocation: "(self)" }),
});

/** @param {string} [page] The policy page whose own permissions are added, if any. */
function permissionsPolicy(page) {
  const features = { ...PERMISSIONS, ...(page && PAGE_PERMISSIONS[page]) };

  return Object.entries(features)
    .map(([feature, allowed]) => `${feature}=${allowed}`)
    .join(", ");
}

const STORAGE_USE = Object.freeze({
  admin: ["images", "uploads"],
  donor: ["images"],
  missionary: ["images", "uploads"],
});

/** @param {string | undefined} value A configured address, such as the Supabase URL. */
function originOf(value) {
  if (!value) {
    return null;
  }

  let url;

  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return null;
  }

  if (url.hostname.includes("*")) {
    throw new Error(
      `A configured address names a wildcard host (${url.hostname}); the content policy admits exact hosts only.`,
    );
  }

  return url.origin;
}

/**
 * @param {keyof typeof import("../release/serve-under-paths.mjs").APP_BASE_PATHS} app The app the policy is for.
 * @param {{ basePath?: string, env?: Record<string, string | undefined> }} [options] The base path the report address sits under, and the environment the Supabase URL is read from.
 */
function basePolicy(app, { basePath = "", env = process.env } = {}) {
  const storage = originOf(env.NEXT_PUBLIC_SUPABASE_URL);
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
      ...(storage && uses.includes("uploads")
        ? [`${storage}${STORAGE_PATHS.uploads}`]
        : []),
    ],
    "frame-src": ["'none'"],
    "worker-src": app === "donor" ? ["'none'"] : ["blob:"],
    "report-uri": [`${basePath}${POLICY_REPORT_PATH}`],
  };
}

/**
 * @param {Record<string, string[]>} policy The policy to extend.
 * @param {Readonly<Record<string, readonly string[]>>} adds The sources each directive admits on top of it, replacing a directive's 'none'.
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

/** @param {Record<string, string[]>} policy The directives and their sources. */
function serialize(policy) {
  return Object.entries(policy)
    .map(([directive, sources]) => `${directive} ${sources.join(" ")}`)
    .join("; ");
}

/**
 * @param {keyof typeof import("../release/serve-under-paths.mjs").APP_BASE_PATHS} app The app the policy is for.
 * @param {{ basePath?: string, env?: Record<string, string | undefined>, page?: string }} [options] The base path, the environment, and the policy page the policy is for, if any.
 */
export function contentPolicy(app, options = {}) {
  const base = basePolicy(app, options);

  if (!options.page) {
    return serialize(base);
  }

  const page = POLICY_PAGES[app].find((entry) => entry.path === options.page);

  if (!page) {
    throw new Error(`No policy page ${options.page} in ${app}.`);
  }

  return serialize(withAdds(base, page.adds));
}

/** @param {string} policy The serialized content policy. */
function securityHeaders(policy) {
  return [
    { key: "Content-Security-Policy-Report-Only", value: policy },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: permissionsPolicy() },
    { key: "X-Frame-Options", value: "DENY" },
    { key: "X-DNS-Prefetch-Control", value: "off" },
  ];
}

/** @param {{ path: string, tenant: boolean }} page The policy page, and whether it sits under a tenant address prefix. */
function pageSource(page) {
  return page.tenant
    ? `/:prefix(${ADDRESS_PREFIX})?${page.path}/:rest*`
    : `${page.path}/:rest*`;
}

/**
 * @param {keyof typeof import("../release/serve-under-paths.mjs").APP_BASE_PATHS} app The app whose header rules are built.
 * @param {{ basePath?: string, env?: Record<string, string | undefined> }} [options] The base path the report address sits under, and the environment.
 */
export function securityHeaderRules(app, options = {}) {
  if (!Object.hasOwn(STORAGE_USE, app)) {
    throw new Error(`Unknown app for securityHeaderRules: ${String(app)}`);
  }

  const policyHeader = (/** @type {string | undefined} */ page) => [
    {
      key: "Content-Security-Policy-Report-Only",
      value: contentPolicy(app, { ...options, page }),
    },
  ];

  return [
    {
      source: "/(.*)",
      headers: securityHeaders(contentPolicy(app, options)),
    },
    ...(app === "donor"
      ? [
          {
            source: VIDEO_PAGES,
            headers: [
              {
                key: "Content-Security-Policy-Report-Only",
                value: serialize(
                  withAdds(basePolicy(app, options), VIDEO_PLAYERS),
                ),
              },
            ],
          },
        ]
      : []),
    ...POLICY_PAGES[app].map((page) => ({
      source: pageSource(page),
      headers: [
        ...policyHeader(page.path),
        ...(Object.hasOwn(PAGE_PERMISSIONS, page.path)
          ? [{ key: "Permissions-Policy", value: permissionsPolicy(page.path) }]
          : []),
      ],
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
