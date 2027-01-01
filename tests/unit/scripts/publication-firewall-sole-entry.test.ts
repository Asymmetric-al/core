import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { LOCKED_ROOM_FIELDS } from "../../../packages/lib/locked-room";
import {
  LOCKED_ROOM_READ_ALLOWLIST,
  LOCKED_ROOM_WORKER_FIELDS,
  collectPublicationFirewallViolations,
  collectPublicationFirewallViolationsFromSource,
  isPublicEgressPath,
} from "../../../scripts/verify/publication-firewall-sole-entry.mjs";

const EGRESS = [
  "apps/donor/app/(public)/(solid)/new/page.tsx",
  "apps/donor/app/sitemap.ts",
  "apps/donor/app/(public)/opengraph-image.tsx",
  "apps/donor/app/api/search/route.ts",
  "apps/admin/app/api/cms/public/pages/route.ts",
  "apps/admin/src/cms/public/reader.ts",
  "apps/admin/src/cms/publish-serializer.ts",
  "packages/api/src/cms/public/frames.ts",
  "packages/api/src/public-giving/index.ts",
  "packages/api/src/donate/public-organization-funds.ts",
  "packages/api/src/receipt-files/template.ts",
  "packages/api/src/donor-portal/model.ts",
  "packages/api/src/admin/support-hub/report-export.ts",
  "packages/api/src/admin/support-hub/reply-document.ts",
  "packages/api/src/admin/contribution-operations/worker-public-names.ts",
];

const FILE = "packages/api/src/cms/public/example.ts";
const FIREWALL = `import { toPublicProjection } from "../../projection/public-firewall";\n`;

const lint = (source: string, file = FILE) =>
  z
    .array(z.string())
    .parse(collectPublicationFirewallViolationsFromSource(file, source));

describe("publication firewall lint scope", () => {
  it.each(EGRESS)("covers %s", (file) => {
    expect(isPublicEgressPath(file)).toBe(true);
    expect(lint("const a = row.real_country;", file)).toHaveLength(1);
  });

  it.each([
    "packages/api/src/admin/workers/commands.ts",
    "packages/api/src/projection/public-firewall.ts",
    "apps/admin/features/mission-control/workers/worker-dialogs.tsx",
  ])("leaves %s alone", (file) => {
    expect(isPublicEgressPath(file)).toBe(false);
    expect(lint("const a = row.real_country;", file)).toEqual([]);
  });

  it("guards the same fields that telemetry filters", () => {
    expect(LOCKED_ROOM_WORKER_FIELDS).toEqual([...LOCKED_ROOM_FIELDS]);
  });
});

describe("the repository", () => {
  it("passes", () => {
    const result = spawnSync(
      process.execPath,
      ["scripts/verify/publication-firewall-sole-entry.mjs"],
      {
        cwd: fileURLToPath(new URL("../../../", import.meta.url)),
        encoding: "utf-8",
      },
    );

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Publication firewall check passed");
  }, 60_000);

  it("fails when a bypass is planted in a real egress file", () => {
    const file =
      "packages/api/src/admin/contribution-operations/worker-public-names.ts";

    const source = readFileSync(file, "utf-8");
    expect(lint(source, file)).toEqual([]);

    const planted = source.replace(
      "shown.publishable",
      'party?.security_level !== "restricted"',
    );

    expect(planted).not.toBe(source);
    expect(lint(planted, file).join("\n")).toContain("[inline-safety-check]");
  });
});

