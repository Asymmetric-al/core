import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  SOLE_ENTRY_ALLOWLIST,
  collectCmsPublicSoleEntryViolationsFromSources,
  collectCmsPublicSoleEntryViolationsFromSource,
  isPublicCodePath,
  isSoleEntryAllowlisted,
} from "../../../scripts/verify/cms-public-sole-entry.mjs";

const PUBLIC_ROUTE_FILE = "apps/admin/app/api/cms/public/example/route.ts";
const PUBLIC_MODULE_FILE = "apps/admin/src/cms/public/example.ts";
const READER_FILE = "apps/admin/src/cms/public/published-content-reader.ts";
const RESOLVER_FILE = "apps/admin/src/cms/public/resolve-tenant.ts";
const STAFF_FILE = "apps/admin/src/cms/collections/pages.ts";

function repoFile(relativePath: string) {
  return readFileSync(
    fileURLToPath(new URL(`../../../${relativePath}`, import.meta.url)),
    "utf-8",
  );
}

describe("public code path scoping", () => {
  it("covers the public route handlers, public server modules, and donor public surface", () => {
    expect(isPublicCodePath(PUBLIC_ROUTE_FILE)).toBe(true);
    expect(isPublicCodePath(PUBLIC_MODULE_FILE)).toBe(true);
    // Synthetic path: an ungrouped file directly under (public)/. This case
    // stays covered because the shape is still legal input to isPublicCodePath.
    expect(isPublicCodePath("apps/donor/app/(public)/page.tsx")).toBe(true);
    expect(isPublicCodePath("apps/donor/lib/cms/example.ts")).toBe(true);
    // Nested route groups under (public) must stay inside the choke point.
    expect(
      isPublicCodePath("apps/donor/app/(public)/(solid)/privacy/page.tsx"),
    ).toBe(true);
    expect(
      isPublicCodePath(
        "apps/donor/app/(public)/(solid)/[[...cmsSlug]]/page.tsx",
      ),
    ).toBe(true);
  });

  it("leaves staff/admin Payload reads unaffected", () => {
    expect(isPublicCodePath(STAFF_FILE)).toBe(false);
    expect(
      collectCmsPublicSoleEntryViolationsFromSource(
        STAFF_FILE,
        'const docs = await payload.find({ collection: "pages", overrideAccess: true });\n',
      ),
    ).toEqual([]);
  });

  it("empties the allowlist after WP6 part 2a retires the prototype public reader and tenant resolver", () => {
    expect(SOLE_ENTRY_ALLOWLIST).toEqual([]);
    expect(isSoleEntryAllowlisted(READER_FILE)).toBe(false);
    expect(isSoleEntryAllowlisted(RESOLVER_FILE)).toBe(false);
    expect(isSoleEntryAllowlisted(PUBLIC_MODULE_FILE)).toBe(false);
  });
});

