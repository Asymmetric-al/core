import { isLoopbackDatabaseUrl } from "../../../packages/env/src/database-url.mjs";

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

function trimmedText(value) {
  return typeof value === "string" ? value.trim() : "";
}

export function loopbackHttpUrl(value, fallback) {
  const candidate = trimmedText(value);
  const otherwise = String(fallback);

  if (!candidate) {
    return otherwise;
  }

  try {
    const url = new URL(candidate);

    return ["http:", "https:"].includes(url.protocol) &&
      LOOPBACK_HOSTNAMES.has(url.hostname)
      ? candidate
      : otherwise;
  } catch {
    return otherwise;
  }
}

export function loopbackDatabaseUrl(value, fallback) {
  const candidate = trimmedText(value);

  return candidate && isLoopbackDatabaseUrl(candidate)
    ? candidate
    : String(fallback);
}

export const LOCAL_SUPABASE_URL = loopbackHttpUrl(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  "http://127.0.0.1:54321",
);

export const LOCAL_DATABASE_URL = loopbackDatabaseUrl(
  process.env.SUPABASE_DB_URL,
  "postgresql://postgres:postgres@127.0.0.1:54322/postgres",
);

export const LOCAL_ADMIN_URL = "http://127.0.0.1:3030";
export const LOCAL_DONOR_URL = "http://127.0.0.1:3000";

export const LOCAL_PLAYWRIGHT_DONOR_URL = loopbackHttpUrl(
  process.env.PLAYWRIGHT_BASE_URL,
  "http://127.0.0.1:3005",
);

export const LOCAL_PLAYWRIGHT_ADMIN_URL = loopbackHttpUrl(
  process.env.PLAYWRIGHT_ADMIN_BASE_URL,
  "http://127.0.0.1:3030",
);

function portOr(value, fallback) {
  const candidate = trimmedText(value);

  return /^[1-9]\d*$/.test(candidate) && Number(candidate) <= 65_535
    ? candidate
    : String(fallback);
}

export function strictLocalE2eUrls(env = process.env) {
  return {
    admin: loopbackHttpUrl(
      env.PLAYWRIGHT_ADMIN_BASE_URL,
      `http://localhost:${portOr(env.PLAYWRIGHT_ADMIN_PORT, "3030")}`,
    ),
    donor: loopbackHttpUrl(
      env.PLAYWRIGHT_BASE_URL,
      loopbackHttpUrl(
        env.PLAYWRIGHT_DONOR_BASE_URL,
        `http://localhost:${portOr(env.PLAYWRIGHT_PORT, "3005")}`,
      ),
    ),
  };
}

export const LOCAL_PAYLOAD_SECRET = "payload-local-dev-secret";

export const DEMO_PUBLIC_TENANT_ID = "00000000-0000-0000-0000-000000000001";
export const DEMO_PUBLIC_TENANT_SLUG = "give-hope-demo";
export const DEMO_ADMIN_USER_ID = "11111111-1111-1111-1111-111111111111";
export const DEMO_ADMIN_EMAIL = "demo-owner@givehope.test";
export const DEMO_ADMIN_PASSWORD = "demo-password";

export const SECOND_PUBLIC_TENANT_ID = "00000000-0000-0000-0000-000000000002";
export const SECOND_PUBLIC_TENANT_SLUG = "second-demo";
export const SECOND_PUBLIC_TENANT_NAME = "Second Local Demo Organization";

export const LOCAL_SEED_SLUGS = {
  draftPage: "local-cms-draft-preview",
  homePage: "local-cms-home",
};

export const FIXTURE_MEDIA_ALT = "Local CMS Demo Image";
export const FIXTURE_NAVIGATION_LABEL = "Main Navigation";

export const SEED_SITES_SQL = `
  SELECT coalesce(json_agg(json_build_object(
           'id', s.id,
           'tenantId', s.tenant_id,
           'isDefault', s.is_default,
           'mediaId', md5(s.tenant_id::text || ':cms-media')::uuid
         ) ORDER BY s.tenant_id, s.is_default DESC, s.id), '[]'::json)::text
    FROM public.sites s;
`;

export const EDITORIAL_COLLECTIONS = [
  "site-presentations",
  "pages",
  "navigation",
  "media",
];

export const LOCAL_ENV_DEFAULTS = {
  NODE_ENV: "development",
  NEXT_PUBLIC_SUPABASE_URL: LOCAL_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "",
  SUPABASE_DB_URL: LOCAL_DATABASE_URL,
  PAYLOAD_DATABASE_URI: LOCAL_DATABASE_URL,
  PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
  PAYLOAD_SECRET: LOCAL_PAYLOAD_SECRET,
  CMS_BASE_URL: LOCAL_ADMIN_URL,
  NEXT_PUBLIC_DONOR_URL: LOCAL_DONOR_URL,
  DONOR_APP_URL: LOCAL_DONOR_URL,
  ALLOW_DEMO_ACCOUNTS: "true",
  DEMO_ONLY_LOGIN: "false",
  DEMO_ADMIN_EMAIL,
  DEMO_PASSWORD: DEMO_ADMIN_PASSWORD,
  E2E_AUTH_BYPASS: "false",
  PLAYWRIGHT_BASE_URL: LOCAL_PLAYWRIGHT_DONOR_URL,
  PLAYWRIGHT_ADMIN_BASE_URL: LOCAL_PLAYWRIGHT_ADMIN_URL,
  CMS_WEB_STUDIO_NATIVE_PAGES: "true",
  CMS_WEB_STUDIO_NATIVE_NAVIGATION: "true",
  CMS_WEB_STUDIO_NATIVE_MEDIA: "true",
  CMS_LOCAL_DEFAULT_TENANT_SLUG: DEMO_PUBLIC_TENANT_SLUG,
};

