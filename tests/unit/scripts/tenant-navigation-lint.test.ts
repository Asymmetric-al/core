import { tmpdir } from "node:os";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  lintSamples,
  policyFixture,
  removeFixture,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const RULE = "tenant-navigation(no-prefixless-navigation)";

const COVERED = [
  ["apps/admin", "features/probe"],
  ["apps/admin", "lib/admin-access-probe"],
  ["apps/admin", "app/(app)/probe"],
  ["apps/admin", "app/(auth)/probe"],
  ["apps/missionary", "app/layout-probe"],
  ["apps/missionary", "components/probe"],
  ["packages/ui", "components/app-shell/probe"],
  ["packages/lib", "probe"],
  ["packages/missionary", "components/probe"],
  ["packages/api", "src/probe"],
  ["packages/auth", "probe"],
  ["packages/database", "probe"],
] as const;

const HELPERS = [
  ["packages/auth", "tenant-navigation.tsx"],
  ["packages/auth", "tenant-server.ts"],
  ["packages/database", "document-reload.ts"],
] as const;

const OFFENDING: readonly [string, string][] = [
  [
    "next/link",
    'import Link from "next/link";\nexport const A = () => <Link href="/crm">x</Link>;',
  ],
  [
    "useRouter",
    'import { useRouter } from "next/navigation";\nexport { useRouter };',
  ],
  [
    "usePathname",
    'import { usePathname as p } from "next/navigation";\nexport { p };',
  ],
  [
    "redirect",
    'import { redirect } from "next/navigation";\nexport { redirect };',
  ],
  [
    "permanentRedirect",
    'import { permanentRedirect } from "next/navigation";\nexport { permanentRedirect };',
  ],
  ["import * as", 'import * as nav from "next/navigation";\nexport { nav };'],
  ["require", 'export const nav = require("next/navigation");'],
  ["dynamic import()", 'export const load = () => import("next/link");'],
  ["re-export", 'export { redirect } from "next/navigation";'],
  ["export *", 'export * from "next/navigation";'],
  ["<a href>", 'export const A = () => <a href="/crm">x</a>;'],
  [
    "<a href> template",
    `export const A = ({ id }: { id: string }) => <a href={\`/donors/\${id}\`}>x</a>;`,
  ],
  [
    "ButtonLink without render",
    'import { ButtonLink } from "@asym/ui/components/shadcn/button";\nexport const A = () => <ButtonLink href="/crm">x</ButtonLink>;',
  ],
  [
    "window.location.href write",
    'export function go() { window.location.href = "/crm"; }',
  ],
  [
    "window.location write",
    'export function go() { window.location = "/crm" as never; }',
  ],
  [
    "location.assign",
    'export function go() { window.location.assign("/crm"); }',
  ],
  ["location.replace", 'export function go() { location.replace("/crm"); }'],
  [
    "history.replaceState with a path",
    'export function go(q: string) { window.history.replaceState(null, "", "/crm?" + q); }',
  ],
  [
    "history.pushState with the route path",
    `export function go(pathname: string, q: string) { history.pushState(null, "", \`\${pathname}?\${q}\`); }`,
  ],
  [
    "history.replaceState with the route path and the live query",
    `import { useRoutePathname } from "@asym/auth/tenant-navigation";\nexport function useGo() { const pathname = useRoutePathname(); return () => { const query = new URLSearchParams(window.location.search); window.history.replaceState(null, "", \`\${pathname}?\${query}\`); }; }`,
  ],
  [
    "history.replaceState with a path followed by the live query",
    'export function go(pathname: string) { window.history.replaceState(null, "", pathname + location.search); }',
  ],
  [
    "history.pushState with a path resolved against the live origin",
    'export function go() { window.history.pushState(null, "", new URL("/crm", window.location.origin)); }',
  ],
  [
    "a write through an alias of history",
    'export function go() { const h = window.history; h.replaceState(null, "", "/crm"); }',
  ],
  [
    "next/form",
    'import Form from "next/form";\nexport const A = () => <Form action="/search">x</Form>;',
  ],
  ["<form action>", 'export const A = () => <form action="/search">x</form>;'],
];