describe("the locked room", () => {
  it.each([
    'client.from("party_restricted").select("*");',
    'client.schema("private").from(`party_restricted`);',
    "sql`select 1 from private.party_restricted`;",
    `sql\`select \${field} from private.party_restricted where id = \${id}\`;`,
    'client.rpc("reveal_worker_identity", { p_party_id });',
    'client.rpc("read_party_restricted");',
    "reveal_worker_identity(party);",
    "const { party_restricted: room } = data;",
    'client.from("party_" + "restricted");',
    `const suffix = "restricted"; client.from(\`party_\${suffix}\`);`,
    'client.from(["party", "restricted"].join("_"));',
    "client[`reveal_worker_identity`]();",
  ])("refuses %s", (source) => {
    expect(lint(source).join("\n")).toContain("[locked-room-read]");
  });

  it("refuses a helper outside the egress paths that an egress file imports", () => {
    const sources = new Map([
      [FILE, 'import { load } from "../../shared/one";\nload();'],
      ["packages/api/src/shared/one.ts", 'export { load } from "./two";'],
      [
        "packages/api/src/shared/two.ts",
        'export const load = () => db.rpc("reveal_worker_identity");',
      ],
    ]);

    const violations = collectPublicationFirewallViolations(sources);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("packages/api/src/shared/two.ts:1");
    expect(violations[0]).toContain(FILE);
  });

  it("exempts only the list of field names that telemetry filters", () => {
    expect(LOCKED_ROOM_READ_ALLOWLIST).toEqual(["packages/lib/locked-room.ts"]);
    expect(readFileSync("packages/lib/locked-room.ts", "utf-8")).not.toMatch(
      /\bimport\b/,
    );
  });

  it("ignores a type-only import and a file nothing public imports", () => {
    const room = 'export const load = () => db.rpc("reveal_worker_identity");';

    expect(
      collectPublicationFirewallViolations(
        new Map([
          [FILE, 'import type { load } from "../../shared/one";'],
          ["packages/api/src/shared/one.ts", room],
        ]),
      ),
    ).toEqual([]);
  });
});

describe("locked-room worker fields", () => {
  it.each([
    "const a = row.real_country;",
    "const a = row?.realCountry;",
    'const a = row["precise_location"];',
    "const { preciseLocation } = row;",
    "const { real_photo_ref: photo } = row;",
    'client.from("parties").select("id, legal_name");',
    "const a = { legalName: worker.name };",
    "const a = row.worker_legal_name;",
    'const a = row["legal_" + "name"];',
    "const a = row.\\u006cegal_name;",
  ])("refuses %s", (source) => {
    expect(lint(source).join("\n")).toContain("[locked-room-field]");
  });

  it("allows the donor and issuer names on a tax receipt and plain prose", () => {
    expect(
      lint(
        [
          'const columns = "donor_legal_name, issuer_legal_name";',
          "const a = [facts.donor_legal_name, facts.issuerLegalName];",
          "const b = row.needs_legal_name;",
          'const c = "Enter your legal name";',
        ].join("\n"),
      ),
    ).toEqual([]);
  });
});

describe("inline safety checks", () => {
  it.each([
    'const shown = party.security_level === "restricted" ? null : name;',
    "if (party.do_not_publish) { hide(); }",
    "const { securityLevel } = party;",
    "const { do_not_publish: hidden } = party;",
    "function show({ security_level }) { return security_level; }",
    "const ok = HIDDEN_WORKER_LEVELS.has(level);",
    'const hidden = new Set(["restricted", "high_risk"]);',
    'const open = Reflect.get(party, "security_level");',
    'query.neq("security_level", "restricted");',
    'query.or("do_not_publish.is.false");',
    'const has = "do_not_publish" in party;',
    'const key = "security_level"; const a = party[key];',
  ])("refuses %s", (source) => {
    expect(lint(source).join("\n")).toContain("[inline-safety-check]");
  });

  it("allows selecting, parsing and handing the facts to the firewall", () => {
    expect(
      lint(
        [
          FIREWALL,
          'client.from("parties").select("id, security_level, do_not_publish");',
          "const row = z.object({ security_level: z.string() });",
          "toPublicProjection(party);",
          "toPublicProjection({ ...party, security_level: party.security_level, do_not_publish: party.do_not_publish ?? null });",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("does not let the firewall call hide a check", () => {
    expect(
      lint(
        `${FIREWALL}toPublicProjection({ do_not_publish: party.security_level === "restricted" });`,
      ),
    ).toHaveLength(1);
  });

  it("does not accept a function that only borrows the firewall's name", () => {
    const call =
      "toPublicProjection({ security_level: party.security_level });";

    expect(
      lint(`const toPublicProjection = (facts) => facts;\n${call}`),
    ).toHaveLength(1);
    expect(
      lint(`import { toPublicProjection } from "./mine";\n${call}`),
    ).toHaveLength(1);
    expect(
      lint(
        `import { toPublicProjection as show } from "@asym/api/projection";\nshow({ security_level: party.security_level });`,
      ),
    ).toEqual([]);
  });
});
