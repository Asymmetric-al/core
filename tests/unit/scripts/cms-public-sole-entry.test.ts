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
    expect(isPublicCodePath("apps/donor/lib/cms/client.ts")).toBe(true);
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
  const RETIRED_CLIENT_FILE = "apps/donor/lib/cms/client.ts";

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

  it("leaves the retired client alone while no public route imports it", () => {
    const violations = collectCmsPublicSoleEntryViolationsFromSources(
      [PUBLIC_PAGE_FILE, RETIRED_CLIENT_FILE],
      new Map([
        [PUBLIC_PAGE_FILE, "export default function Page() {}\n"],
        [RETIRED_CLIENT_FILE, repoFile(RETIRED_CLIENT_FILE)],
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

  it("keeps the donor empty-reader client free of raw Payload reads", () => {
    const clientFile = "apps/donor/lib/cms/client.ts";
    expect(
      collectCmsPublicSoleEntryViolationsFromSource(
        clientFile,
        repoFile(clientFile),
      ),
    ).toEqual([]);
  });
});