const ALLOWED: readonly [string, string][] = [
  [
    "TenantLink",
    'import { TenantLink } from "@asym/auth/tenant-navigation";\nexport const A = () => <TenantLink href="/crm">x</TenantLink>;',
  ],
  [
    "TenantLink under another name",
    'import { TenantLink as Link } from "@asym/auth/tenant-navigation";\nexport const A = () => <Link href="/crm">x</Link>;',
  ],
  [
    "a link rendered through TenantLink",
    'import { TenantLink } from "@asym/auth/tenant-navigation";\nimport { ButtonLink } from "@asym/ui/components/shadcn/button";\nexport const A = () => <ButtonLink href="/crm" render={<TenantLink href="/crm" />}>x</ButtonLink>;',
  ],
  [
    "the navigation APIs that build no address",
    'import { notFound, useParams, useSearchParams } from "next/navigation";\nexport { notFound, useParams, useSearchParams };',
  ],
  [
    "the tenant helpers",
    'import { useRoutePathname, useTenantRouter } from "@asym/auth/tenant-navigation";\nimport { redirectInTenant } from "@asym/auth/tenant-server";\nexport { redirectInTenant, useRoutePathname, useTenantRouter };',
  ],
  [
    "an asset href on an element that is not a link",
    'export const A = () => <link rel="manifest" href="/manifest.webmanifest" />;',
  ],
  [
    "external, fragment and mail hrefs",
    'export const A = () => (<><a href="https://example.com/x">x</a><a href="#top">t</a><a href="mailto:a@example.com">m</a></>);',
  ],
  ["a reload", "export function go() { window.location.reload(); }"],
  [
    "a local variable named location",
    'export function f() { const location = { href: "" }; location.href = "/x"; return location; }',
  ],
  [
    "a type-only import",
    'import type { LinkProps } from "next/link";\nexport type P = LinkProps<string>;',
  ],
  [
    "a history write from the live location",
    `export function go(q: string) { window.history.replaceState(null, "", \`\${window.location.pathname}?\${q}\`); }`,
  ],
  [
    "the CRM list's write: the live path, with or without a query",
    `export function go(q: string) { const address = window.location.pathname; window.history.replaceState(null, "", q ? \`\${address}?\${q}\` : address); }`,
  ],
  [
    "a history write of a URL from the live location, as text",
    'export function go() { const url = new URL(window.location.href); url.searchParams.set("tab", "x"); window.history.replaceState(null, "", url.toString()); window.history.replaceState(null, "", url.href); }',
  ],
  [
    "a history write of a URL built from the live location",
    'export function go() { const url = new URL(window.location.href); url.searchParams.set("tab", "x"); window.history.pushState(window.history.state, "", url); }',
  ],
  [
    "a history write of state only, a fragment or a query",
    'export function go(q: string) { history.replaceState({ a: 1 }, ""); window.history.replaceState(null, "", "#top"); window.history.replaceState(null, "", "?" + q); }',
  ],
  [
    "a history write through the tenant helper",
    'import { useTenantHref } from "@asym/auth/tenant-navigation";\nexport function useGo() { const toHref = useTenantHref(); return () => window.history.pushState(null, "", toHref("/crm")); }',
  ],
];