export const REQUIRED_LOCAL_ENV_KEYS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SUPABASE_DB_URL",
  "PAYLOAD_DATABASE_URI",
  "PAYLOAD_DISABLE_SCHEMA_PUSH",
  "PAYLOAD_SECRET",
  "CMS_BASE_URL",
  "NEXT_PUBLIC_DONOR_URL",
  "DONOR_APP_URL",
  "ALLOW_DEMO_ACCOUNTS",
  "DEMO_ADMIN_EMAIL",
  "DEMO_PASSWORD",
  "E2E_AUTH_BYPASS",
  "CMS_LOCAL_DEFAULT_TENANT_SLUG",
];

export function createLexicalRichText(text) {
  return {
    root: {
      type: "root",
      children: [
        {
          type: "paragraph",
          children: [
            {
              type: "text",
              detail: 0,
              format: 0,
              mode: "normal",
              style: "",
              text,
              version: 1,
            },
          ],
          direction: null,
          format: "",
          indent: 0,
          textFormat: 0,
          textStyle: "",
          version: 1,
        },
      ],
      direction: null,
      format: "",
      indent: 0,
      version: 1,
    },
  };
}

export function createLocalPageLayout({ headline, mediaId, variant }) {
  const prefix = variant === "project" ? "Project" : "Local CMS";

  return [
    {
      blockType: "hero",
      eyebrow: "Local Web Studio",
      headline,
      subheading:
        "Seeded content that proves Payload CMS, public endpoints, preview, and donor rendering work without hosted services.",
      backgroundImage: mediaId,
      primaryCtaLabel: "Give locally",
      primaryCtaHref: "/#support-our-ministry",
    },
    {
      blockType: "rich-text",
      heading: `${prefix} overview`,
      body: createLexicalRichText(
        "This section is generated by the local CMS seed and is safe to edit, preview, publish, reset, and recreate.",
      ),
    },
    {
      blockType: "call-to-action",
      headline: "Continue the local CMS proof",
      copy: "This CTA is sanitized by the public CMS serializer and resolves through local routes.",
      buttonLabel: "Open Web Studio",
      buttonHref: "/web-studio",
      openInNewTab: false,
    },
    {
      blockType: "impact-stats",
      heading: "Local proof points",
      items: [
        {
          label: "Seeded templates",
          value: "4",
          description: "Standard, giving, project, and ministry update.",
        },
        {
          label: "Local tenant",
          value: "1",
          description: "Loopback host resolution maps to give-hope-demo.",
        },
      ],
    },
  ];
}

export const CMS_SCOPE = {
  locale: "en",
  slug: "scope-story",
  sites: {
    A1: {
      siteId: "5b53f899-8988-6455-fb3d-bb9fe896184c",
      tenantId: SECOND_PUBLIC_TENANT_ID,
      host: "harbor-light-mission.localhost",
      marker: "HarborJuniper",
      mediaId: "13440000-0000-4000-8000-000000000001",
    },
    A2: {
      siteId: "fb579386-29aa-f665-03e5-84adfaaff133",
      tenantId: SECOND_PUBLIC_TENANT_ID,
      host: "scope-partners.localhost",
      marker: "PartnersWillow",
      mediaId: "13440000-0000-4000-8000-000000000002",
    },
    B1: {
      siteId: "ffbeafc8-f85f-a2c9-5493-d62f5003e3b8",
      tenantId: DEMO_PUBLIC_TENANT_ID,
      host: "give-hope-demo.localhost",
      marker: "HopeCypress",
      mediaId: "13440000-0000-4000-8000-000000000003",
    },
  },
  people: {
    staffA: {
      id: "33333333-3333-3333-3333-333333333333",
      email: "admin@harborlight.test",
      staff: [SECOND_PUBLIC_TENANT_ID],
    },
    staffB: {
      id: DEMO_ADMIN_USER_ID,
      email: DEMO_ADMIN_EMAIL,
      staff: [DEMO_PUBLIC_TENANT_ID],
    },
    both: {
      id: "13440000-0000-4000-8000-000000000004",
      email: "studio-editor@harborlight.test",
      staff: [SECOND_PUBLIC_TENANT_ID, DEMO_PUBLIC_TENANT_ID],
    },
    donor: {
      id: "44444444-4444-4444-4444-444444444444",
      email: "two-organizations@donors.test",
      staff: [],
    },
  },
};
