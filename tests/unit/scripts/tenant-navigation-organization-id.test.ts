import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, assert, beforeAll, describe, expect, it } from "vitest";

import {
  lintSamples,
  policyFixture,
  removeFixture,
  timeout,
} from "../../fixtures/quality/launcher.ts";

const root = process.cwd();
const RULE = "tenant-navigation(no-prefixless-navigation)";

const BUILT_WITH_AN_ID: readonly [string, string][] = [
  [
    "a template starting with the tenant",
    `export const a = (tenantId: string) => \`/\${tenantId}/donors\`;`,
  ],
  [
    "a template that is the tenant alone",
    `export const a = (payload: { tenant_id: string }) => \`/\${payload.tenant_id}\`;`,
  ],
  [
    "a template starting with the organization",
    `export const a = (organizationId: string) => \`/\${organizationId}~finance\`;`,
  ],
  [
    "a concatenation",
    'export const a = (tenantId: string) => "/" + tenantId + "/donors";',
  ],
  [
    "an organization's id",
    `export const a = (organization: { id: string }) => \`/\${organization.id}/donors\`;`,
  ],
  [
    "a tenant ID in capitals",
    `export const a = (tenantID: string) => \`/\${tenantID}\`;`,
  ],
];

const NOT_AN_ID_PATH: readonly [string, string][] = [
  [
    "an API path naming the tenant later",
    `export const a = (tenantId: string) => \`/api/tenants/\${tenantId}\`;`,
  ],
  [
    "a page path naming the tenant later",
    `export const a = (tenantId: string) => \`/donors/\${tenantId}\`;`,
  ],
  ["a slug", `export const a = (slug: string) => \`/\${slug}\`;`],
  [
    "a storage key",
    `export const a = (tenantId: string) => \`\${tenantId}/x\`;`,
  ],
  [
    "an organization slug (base: reported)",
    `export const a = (organizationSlug: string) => \`/\${organizationSlug}\`;`,
  ],
  [
    "a tenant slug (base: reported)",
    `export const a = (tenantSlug: string) => \`/\${tenantSlug}/donors\`;`,
  ],
  [
    "a tenant slug field (base: reported)",
    `export const a = (payload: { tenant_slug: string }) => \`/\${payload.tenant_slug}\`;`,
  ],
  [
    "a tenant name (base: reported)",
    'export const a = (tenantName: string) => "/" + tenantName;',
  ],
];

const ID_TARGETS = [
  ["apps/admin", "features/probe"],
  ["apps/missionary", "components/probe"],
  ["packages/api", "src/probe"],
  ["packages/ui", "components/probe"],
] as const;

const OFF_MODE_SITES = [
  ["packages/auth", "tenant-address.ts"],
  ["packages/api", "src/invitations/accept.ts"],
  ["packages/ui", "components/auth/InvitationDoorway.tsx"],
] as const;

describe("an organization ID built into a path", () => {
  let directory: string;
  let findings: ReturnType<typeof lintSamples>;

  beforeAll(() => {
    directory = policyFixture();
    const samples = new Map<string, string>();

    for (const [workspace, dir] of ID_TARGETS) {
      BUILT_WITH_AN_ID.forEach(([, code], index) => {
        samples.set(`${workspace}/${dir}/id-${index}.ts`, code);
      });
    }

    NOT_AN_ID_PATH.forEach(([, code], index) => {
      samples.set(`apps/admin/features/probe/not-id-${index}.ts`, code);
    });

    for (const [workspace, file] of OFF_MODE_SITES) {
      samples.set(
        `${workspace}/${file}`,
        readFileSync(path.join(root, workspace, file), "utf-8"),
      );
    }

    samples.set(
      "packages/auth/tenant-probe.ts",
      `export const a = (tenantId: string) => \`/\${tenantId}\`;`,
    );
    const built_with_an_id = BUILT_WITH_AN_ID[0];
    assert.isDefined(built_with_an_id);
    samples.set("apps/donor/components/probe.ts", built_with_an_id[1]);
    findings = lintSamples(directory, samples, 1);
  }, timeout);

  afterAll(() => removeFixture(tmpdir(), directory));

  const messagesFor = (file: string) =>
    findings.filter((row) => row.filename === file && row.code === RULE);

  it.each(BUILT_WITH_AN_ID.map(([label], index) => [label, index] as const))(
    "is reported under the existing rule: %s (base: allowed)",
    (_label, index) => {
      for (const [workspace, dir] of ID_TARGETS) {
        const messages = messagesFor(`${workspace}/${dir}/id-${index}.ts`);
        expect(messages).toHaveLength(1);
        const message1 = messages[0];
        assert.isDefined(message1);
        expect(message1.message).not.toMatch(/<tenant>|<org/);
      }
    },
  );

  it.each(NOT_AN_ID_PATH.map(([label], index) => [label, index] as const))(
    "is not reported: %s",
    (_label, index) => {
      expect(
        messagesFor(`apps/admin/features/probe/not-id-${index}.ts`),
      ).toEqual([]);
    },
  );

  it.each(OFF_MODE_SITES)(
    "allows the off-mode site %s/%s, as it stands (guard)",
    (workspace, file) => {
      expect(messagesFor(`${workspace}/${file}`)).toEqual([]);
    },
  );

  it(
    "reports the same template in another file of the same workspace, or in another function of an allowed file",
    () => {
      expect(messagesFor("packages/auth/tenant-probe.ts")).toHaveLength(1);
      const otherDir = policyFixture();

      try {
        const otherFindings = lintSamples(
          otherDir,
          new Map([
            [
              "packages/auth/tenant-address.ts",
              `export function other(tenantId: string) { return \`/\${tenantId}\`; }`,
            ],
          ]),
          1,
        );

        expect(
          otherFindings.filter(
            (row) =>
              row.filename === "packages/auth/tenant-address.ts" &&
              row.code === RULE,
          ),
        ).toHaveLength(1);
      } finally {
        removeFixture(tmpdir(), otherDir);
      }
    },
    timeout,
  );

  it("does not lint the donor app (guard)", () => {
    expect(messagesFor("apps/donor/components/probe.ts")).toEqual([]);
  });
});