describe("the tenant navigation rule", () => {
  let directory: string;
  let findings: ReturnType<typeof lintSamples>;

  beforeAll(() => {
    directory = policyFixture();
    const samples = new Map<string, string>();

    for (const [workspace, dir] of COVERED) {
      OFFENDING.forEach(([, code], index) => {
        samples.set(`${workspace}/${dir}/offending-${index}.tsx`, code);
      });
      ALLOWED.forEach(([, code], index) => {
        samples.set(`${workspace}/${dir}/allowed-${index}.tsx`, code);
      });
    }

    const payload =
      'import { Link } from "@payloadcms/ui";\nexport const A = () => <Link href="/web-studio">x</Link>;';

    const reExport =
      'import { Link } from "../routing";\nexport const A = () => <Link href="/">x</Link>;';

    const elsewhere =
      'import { Link } from "../other";\nexport const A = () => <Link href="/">x</Link>;';

    samples.set("apps/admin/src/cms-ui/web-studio/flows/payload.tsx", payload);
    samples.set(
      "apps/admin/src/cms-ui/web-studio/flows/re-export.tsx",
      reExport,
    );
    samples.set(
      "apps/admin/src/cms-ui/web-studio/flows/elsewhere.tsx",
      elsewhere,
    );
    samples.set("apps/missionary/components/payload.tsx", payload);
    samples.set(
      "apps/admin/features/probe/names.tsx",
      'import { useRouter, redirect } from "next/navigation";\nexport { useRouter, redirect };',
    );
    samples.set(
      "apps/donor/components/probe.tsx",
      'import Link from "next/link";\nexport { Link };',
    );
    findings = lintSamples(directory, samples, 1);
  }, timeout);

  afterAll(() => removeFixture(tmpdir(), directory));

  const messagesFor = (file: string) =>
    findings.filter((row) => row.filename === file && row.code === RULE);

  describe.each(COVERED)("in %s/%s", (workspace, dir) => {
    it.each(OFFENDING.map(([label], index) => [label, index] as const))(
      "reports %s",
      (_label, index) => {
        expect(
          messagesFor(`${workspace}/${dir}/offending-${index}.tsx`).length,
        ).toBeGreaterThan(0);
      },
    );

    it.each(ALLOWED.map(([label], index) => [label, index] as const))(
      "allows %s",
      (_label, index) => {
        expect(messagesFor(`${workspace}/${dir}/allowed-${index}.tsx`)).toEqual(
          [],
        );
      },
    );
  });

  it.each(HELPERS)(
    "leaves the helper module %s/%s, which implements the rule, alone",
    (workspace, file) => {
      const helperDir = policyFixture();

      try {
        const tsOnlyOffending = [
          'import { useRouter, redirect, permanentRedirect } from "next/navigation";',
          'import Link from "next/link";',
          'export const go = () => { window.location.assign("/crm"); return [useRouter, redirect, permanentRedirect, Link]; };',
        ].join("\n");

        const helperFindings = lintSamples(
          helperDir,
          new Map([
            [`${workspace}/${file}`, tsOnlyOffending],
            ["apps/admin/features/probe/control.ts", tsOnlyOffending],
          ]),
          1,
        );

        expect(
          helperFindings.filter(
            (row) =>
              row.filename === `${workspace}/${file}` && row.code === RULE,
          ),
        ).toEqual([]);
        expect(
          helperFindings.filter(
            (row) =>
              row.filename === "apps/admin/features/probe/control.ts" &&
              row.code === RULE,
          ).length,
        ).toBeGreaterThan(0);
      } finally {
        removeFixture(tmpdir(), helperDir);
      }
    },
    timeout,
  );

  it("trusts Payload's Link, and Web Studio's re-export of it, in Mission Control only", () => {
    expect(
      messagesFor("apps/admin/src/cms-ui/web-studio/flows/payload.tsx"),
    ).toEqual([]);
    expect(
      messagesFor("apps/admin/src/cms-ui/web-studio/flows/re-export.tsx"),
    ).toEqual([]);
    expect(
      messagesFor("apps/admin/src/cms-ui/web-studio/flows/elsewhere.tsx"),
    ).toHaveLength(1);
    expect(messagesFor("apps/missionary/components/payload.tsx")).toHaveLength(
      1,
    );
  });

  it("names the helper to use", () => {
    expect(
      messagesFor("apps/admin/features/probe/names.tsx").map(
        (message) => message.message,
      ),
    ).toEqual([
      expect.stringContaining(
        "use useTenantRouter from @asym/auth/tenant-navigation",
      ),
      expect.stringContaining(
        "use redirectInTenant from @asym/auth/tenant-server",
      ),
    ]);
  });

  it("does not apply to the donor portal", () => {
    expect(messagesFor("apps/donor/components/probe.tsx")).toEqual([]);
  });
});
