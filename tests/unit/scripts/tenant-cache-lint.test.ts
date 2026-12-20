import { tmpdir } from "node:os";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  lintSamples,
  policyFixture,
  removeFixture,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const RULE = "tenant-navigation(no-tenantless-cache)";

const NO_TENANT = [
  "export async function read(id: string) {",
  '  "use cache";',
  "  return id;",
  "}",
].join("\n");

const FILE_LEVEL = [
  '"use cache";',
  "export async function read(tenantId: string) {",
  "  return tenantId;",
  "}",
].join("\n");

const TENANT_ARGUMENT = [
  "export async function read(tenantId: string) {",
  '  "use cache";',
  "  return tenantId;",
  "}",
].join("\n");

const PAGE_TARGETS = [
  ["apps/admin", "app/(app)/probe"],
  ["apps/admin", "features/probe"],
  ["apps/missionary", "app/probe"],
  ["packages/missionary", "components/probe"],
  ["packages/ui", "components/probe"],
  ["packages/lib", "probe"],
] as const;

const API_ALLOWED = [
  TENANT_ARGUMENT,
  [
    "export async function read(id: string, tenantId: string) {",
    '  "use cache";',
    "  return id + tenantId;",
    "}",
  ].join("\n"),
  [
    "async function read({ tenantId, limit }: { tenantId: string; limit: number }) {",
    '  "use cache";',
    "  return tenantId + limit;",
    "}",
    "export { read };",
  ].join("\n"),
  [
    "export const read = async (tenantId: string) => {",
    '  "use cache";',
    "  return tenantId;",
    "};",
  ].join("\n"),
];

const API_REFUSED = [
  NO_TENANT,
  FILE_LEVEL,
  [
    "export async function read({ limit }: { limit: number }) {",
    '  "use cache: remote";',
    "  return limit;",
    "}",
  ].join("\n"),
];

describe("the tenant cache rule", () => {
  let directory: string;
  let findings: ReturnType<typeof lintSamples>;

  beforeAll(() => {
    directory = policyFixture();
    const samples = new Map<string, string>();

    for (const [workspace, dir] of PAGE_TARGETS) {
      samples.set(`${workspace}/${dir}/no-tenant.tsx`, NO_TENANT);
      samples.set(`${workspace}/${dir}/file-level.tsx`, FILE_LEVEL);
      samples.set(`${workspace}/${dir}/tenant-arg.tsx`, TENANT_ARGUMENT);
    }

    API_ALLOWED.forEach((code, index) => {
      samples.set(`packages/api/src/reads/allowed-${index}.ts`, code);
    });
    API_REFUSED.forEach((code, index) => {
      samples.set(`packages/api/src/reads/refused-${index}.ts`, code);
    });
    samples.set("packages/auth/probe.ts", NO_TENANT);
    findings = lintSamples(directory, samples, 1);
  }, timeout);

  afterAll(() => removeFixture(tmpdir(), directory));

  const messagesFor = (file: string) =>
    findings.filter((row) => row.filename === file && row.code === RULE);

  it.each(PAGE_TARGETS)(
    "refuses any cache in page code: %s/%s",
    (workspace, dir) => {
      for (const variant of [
        "no-tenant.tsx",
        "file-level.tsx",
        "tenant-arg.tsx",
      ]) {
        expect(
          messagesFor(`${workspace}/${dir}/${variant}`),
          variant,
        ).toHaveLength(1);
      }
    },
  );

  it("lets a read in packages/api cache only when it takes the tenant", () => {
    API_ALLOWED.forEach((code, index) => {
      expect(
        messagesFor(`packages/api/src/reads/allowed-${index}.ts`),
        code,
      ).toEqual([]);
    });
    API_REFUSED.forEach((code, index) => {
      expect(
        messagesFor(`packages/api/src/reads/refused-${index}.ts`),
        code,
      ).toHaveLength(1);
    });
  });

  it("leaves packages/auth, which holds no reads, alone", () => {
    expect(messagesFor("packages/auth/probe.ts")).toEqual([]);
  });
});