describe("raw Payload reads in public paths fail the lint", () => {
  it("flags payload.find in a public route and points to packages/api/src/cms/public after WP6 part 2a", () => {
    const violations = collectCmsPublicSoleEntryViolationsFromSource(
      PUBLIC_ROUTE_FILE,
      [
        "export async function GET() {",
        '  const result = await payload.find({ collection: "pages" });',
        "  return result;",
        "}",
      ].join("\n"),
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(`${PUBLIC_ROUTE_FILE}:2`);
    expect(violations[0]).toContain("packages/api/src/cms/public");
  });

  it("flags payload.findByID, payload.db escapes, and aliased collection reads", () => {
    expect(
      collectCmsPublicSoleEntryViolationsFromSource(
        PUBLIC_MODULE_FILE,
        'await payload.findByID({ collection: "pages", id });\n',
      ),
    ).toHaveLength(1);

    expect(
      collectCmsPublicSoleEntryViolationsFromSource(
        PUBLIC_MODULE_FILE,
        "const rows = await payload.db.drizzle.select();\n",
      ),
    ).toHaveLength(1);

    expect(
      collectCmsPublicSoleEntryViolationsFromSource(
        PUBLIC_MODULE_FILE,
        'const result = await client.find({ collection: "navigation" });\n',
      ),
    ).toHaveLength(1);
  });

  it("flags payload-suffixed aliases that would evade the bare-payload rule", () => {
    for (const receiver of ["adminpayload", "admin_payload", "adminPayload"]) {
      expect(
        collectCmsPublicSoleEntryViolationsFromSource(
          PUBLIC_MODULE_FILE,
          `const result = await ${receiver}.find({ collection: "pages" });\n`,
        ),
        receiver,
      ).toHaveLength(1);
    }
  });

  it("flags a multiline aliased collection read", () => {
    const violations = collectCmsPublicSoleEntryViolationsFromSource(
      PUBLIC_MODULE_FILE,
      [
        "const result = await client.find({",
        '  collection: "navigation",',
        "  limit: 1,",
        "});",
      ].join("\n"),
    );

    expect(violations.length).toBeGreaterThanOrEqual(1);
    expect(violations[0]).toContain("[aliased-collection-read]");
  });

  it("flags an aliased read when nested options precede collection", () => {
    const violations = collectCmsPublicSoleEntryViolationsFromSource(
      PUBLIC_MODULE_FILE,
      [
        "const result = await client.find({",
        "  where: { tenant: { equals: 1 } },",
        '  collection: "pages",',
        "});",
      ].join("\n"),
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("[aliased-collection-read]");
  });

  it("flags an aliased read whose options are stored in a variable", () => {
    const violations = collectCmsPublicSoleEntryViolationsFromSource(
      PUBLIC_MODULE_FILE,
      [
        'const options = { collection: "pages" };',
        "const result = await client.find(options);",
      ].join("\n"),
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(`${PUBLIC_MODULE_FILE}:2`);
    expect(violations[0]).toContain("[aliased-collection-read]");
  });

  it("flags an aliased read whose collection options are spread", () => {
    const violations = collectCmsPublicSoleEntryViolationsFromSource(
      PUBLIC_MODULE_FILE,
      [
        'const options = { collection: "pages" };',
        "const result = await client.find({ ...options });",
      ].join("\n"),
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(`${PUBLIC_MODULE_FILE}:2`);
    expect(violations[0]).toContain("[aliased-collection-read]");
  });

  it("flags overrideAccess: true anywhere in a public path", () => {
    const violations = collectCmsPublicSoleEntryViolationsFromSource(
      PUBLIC_ROUTE_FILE,
      "const options = { overrideAccess: true };\n",
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("[override-access-true]");
  });

  it("does not flag plain array .find callbacks", () => {
    expect(
      collectCmsPublicSoleEntryViolationsFromSource(
        PUBLIC_MODULE_FILE,
        "const item = docs.find((doc) => doc.id === id);\n",
      ),
    ).toEqual([]);
  });
});

describe("imports reachable from public code paths", () => {
  it("checks shared cycles once per rule and keeps route checks off module-only imports", () => {
    const shared = "apps/admin/src/cms/shared.ts";
    const moduleOnly = "apps/admin/src/cms/module-only.ts";

    const sources = new Map([
      [PUBLIC_MODULE_FILE, 'import "../shared";\nimport "../module-only";'],
      [PUBLIC_ROUTE_FILE, 'export * from "@/src/cms/shared";'],
      [
        shared,
        [
          'import "@/app/api/cms/public/example/route";',
          'payload.find({ collection: "pages" });',
          'fetch("/api/cms/public/pages");',
        ].join("\n"),
      ],
      [
        moduleOnly,
        'client.schema("cms");\nconst opts = { overrideAccess: true };',
      ],
    ]);

    const violations = collectCmsPublicSoleEntryViolationsFromSources(
      [PUBLIC_MODULE_FILE, PUBLIC_ROUTE_FILE],
      sources,
    );

    expect(violations).toEqual([
      expect.stringContaining(`${shared}:2:`),
      expect.stringContaining(`${moduleOnly}:2:`),
      expect.stringContaining(`${shared}:3:`),
    ]);
  });

  it("flags a raw Payload read in an app-local imported helper", () => {
    const helperFile = "apps/admin/src/cms/unsafe-public-helper.ts";

    const sources = new Map([
      [
        PUBLIC_ROUTE_FILE,
        'import { unsafeRead } from "@/src/cms/unsafe-public-helper";\nexport const GET = unsafeRead;\n',
      ],
      [
        helperFile,
        'export async function unsafeRead() {\n  return payload.find({ collection: "pages" });\n}\n',
      ],
    ]);

    const violations = collectCmsPublicSoleEntryViolationsFromSources(
      [PUBLIC_ROUTE_FILE],
      sources,
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(`${helperFile}:2`);
    expect(violations[0]).toContain("[payload-local-api-read]");
  });

  it("flags a raw Payload read in an imported workspace-package helper", () => {
    const helperFile = "packages/api/src/cms/public/index.ts";

    const sources = new Map([
      [
        PUBLIC_ROUTE_FILE,
        'import { unsafeRead } from "@asym/api/cms/public";\nexport const GET = unsafeRead;\n',
      ],
      [
        helperFile,
        'export async function unsafeRead() {\n  return payload.find({ collection: "pages" });\n}\n',
      ],
    ]);

    const violations = collectCmsPublicSoleEntryViolationsFromSources(
      [PUBLIC_ROUTE_FILE],
      sources,
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(`${helperFile}:2`);
    expect(violations[0]).toContain("[payload-local-api-read]");
  });
});

describe("no public route calls the CMS over HTTP or reads the cms schema", () => {
  const PUBLIC_PAGE_FILE =
    "apps/donor/app/(public)/(solid)/[[...cmsSlug]]/page.tsx";

  const HELPER_FILE = "apps/donor/lib/public-release-request.ts";
  const UNUSED_HELPER_FILE = "apps/donor/lib/cms/example.ts";

  it.each([
    [
      "a fetch from the CMS base URL",
      `export async function read() {\n  return fetch(\`\${process.env.CMS_BASE_URL}/pages\`);\n}\n`,
      "[cms-http-call]",
    ],
    [
      "a fetch of the CMS public API",
      'export async function read() {\n  return fetch("/api/cms/public/pages?slug=x");\n}\n',
      "[cms-http-call]",
    ],
    [
      "a read of the CMS base URL",
      "export const base = process.env.CMS_BASE_URL;\n",
      "[cms-http-call]",
    ],
    [
      "a read of the cms schema",
      'export async function read(client) {\n  return client.schema("cms").from("pages").select();\n}\n',
      "[cms-schema-read]",
    ],
  ])("flags %s in the public catch-all", (_label, source, rule) => {
    const violations = collectCmsPublicSoleEntryViolationsFromSources(
      [PUBLIC_PAGE_FILE],
      new Map([[PUBLIC_PAGE_FILE, source]]),
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(PUBLIC_PAGE_FILE);
    expect(violations[0]).toContain(rule);
  });

  it("flags a CMS fetch in a helper the public catch-all imports", () => {
    const violations = collectCmsPublicSoleEntryViolationsFromSources(
      [PUBLIC_PAGE_FILE],
      new Map([
        [
          PUBLIC_PAGE_FILE,
          'import { read } from "@/lib/public-release-request";\nexport default read;\n',
        ],
        [
          HELPER_FILE,
          `export async function read() {\n  return fetch(\`\${process.env.CMS_BASE_URL}/pages\`);\n}\n`,
        ],
      ]),
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(`${HELPER_FILE}:2`);
    expect(violations[0]).toContain("[cms-http-call]");
  });

  it("ignores HTTP calls in a helper no public route imports", () => {
    const violations = collectCmsPublicSoleEntryViolationsFromSources(
      [PUBLIC_PAGE_FILE, UNUSED_HELPER_FILE],
      new Map([
        [PUBLIC_PAGE_FILE, "export default function Page() {}\n"],
        [
          UNUSED_HELPER_FILE,
          'export const read = () => fetch("/api/cms/public/pages");\n',
        ],
      ]),
    );

    expect(violations).toEqual([]);
  });

  it("does not flag the environment schema's mapping of the variable, but flags a fetch built from it", () => {
    const mapping = collectCmsPublicSoleEntryViolationsFromSources(
      [PUBLIC_PAGE_FILE],
      new Map([
        [PUBLIC_PAGE_FILE, 'import "@/lib/public-release-request";\n'],
        [
          HELPER_FILE,
          "export const env = { CMS_BASE_URL: process.env.CMS_BASE_URL };\n",
        ],
      ]),
    );

    expect(mapping).toEqual([]);

    const fetched = collectCmsPublicSoleEntryViolationsFromSources(
      [PUBLIC_PAGE_FILE],
      new Map([
        [
          PUBLIC_PAGE_FILE,
          "const env = { CMS_BASE_URL: process.env.CMS_BASE_URL };\nexport const read = () => fetch(env.CMS_BASE_URL);\n",
        ],
      ]),
    );

    expect(fetched).toHaveLength(1);
    expect(fetched[0]).toContain(`${PUBLIC_PAGE_FILE}:2`);
  });

  it("keeps the public catch-all free of raw Payload reads", () => {
    expect(
      collectCmsPublicSoleEntryViolationsFromSource(
        PUBLIC_PAGE_FILE,
        repoFile(PUBLIC_PAGE_FILE),
      ),
    ).toEqual([]);
  });

  it("does not flag an ordinary fetch or another schema", () => {
    const violations = collectCmsPublicSoleEntryViolationsFromSources(
      [PUBLIC_PAGE_FILE],
      new Map([
        [
          PUBLIC_PAGE_FILE,
          'export async function read(client) {\n  await fetch("https://example.org/feed");\n  return client.schema("public").from("x").select();\n}\n',
        ],
      ]),
    );

    expect(violations).toEqual([]);
  });
});

describe("retired allowlist paths fail the gate after WP6 part 2a removes them", () => {
  it.each([READER_FILE, RESOLVER_FILE])(
    "flags a raw Payload read and overrideAccess: true planted at %s",
    (file) => {
      const readViolations = collectCmsPublicSoleEntryViolationsFromSource(
        file,
        'export const read = () => payload.find({ collection: "pages" });\n',
      );

      expect(readViolations).toHaveLength(1);
      expect(readViolations[0]).toContain("[payload-local-api-read]");

      const overrideViolations = collectCmsPublicSoleEntryViolationsFromSource(
        file,
        "export const options = { overrideAccess: true };\n",
      );

      expect(overrideViolations).toHaveLength(1);
      expect(overrideViolations[0]).toContain("[override-access-true]");
    },
  );
});

describe("one audience for ordinary website content", () => {
  const page = "apps/donor/app/(public)/(solid)/[[...cmsSlug]]/page.tsx";
  const helper = "apps/donor/lib/section.ts";

  const request =
    'import { headers } from "next/headers"; const values = await headers();';

  const releaseField =
    'import { RELEASE_ID_HEADER } from "@asym/auth/request-headers";';

  const chrome = "apps/donor/app/(public)/site-chrome.tsx";

  const accountField =
    'import { ACCOUNT_TENANT_HEADER } from "@asym/auth/request-headers";';

  it("allows the proxy's account binding only in the frame for a donor address", () => {
    const frame = `${request} ${accountField} values.get(ACCOUNT_TENANT_HEADER);`;

    expect(
      collectCmsPublicSoleEntryViolationsFromSources(
        [chrome],
        new Map([[chrome, frame]]),
      ),
    ).toEqual([]);
  });

  it.each([
    [page, `${request} ${accountField} values.get(ACCOUNT_TENANT_HEADER);`],
    [chrome, `${request} values.get("x-asym-account-tenant");`],
    [
      chrome,
      'import { readAccountTenantState } from "@asym/auth/request-headers";',
    ],
    [
      chrome,
      'import { donorRedirectSearch } from "@asym/auth/donor-account-zone";',
    ],
    [
      page,
      'import { donorAccountAddress } from "@asym/auth/donor-account-zone";',
    ],
    [
      page,
      'import { lookUpDonorAccountName } from "@asym/auth/donor-account-name";',
    ],
    [
      chrome,
      'import { readRequestOrganization } from "@/lib/auth/address-organization";',
    ],
    [page, 'import h = require("next/headers");'],
    [page, 'import { QueryProvider } from "@asym/database/providers";'],
    [
      page,
      'import { isOrganizationNameRequest } from "@asym/auth/organization-name";',
    ],
    [page, 'import { useSearchParams as query } from "next/navigation";'],
    [page, "useSearchParams()"],
    [page, 'import { isCoreName } from "@asym/auth/core-names";'],
    [page, "navigator.language"],
    [page, "window.navigator.languages"],
    [page, `${request} values.get("x-unknown");`],
    [page, `${request} values.get(ROLE_HEADER);`],
    [page, `${request} values.has("x-country");`],
    [page, `${request} values.get(PATHNAME_HEADER);`],
    [page, `${request} values.forEach(add);`],
    [page, `${request} choose(values);`],
    [page, `${request} choose({ values });`],
    [
      page,
      `${request} choose(values); function Items() { const values = ["a", "b"]; return values.join(", "); }`,
    ],
    [
      page,
      `${request} choose({ values }); function Items() { const values = []; }`,
    ],
    [page, `${request} choose(headers);`],
    [page, `${request} const { get } = values;`],
    [page, `${request} Object.fromEntries(await headers());`],
    [
      page,
      'import { headers as read } from "next/headers"; (await read()).get("cookie");',
    ],
    [page, "export default async function Page({ searchParams }) {}"],
    [page, 'const { ["searchParams"]: query } = input;'],
    [page, "let query; ({ searchParams: query } = input);"],
    [page, "let searchParams; ({ searchParams } = input);"],
    [page, "const Page = async (props) => choose(await props.searchParams);"],
    [
      page,
      "export default async function Page(input) { return (await input.searchParams).campaign; }",
    ],
    [
      page,
      "function Page(input) { const { searchParams: query } = input; return query; }",
    ],
    [
      page,
      'const link = new URL(path); function Page(link) { return link["searchParams"]; }',
    ],
    [page, "const data = { searchParams: query }; choose(data.searchParams);"],
    [
      page,
      'const labels = { cookies: "Policy" }; function Page(labels) { return labels.cookies; }',
    ],
    [page, "new URLSearchParams(window.location.search)"],
    [page, 'new URL(window.location.href).searchParams.get("campaign")'],
    [page, "const { searchParams } = new URL(document.URL);"],
    [page, 'new URL("", location.href).searchParams.get("campaign")'],
    [
      page,
      `const address = new URL(\`\${window.location}\`); show(address.search);`,
    ],
    [
      page,
      'const here = window.location.href; const link = new URL(here); link.searchParams.get("campaign");',
    ],
    [
      page,
      'const { href } = window.location; new URL(href).searchParams.get("campaign");',
    ],
    [
      page,
      'const { location: { href: here } } = window; const link = new URL(here); link.searchParams.get("campaign");',
    ],
    [
      page,
      "const { URL: address } = document; const { searchParams } = new URL(address);",
    ],
    [
      page,
      'const [here = location.href] = links; new URL(here).searchParams.get("campaign");',
    ],
    [page, "const { location: here } = window; show(here.search);"],
    [
      page,
      `${request} const RELEASE_ID_HEADER = "cookie"; values.get(RELEASE_ID_HEADER);`,
    ],
    [
      page,
      `${request} ${releaseField} function read(RELEASE_ID_HEADER) { return values.get(RELEASE_ID_HEADER); }`,
    ],
    [
      page,
      `${request} import { RELEASE_ID_HEADER } from "./fields"; values.get(RELEASE_ID_HEADER);`,
    ],
    [
      page,
      `${request} const publicRequestHost = (list) => list.get("x-group"); publicRequestHost(values);`,
    ],
    [page, "const { search } = location;"],
    [page, "const { cookie: state } = document;"],
    [page, "const { languages } = window.navigator;"],
    [page, 'window.localStorage.getItem("campaign")'],
    [page, "sessionStorage.length"],
    [page, 'fetch("/api/donor/portal")'],
    [page, 'const endpoint = "/api/donor/portal"; fetch(endpoint);'],
    [page, `const endpoint = \`/api/donor/\${section}\`;`],
    [page, 'read(new URL("/api/donor/portal", origin));'],
    [page, `window.fetch(\`/api/donor/\${section}\`)`],
    [page, 'import value, { type Auth } from "@asym/auth/context";'],
    ["packages/ui/components/public/card.jsx", 'import "./experiments";'],
    [page, 'import { cookies as state } from "next/headers";'],
    [page, 'import { hasPermission } from "@/lib/context";'],
    [page, 'import { hasRole } from "@/lib/context";'],
    [page, 'import mixed, { headers } from "next/headers";'],
    [page, 'import * as request from "next/headers";'],
    [
      page,
      'import { headers } from "next/headers"; (await headers()).get("cookie");',
    ],
    [page, 'document.cookie.includes("campaign")'],
    [page, 'import { useAuth } from "@asym/ui/hooks";'],
    [
      "apps/admin/src/cms/publish-serializer.ts",
      'import "@asym/auth/context";',
    ],
    [
      "packages/api/src/cms/public/release.ts",
      'import("@asym/database/supabase/server");',
    ],
    [
      "packages/api/src/cms/public/site.ts",
      'require("../../shared/request-session-client");',
    ],
    ["packages/api/src/cms/public/frames.ts", 'export * from "./permissions";'],
    ["packages/lib/cms/public-menu.ts", 'import "./roles";'],
    ["packages/ui/components/public/blocks/list.tsx", 'import "./segments";'],
    [
      "packages/ui/components/public/navbar.tsx",
      'import { geolocation } from "@vercel/functions";',
    ],
    [
      "apps/donor/app/layout.tsx",
      'import { SessionRetainedDraftProvider } from "@asym/ui/hooks";',
    ],
  ])("keeps visitor inputs out of %s through %s", (file, source) => {
    const result = collectCmsPublicSoleEntryViolationsFromSources(
      [file],
      new Map([[file, source]]),
    );

    expect(result.join("\n")).toContain("[visitor-input]");
  });

  it.each([
    'export * from "@asym/auth/use-auth";',
    'fetch("/api/donor/portal");',
    `fetch(\`/api/donor/\${section}\`);`,
    'const endpoint = "/api/auth/session";',
    'import("@asym/auth/session-profile");',
    'const variant = require("next/headers");',
    'import "./experiments";',
    'import { currentUser } from "./people";',
    'import { headers } from "next/headers";',
    'import { getUser } from "./account";',
  ])("follows aliases, exports and cycles to %s", (source) => {
    const result = collectCmsPublicSoleEntryViolationsFromSources(
      [page],
      new Map([
        [page, 'import "@/lib/section";'],
        [helper, 'export * from "./item";'],
        ["apps/donor/lib/item.ts", `import "./section";\n${source}`],
      ]),
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toContain("apps/donor/lib/item.ts:2:");
  });

  it.each([
    "x-asym-role-class",
    "sec-ch-ua-model",
    "forwarded",
    "x-country",
    "cloudfront-viewer-country",
    "cf-ipcountry",
    "x-vercel-ip-country",
  ])("follows the UI alias and explains the dependency on %s", (header) => {
    const menu = "packages/ui/components/public/menu.tsx";
    const part = "packages/ui/lib/part.jsx";
    const call = `values.has("${header}")`;

    const violations = collectCmsPublicSoleEntryViolationsFromSources(
      [menu],
      new Map([
        [menu, 'import part = require("@/lib/part");'],
        [part, call],
      ]),
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(`${menu} -> ${part}`);
    expect(violations[0]).toContain(call);
    expect(violations[0]).toContain("published");
  });

  it("skips type dependencies and allows policy text and URL helpers", () => {
    const result = collectCmsPublicSoleEntryViolationsFromSources(
      [page],
      new Map([
        [
          page,
          'import { type User } from "@asym/auth/context"; export { type Details } from "@/lib/section"; import "./url-segments"; const label = "Cookie";',
        ],
        [helper, "document.cookie"],
        ["packages/auth/context.ts", "navigator.languages"],
      ]),
    );

    expect(result).toEqual([]);
  });

  it("allows checkout to read its own query", () => {
    const file = "apps/donor/app/(public)/(solid)/checkout/page.tsx";
    expect(
      collectCmsPublicSoleEntryViolationsFromSource(
        file,
        'import {useSearchParams} from "next/navigation";',
      ),
    ).toEqual([]);
  });

  it("allows path classification and URL parsing in shared modules", () => {
    const shared = [
      'export const routes = ["/api/health", "/api/csp-report"];',
      'function video(url: URL) { return url.searchParams.get("v"); }',
      "function parse(link) { let parsed: URL; parsed = new URL(link); return parsed.searchParams; }",
    ].join("\n");

    expect(
      collectCmsPublicSoleEntryViolationsFromSources(
        [page],
        new Map([
          [
            page,
            'import "@/lib/section"; const blocked = path.startsWith("/api/");',
          ],
          [helper, shared],
        ]),
      ),
    ).toEqual([]);
  });

  it("accepts the host adapter, the listed release fields, a type-only reference and an ordinary map", () => {
    const source = `${request} ${releaseField} import { publicRequestHost } from "@/lib/public-release-request"; import type { User } from "./users"; (await headers()).get("host"); publicRequestHost(values); values.get(RELEASE_ID_HEADER); sections.get("about"); new URL(link).searchParams.get("fund");`;

    expect(
      collectCmsPublicSoleEntryViolationsFromSources(
        [page],
        new Map([[page, source]]),
      ),
    ).toEqual([]);
  });

  it.each([
    `${request} values.get("host"); function Items(values: string[]) { return values.join(", "); }`,
    `${request} function Items(headers) { return headers.map(render); }`,
    `${request} import { RELEASE_ID_HEADER as release } from "@asym/auth/request-headers"; values.get(release);`,
    'function Venue({ location }) { return new URL(location.map).searchParams.get("place"); }',
    'function Venue({ location: { map } }) { return new URL(map).searchParams.get("place"); }',
    'const { map, website: { href } } = venue; new URL(map).searchParams.get("place"); new URL(href).searchParams.get("fund");',
    'const link = new URL(path, origin); link.searchParams.get("fund");',
    'const labels = { cookies: "Cookie policy" }; const { cookies } = labels; const link = <a href="/cookies">{cookies}</a>;',
    'const labels = { cookie: "Policy", language: "English" } as const; show(labels.cookie, labels.language);',
    'const link = new URL(path); link.searchParams.get("fund");',
    "const link = new URL(path); const { searchParams } = link; show(searchParams);",
    "const { searchParams: query } = new URL(path);",
    "let query; ({ searchParams: query } = new URL(path));",
    'const link = <a href="/api-docs">Learn about /api/ here</a>;',
    'const copy = "Read about /api/ here"; const address = "/api/cms/public/pages";',
    `const image = \`/api/media/\${asset}?variant=w320\`;`,
    'function Form({search}) { const cookies = "Policy"; return <input name="language" value={search} />; }',
  ])("accepts public data in its own scope through %s", (source) => {
    expect(
      collectCmsPublicSoleEntryViolationsFromSources(
        [page],
        new Map([[page, source]]),
      ),
    ).toEqual([]);
  });
});
