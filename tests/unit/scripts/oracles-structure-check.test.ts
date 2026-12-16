import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { contractDigest } from "../../../scripts/lib/openspec-contracts.mjs";
import {
  changedSince,
  changedSourceNotes,
  listOracles,
  main,
  verifyOracles,
} from "../../../scripts/oracles/verify.mjs";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }

  vi.restoreAllMocks();
});

const CONTRACT_BODY =
  "Parsing MUST preserve exact units.\n\nA refund MUST name its gift.";

const CONTRACT_ID = contractDigest("money", "Units Stay Exact", CONTRACT_BODY);
const UNBOUND_BODY = "Nothing binds this section.";
const UNBOUND_ID = contractDigest("money", "Proposed Only", UNBOUND_BODY);

const contractSection = (id: string, name: string, body: string) =>
  `<!-- prettier-ignore-start -->\n\n<a id="contract-${id}"></a>\n\n## ${name}\n\n<!-- BEGIN CONTRACT ${JSON.stringify({ id, name })} -->\n\n${body}\n\n<!-- END CONTRACT -->\n\n<!-- prettier-ignore-end -->\n`;

const SPEC = `# Money

## Purpose

Fixture.

## Requirements

### Requirement: Units Stay Exact

The platform MUST keep money as **checked integer** minor units and
\`MUST NOT\` round silently.

Every clause in \`openspec/contracts/money.md#contract-${CONTRACT_ID}\` MUST apply without exception.

#### Scenario: A parse keeps every unit

- WHEN an exact decimal is parsed
- THEN every unit survives
`;

const ORACLE = (
  overrides: {
    id?: string;
    statement?: string;
    authority?: string;
    owns?: string;
  } = {},
) => `import { oracleProperty } from "@tanstack/oracles";

const owedUnits = () => 1;
const driveParse = () => {};
const checkUnits = () => ({ kind: "pass" });
const amounts = [1, 2];

oracleProperty({
  id: "${overrides.id ?? "money.parse.exact"}",
  law: {
    statement: "${overrides.statement ?? "For every amount, the units survive a parse."}",
    authority: ${
      overrides.authority ??
      '`openspec/specs/money/spec.md § Units Stay Exact :: "keep money as checked integer minor units"`'
    },
    limits: "Listed currencies only.",
  },
  owns: ${overrides.owns ?? '["src/money.ts#parse"]'},
  histories: { enumerated: amounts },
  model: owedUnits,
  driver: driveParse,
  check: checkUnits,
});
`;

const COMPANION = `# Money units

## What this oracle owns

The parse.

## The contract at a glance

\`parse("1.00") // → 100\`

## Where it is easy to get wrong

Three-decimal currencies.

## Laws

\`money.parse.exact\`: units survive.

## Model

\`owedUnits\` counts digits.

## Histories

\`amounts\` lists the cases.

## Driver and check

\`driveParse\` calls the parser; \`checkUnits\` compares.

## Limits

Listed currencies only.
`;

type Files = Record<string, string>;

function repository(overrides: Files = {}, removed: string[] = []) {
  const root = mkdtempSync(path.join(os.tmpdir(), "oracle-structure-"));
  roots.push(root);

  const files = {
    "openspec/specs/money/spec.md": SPEC,
    "openspec/contracts/money.md": `# money normative contract clauses\n\n${contractSection(CONTRACT_ID, "Units Stay Exact", CONTRACT_BODY)}\n${contractSection(UNBOUND_ID, "Proposed Only", UNBOUND_BODY)}`,
    "docs/adr/0001-units.md":
      "# ADR-0001\n\n**Status:** Accepted (2026-01-01).\n\n## Decision\n\nParsing must preserve exact units.\n",
    "docs/adr/0002-draft.md":
      "# ADR-0002\n\n**Status:** Proposed\n\n## Decision\n\nRound half up.\n",
    "packages/auth/docs/adr/0003-as-built.md":
      "# ADR 0003\n\n**Status:** Accepted\n\nThis record describes the code as it is and ratifies no product intent.\n\nAddresses carry no tenant.\n",
    "openspec/changes/add-rounding/adr/0009-round.md":
      "# ADR-0009\n\n**Status:** Accepted\n\n## Decision\n\nRound half up.\n",
    "openspec/changes/add-rounding/specs/money/spec.md":
      "# Spec Delta\n\n## MODIFIED Requirements\n\n### Requirement: Units Stay Exact\n\nThe platform MUST round.\n\n#### Scenario: x\n\n- WHEN a\n- THEN b\n",
    "packages/p/package.json": '{ "name": "p" }\n',
    "packages/p/vitest.oracle.config.mjs": "export default {};\n",
    "packages/p/src/money.ts": "export const parse = () => 1;\n",
    "packages/p/tests/oracles/money.oracle.ts": ORACLE(),
    "packages/p/tests/oracles/money.oracle.md": COMPANION,
    ...overrides,
  };

  for (const [file, content] of Object.entries(files)) {
    if (removed.includes(file)) {
      continue;
    }

    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  return root;
}

const withAuthority = (authority: string) =>
  repository({
    "packages/p/tests/oracles/money.oracle.ts": ORACLE({ authority }),
  });

const problemsOf = async (root: string) =>
  z.array(z.string()).parse((await verifyOracles(root)).problems);

describe("a law's citation must lead to accepted text that still holds its quote", () => {
  it("passes an oracle whose citation, companion and owned file all resolve", async () => {
    await expect(problemsOf(repository())).resolves.toEqual([]);
  });

  it("finds a quote across a re-wrapped line and Markdown emphasis", async () => {
    const root = withAuthority(
      '`openspec/specs/money/spec.md § Units Stay Exact :: "checked integer minor units and MUST NOT round silently"`',
    );

    await expect(problemsOf(root)).resolves.toEqual([]);
  });

  it("finds a quote in the contract section the cited requirement binds", async () => {
    const root = withAuthority(
      '`openspec/specs/money/spec.md § Units Stay Exact :: "A refund MUST name its gift."`',
    );

    await expect(problemsOf(root)).resolves.toEqual([]);
  });

  it("accepts a bound contract section and an accepted ADR", async () => {
    const root = withAuthority(
      `[\`openspec/contracts/money.md#contract-${CONTRACT_ID} :: "Parsing MUST preserve exact units."\`, \`docs/adr/0001-units.md :: "Parsing must preserve exact units."\`].join("\\n")`,
    );

    await expect(problemsOf(root)).resolves.toEqual([]);
  });

  it.each([
    ["an address", "https://github.com/Asymmetric-al/core/issues/2973"],
    ["an issue number", "#2973"],
    ["a file in the repository", "docs/adr/0001-units.md"],
  ])("accepts an owner decision recorded in %s", async (_place, record) => {
    const root = withAuthority(
      `"Decision by A. Owner (GitHub a-owner), 2026-12-04, recorded in ${record}: units stay exact."`,
    );

    await expect(problemsOf(root)).resolves.toEqual([]);
  });

  it.each([
    [
      "a missing file",
      '`openspec/specs/gone/spec.md § Units Stay Exact :: "x"`',
      "cited file does not exist: openspec/specs/gone/spec.md",
    ],
    [
      "text that only an active change proposes",
      '`openspec/changes/add-rounding/specs/money/spec.md § Units Stay Exact :: "The platform MUST round."`',
      "proposed text is not authority: openspec/changes/add-rounding/specs/money/spec.md",
    ],
    [
      "a record only an active change holds, cited with a leading ./",
      '`./openspec/changes/add-rounding/adr/0009-round.md :: "Round half up."`',
      "cite a file by its plain repository path: ./openspec/changes/add-rounding/adr/0009-round.md",
    ],
    [
      "a record only an active change holds, cited with a doubled slash",
      '`openspec//changes/add-rounding/adr/0009-round.md :: "Round half up."`',
      "cite a file by its plain repository path: openspec//changes/add-rounding/adr/0009-round.md",
    ],
    [
      "a record only an active change holds, cited through a parent directory",
      '`docs/../openspec/changes/add-rounding/adr/0009-round.md :: "Round half up."`',
      "cite a file by its plain repository path: docs/../openspec/changes/add-rounding/adr/0009-round.md",
    ],
    [
      "a record only an active change holds, cited with a leading slash",
      '`/openspec/changes/add-rounding/adr/0009-round.md :: "Round half up."`',
      "cite a file by its plain repository path: /openspec/changes/add-rounding/adr/0009-round.md",
    ],
    [
      "an accepted record cited by a drive path",
      '`C:/docs/adr/0001-units.md :: "Parsing must preserve exact units."`',
      "cite a file by its plain repository path: C:/docs/adr/0001-units.md",
    ],
    [
      "an accepted record cited with backslashes",
      '`docs\\\\adr\\\\0001-units.md :: "Parsing must preserve exact units."`',
      "cite a file by its plain repository path: docs\\adr\\0001-units.md",
    ],
    [
      "a record only an active change holds, cited by its plain path",
      '`openspec/changes/add-rounding/adr/0009-round.md :: "Round half up."`',
      "proposed text is not authority: openspec/changes/add-rounding/adr/0009-round.md",
    ],
    [
      "a requirement heading that is gone",
      '`openspec/specs/money/spec.md § Units Are Rounded :: "x"`',
      'no requirement "Units Are Rounded" in openspec/specs/money/spec.md',
    ],
    [
      "a contract section no accepted requirement binds",
      `\`openspec/contracts/money.md#contract-${UNBOUND_ID} :: "Nothing binds this section."\``,
      `no accepted requirement binds openspec/contracts/money.md#contract-${UNBOUND_ID}`,
    ],
    [
      "an ADR that is not accepted",
      '`docs/adr/0002-draft.md :: "Round half up."`',
      "not an accepted decision record: docs/adr/0002-draft.md",
    ],
    [
      "a record that ratifies no product intent",
      '`packages/auth/docs/adr/0003-as-built.md :: "Addresses carry no tenant."`',
      "not an accepted decision record: packages/auth/docs/adr/0003-as-built.md",
    ],
    [
      "a quote the cited text no longer contains",
      '`openspec/specs/money/spec.md § Units Stay Exact :: "round half up"`',
      'quote not found in openspec/specs/money/spec.md § Units Stay Exact: "round half up"',
    ],
    [
      "a quote an accepted ADR does not contain",
      '`docs/adr/0001-units.md :: "Round half up."`',
      'quote not found in docs/adr/0001-units.md: "Round half up."',
    ],
    [
      "a quote the cited contract section does not contain",
      `\`openspec/contracts/money.md#contract-${CONTRACT_ID} :: "Round half up."\``,
      `quote not found in openspec/contracts/money.md#contract-${CONTRACT_ID}: "Round half up."`,
    ],
    [
      "an owner decision with no record",
      '"Decision by A. Owner (GitHub a-owner), 2026-12-04: units stay exact."',
      "an owner decision must say where it is recorded",
    ],
    [
      "an owner decision recorded in a file that does not exist",
      '"Decision by A. Owner (GitHub a-owner), 2026-12-04, recorded in docs/decisions/gone.md: units stay exact."',
      "an owner decision must say where it is recorded",
    ],
    [
      "an owner decision recorded in a file named through a parent directory",
      '"Decision by A. Owner (GitHub a-owner), 2026-12-04, recorded in docs/../docs/adr/0001-units.md: units stay exact."',
      "an owner decision must say where it is recorded",
    ],
    [
      "a source that is no kind of accepted text",
      '`packages/p/src/money.ts :: "parse"`',
      "not a requirement, a bound contract section or a decision record: packages/p/src/money.ts",
    ],
    [
      "a citation with no quote",
      '"openspec/specs/money/spec.md § Units Stay Exact"',
      'a citation reads <source> :: "<quoted clause>"',
    ],
  ])("refuses %s", async (_case, authority, message) => {
    const problems = await problemsOf(withAuthority(authority));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(message);
    expect(problems[0]).toContain("packages/p/tests/oracles/money.oracle.ts");
  });
});

describe("an oracle file must be complete enough to follow", () => {
  it("requires the law to be one sentence over its domain", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.ts": ORACLE({
        statement: "The parser works.",
      }),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      'packages/p/tests/oracles/money.oracle.ts: money.parse.exact: the law must start "For every"',
    ]);
  });

  it("requires every owned file to exist", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.ts": ORACLE({
        owns: '["src/gone.ts#parse"]',
      }),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      "packages/p/tests/oracles/money.oracle.ts: money.parse.exact: owned file does not exist: src/gone.ts",
    ]);
  });

  it.each([
    ["an entry that names no file", '[""]', "an owns entry names no file"],
    ["a directory", '["src"]', "owned path is not a file: src"],
    [
      "a path that leaves the workspace",
      '["../p/src/money.ts#parse"]',
      "owned path must be a plain path inside the workspace: ../p/src/money.ts",
    ],
    [
      "a path with a leading ./, which no ledger key would match",
      '["./src/money.ts#parse"]',
      "owned path must be a plain path inside the workspace: ./src/money.ts",
    ],
  ])("refuses %s as owned code", async (_case, owns, message) => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.ts": ORACLE({ owns }),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      `packages/p/tests/oracles/money.oracle.ts: money.parse.exact: ${message}`,
    ]);
  });

  it("requires property ids to be unique across the repository", async () => {
    const root = repository({
      "packages/p/tests/oracles/second.oracle.ts": ORACLE(),
      "packages/p/tests/oracles/second.oracle.md": COMPANION,
    });

    await expect(problemsOf(root)).resolves.toContain(
      "packages/p/tests/oracles/second.oracle.ts: money.parse.exact: property id is already used by packages/p/tests/oracles/money.oracle.ts",
    );
  });

  it("requires an oracle configuration in a workspace that holds oracle files", async () => {
    const root = repository({}, ["packages/p/vitest.oracle.config.mjs"]);
    await expect(problemsOf(root)).resolves.toContain(
      "packages/p: oracle files but no vitest.oracle.config.mjs",
    );
  });

  it("requires an oracle file to declare at least one property", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.ts": "export const nothing = 1;\n",
    });

    await expect(problemsOf(root)).resolves.toContain(
      "packages/p/tests/oracles/money.oracle.ts: no oracleProperty call",
    );
  });
});

describe("the check reads the law the tool is given, not one a later value replaces", () => {
  const PROPOSED =
    '`openspec/changes/add-rounding/specs/money/spec.md § Units Stay Exact :: "The platform MUST round."`';

  const oracleWith = (edit: (text: string) => string) =>
    repository({ "packages/p/tests/oracles/money.oracle.ts": edit(ORACLE()) });

  it.each([
    ['    limits: "Listed currencies only.",', '["auth" + "ority"]', "law"],
    ["  check: checkUnits,", '["i" + "d"]', "the oracleProperty options"],
  ])("refuses %s followed by a computed key", async (field, key, where) => {
    const root = oracleWith((text) =>
      text.replace(field, `${field}\n    ${key}: ${PROPOSED},`),
    );

    await expect(problemsOf(root)).resolves.toEqual([
      `packages/p/tests/oracles/money.oracle.ts: line 8: a computed key in ${where} can replace a validated field; use a literal key`,
    ]);
  });

  it("reads quoted option and law fields", async () => {
    const root = oracleWith((text) =>
      text
        .replace("  law: {", '  "law": {')
        .replace("    authority:", '    "authority":'),
    );

    await expect(problemsOf(root)).resolves.toEqual([]);
  });

  it.each([
    ["check", "checkUnits", '() => ({ kind: "pass" })'],
    ["model", "owedUnits", "() => 2"],
    ["driver", "driveParse", "() => {}"],
    ["resolve", "owedUnits", "(amount) => amount"],
    ["reached", "() => []", '() => ["parsed"]'],
    ["histories", "{ enumerated: amounts }", "{ enumerated: [3] }"],
    ["calibrations", "[]", "[]"],
  ])(
    "protects the last explicit %s from a later spread",
    async (key, value, replacement) => {
      const field = `  ${key}: ${value},\n`;
      const spread = `  ...{ ${key}: ${replacement} },\n`;

      const withOrder = (fields: string) =>
        oracleWith((text) =>
          text
            .replace(field, "")
            .replace("oracleProperty({\n", `oracleProperty({\n${fields}`),
        );

      await expect(problemsOf(withOrder(field + spread))).resolves.toEqual([
        `packages/p/tests/oracles/money.oracle.ts: line 8: a spread follows ${key} in the oracleProperty options and can replace it; put every spread before it`,
      ]);
      await expect(problemsOf(withOrder(spread + field))).resolves.toEqual([]);
    },
  );

  it("refuses a spread after the law in the options, which would replace it", async () => {
    const root = oracleWith((text) =>
      text
        .replace(
          "const owedUnits",
          `const later = { law: { statement: "For every amount, it rounds.", authority: ${PROPOSED}, limits: "None." } };\nconst owedUnits`,
        )
        .replace(
          "  check: checkUnits,\n",
          "  check: checkUnits,\n  ...later,\n",
        ),
    );

    await expect(problemsOf(root)).resolves.toEqual([
      "packages/p/tests/oracles/money.oracle.ts: line 9: a spread follows id, law, owns, histories, model, driver, check in the oracleProperty options and can replace them; put every spread before them",
    ]);
  });

  it("refuses a spread after the authority inside the law", async () => {
    const root = oracleWith((text) =>
      text
        .replace(
          "const owedUnits",
          `const proposed = { authority: ${PROPOSED} };\nconst owedUnits`,
        )
        .replace(
          '    limits: "Listed currencies only.",\n',
          '    limits: "Listed currencies only.",\n    ...proposed,\n',
        ),
    );

    await expect(problemsOf(root)).resolves.toEqual([
      "packages/p/tests/oracles/money.oracle.ts: line 9: a spread follows statement, authority, limits in law and can replace them; put every spread before them",
    ]);
  });

  it("accepts a spread that comes before everything it could replace", async () => {
    const root = oracleWith((text) =>
      text
        .replace(
          "const owedUnits",
          "const shared = { histories: { enumerated: amounts } };\nconst owedUnits",
        )
        .replace("oracleProperty({\n", "oracleProperty({\n  ...shared,\n"),
    );

    await expect(problemsOf(root)).resolves.toEqual([]);
  });

  it("reads the last of two values for one key, as the tool receives it", async () => {
    const root = oracleWith((text) =>
      text.replace(
        '    limits: "Listed currencies only.",\n',
        `    limits: "Listed currencies only.",\n    authority: ${PROPOSED},\n`,
      ),
    );

    const problems = await problemsOf(root);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(
      "proposed text is not authority: openspec/changes/add-rounding/specs/money/spec.md",
    );
  });

  it("does not read a binding that can be reassigned from its first value", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.ts": ORACLE({
        authority: "citation",
      }).replace(
        "const owedUnits",
        `let citation = 'docs/adr/0001-units.md :: "Parsing must preserve exact units."';\ncitation = ${PROPOSED};\nconst owedUnits`,
      ),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      "packages/p/tests/oracles/money.oracle.ts: line 10: law.authority must be a non-empty string the check can read (a literal, a joined list of literals, or a top-level constant)",
    ]);
  });

  const ACCEPTED_CONSTANT = `const citation = 'docs/adr/0001-units.md :: "Parsing must preserve exact units."';\nconst owedUnits`;

  const UNREADABLE_AUTHORITY =
    /^packages\/p\/tests\/oracles\/money\.oracle\.ts: line \d+: law\.authority must be a non-empty string the check can read/;

  const wrapped = (open: string, close: string) =>
    repository({
      "packages/p/tests/oracles/money.oracle.ts": ORACLE({
        authority: "citation",
      })
        .replace("const owedUnits", ACCEPTED_CONSTANT)
        .replace("oracleProperty({", `${open}\noracleProperty({`)
        .replace(/\}\);\n$/, `});\n${close}\n`),
    });

  it("does not read a top-level constant where a constant of the enclosing function shadows it", async () => {
    const root = wrapped(`(() => {\n  const citation = ${PROPOSED};`, "})();");
    await expect(problemsOf(root)).resolves.toEqual([
      expect.stringMatching(UNREADABLE_AUTHORITY),
    ]);
  });

  it("does not read a top-level constant where a parameter shadows it", async () => {
    const root = wrapped("((citation: string) => {", `})(${PROPOSED});`);
    await expect(problemsOf(root)).resolves.toEqual([
      expect.stringMatching(UNREADABLE_AUTHORITY),
    ]);
  });

  it("still reads a top-level constant when a function elsewhere declares the same name", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.ts": ORACLE({
        authority: "citation",
      }).replace(
        "const owedUnits",
        `const elsewhere = () => {\n  const citation = ${PROPOSED};\n  return citation;\n};\n${ACCEPTED_CONSTANT}`,
      ),
    });

    await expect(problemsOf(root)).resolves.toEqual([]);
  });
});

describe("the companion file carries the prose the comment ban keeps out of the code", () => {
  it("requires the companion", async () => {
    const root = repository({}, ["packages/p/tests/oracles/money.oracle.md"]);
    await expect(problemsOf(root)).resolves.toEqual([
      "packages/p/tests/oracles/money.oracle.ts: companion packages/p/tests/oracles/money.oracle.md is missing",
    ]);
  });

  it("requires each heading", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.md": COMPANION.replace(
        "## Limits",
        "## Notes",
      ),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      'packages/p/tests/oracles/money.oracle.md: missing heading "## Limits"',
    ]);
  });

  it("requires every property id under Laws", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.md": COMPANION.replace(
        "`money.parse.exact`",
        "The law",
      ),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      'packages/p/tests/oracles/money.oracle.md: "## Laws" does not name `money.parse.exact`',
    ]);
  });

  it.each([
    ["Model", "`owedUnits`", "the model"],
    ["Histories", "`amounts`", "the cases"],
    ["Driver and check", "`driveParse`", "the driver"],
    ["Driver and check", "`checkUnits`", "the check"],
  ])("requires the %s section to name %s", async (heading, name, plain) => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.md": COMPANION.replace(
        name,
        plain,
      ),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      `packages/p/tests/oracles/money.oracle.md: "## ${heading}" does not name ${name}`,
    ]);
  });
});

describe("the gap ledger is checked for form and for laws that exist", () => {
  const ledger = (
    gap: Partial<Omit<typeof entry, "replacement">> & {
      replacement?: string | null;
    },
  ) => JSON.stringify({ version: 1, gaps: [gap] });

  const entry = {
    key: "src/money.ts#parse:binary-swap:x",
    operator: "binary-swap",
    original: "<",
    replacement: "<=",
    outcome: "not-infected",
    law: "money.parse.exact",
    class: "allowed-alternative",
    reason: "Both agree.",
    reference: "docs/adr/0001-units.md",
  };

  it("passes a well-formed entry", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.gaps.json": ledger(entry),
    });

    await expect(problemsOf(root)).resolves.toEqual([]);
  });

  it("accepts the empty replacement of a mutant that drops code", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.gaps.json": ledger({
        ...entry,
        operator: "field-drop",
        replacement: "",
      }),
    });

    await expect(problemsOf(root)).resolves.toEqual([]);
  });

  it.each([
    "key",
    "operator",
    "original",
    "outcome",
    "law",
    "reason",
    "reference",
  ])("refuses an entry whose %s is empty", async (field) => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.gaps.json": ledger({
        ...entry,
        [field]: " ",
      }),
    });

    await expect(problemsOf(root)).resolves.toContain(
      `packages/p/tests/oracles/money.oracle.gaps.json: gap 1: ${field} must be a non-empty string`,
    );
  });

  it("refuses a replacement that is not text", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.gaps.json": ledger({
        ...entry,
        replacement: null,
      }),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      "packages/p/tests/oracles/money.oracle.gaps.json: gap 1: replacement must be a string",
    ]);
  });

  it("refuses two entries for one gap", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.gaps.json": JSON.stringify({
        version: 1,
        gaps: [entry, entry],
      }),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      "packages/p/tests/oracles/money.oracle.gaps.json: gap 2: duplicate key",
    ]);
  });

  it.each([
    [
      "of another version",
      { version: 2, gaps: [] },
      "the ledger version must be 1",
    ],
    ["with no list of gaps", { version: 1 }, "the ledger needs a gaps list"],
    ["that is a list", [], "the ledger must be an object"],
    [
      "whose entry is not an object",
      { version: 1, gaps: ["src/money.ts"] },
      "gap 1: must be an object",
    ],
  ])("refuses a ledger %s", async (_case, content, message) => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.gaps.json":
        JSON.stringify(content),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      `packages/p/tests/oracles/money.oracle.gaps.json: ${message}`,
    ]);
  });

  it("refuses a ledger with no oracle file beside it", async () => {
    const root = repository({
      "packages/p/tests/oracles/gone.oracle.gaps.json": ledger(entry),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      "packages/p/tests/oracles/gone.oracle.gaps.json: no oracle file beside this ledger",
    ]);
  });

  it("refuses a ledger left in a workspace that has no oracle file and no configuration", async () => {
    const root = repository({
      "packages/q/package.json": '{ "name": "q" }\n',
      "packages/q/tests/oracles/gone.oracle.gaps.json": ledger(entry),
    });

    await expect(problemsOf(root)).resolves.toContain(
      "packages/q/tests/oracles/gone.oracle.gaps.json: no oracle file beside this ledger",
    );
  });

  it("requires redundant code to name the issue that tracks it", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.gaps.json": ledger({
        ...entry,
        class: "redundant-code",
      }),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      "packages/p/tests/oracles/money.oracle.gaps.json: gap 1: a redundant-code entry must name the issue that tracks its removal",
    ]);
  });

  it.each([
    ["owner-question", "Asked in #2982."],
    ["owner-question", "https://github.com/Asymmetric-al/core/issues/2982"],
    ["redundant-code", "#2996"],
  ])(
    "accepts a %s entry that names its issue as %s",
    async (kind, reference) => {
      const root = repository({
        "packages/p/tests/oracles/money.oracle.gaps.json": ledger({
          ...entry,
          class: kind,
          reference,
        }),
      });

      await expect(problemsOf(root)).resolves.toEqual([]);
    },
  );

  it("refuses a class outside the listed ones", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.gaps.json": ledger({
        ...entry,
        class: "equivalent",
      }),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      "packages/p/tests/oracles/money.oracle.gaps.json: gap 1: class must be one of allowed-alternative, tool-limitation, owner-question, outside-limits, redundant-code",
    ]);
  });

  it("requires an owner question to name its issue", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.gaps.json": ledger({
        ...entry,
        class: "owner-question",
      }),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      "packages/p/tests/oracles/money.oracle.gaps.json: gap 1: an owner-question entry must name the issue that asks it",
    ]);
  });

  it("refuses an entry for a law no oracle declares", async () => {
    const root = repository({
      "packages/p/tests/oracles/money.oracle.gaps.json": ledger({
        ...entry,
        law: "money.gone",
      }),
    });

    await expect(problemsOf(root)).resolves.toEqual([
      "packages/p/tests/oracles/money.oracle.gaps.json: gap 1: no property money.gone in packages/p/tests/oracles/money.oracle.ts",
    ]);
  });
});

describe("the listing and the notes for a reviewer", () => {
  it("lists each property with its law, citations, owned code and limits", async () => {
    await expect(listOracles(repository())).resolves.toEqual([
      {
        file: "packages/p/tests/oracles/money.oracle.ts",
        id: "money.parse.exact",
        statement: "For every amount, the units survive a parse.",
        authority: [
          'openspec/specs/money/spec.md § Units Stay Exact :: "keep money as checked integer minor units"',
        ],
        owns: ["src/money.ts#parse"],
        limits: "Listed currencies only.",
      },
    ]);
  });

  it("names a law whose cited file changed in the diff under review", async () => {
    const notes = await changedSourceNotes(repository(), [
      "openspec/specs/money/spec.md",
      "packages/p/src/money.ts",
    ]);

    expect(notes).toContain(
      "money.parse.exact cites openspec/specs/money/spec.md, which this diff changes: confirm the law still reads it correctly",
    );
  });

  it("names an active change that modifies a cited requirement", async () => {
    const notes = await changedSourceNotes(repository(), []);
    expect(notes).toContain(
      'money.parse.exact cites "Units Stay Exact", which the active change add-rounding modifies',
    );
  });
});

describe("the diff under review comes from a flag, or from the environment CI sets", () => {
  const NOTE =
    "money.parse.exact cites openspec/specs/money/spec.md, which this diff changes: confirm the law still reads it correctly";

  const recorder = () => {
    const bases: string[] = [];

    const changed = (_root: string, base: string) => {
      bases.push(base);

      return ["openspec/specs/money/spec.md"];
    };

    return { bases, changed };
  };

  const logged = () => vi.spyOn(console, "log").mockImplementation(() => {});

  it("reads the base from ORACLE_REVIEW_BASE when no flag names one", async () => {
    const log = logged();
    const { bases, changed } = recorder();
    const env = { ORACLE_REVIEW_BASE: "origin/develop" };
    await expect(main([], repository(), { env, changed })).resolves.toBe(0);
    expect(bases).toEqual(["origin/develop"]);
    expect(log.mock.calls.flat()).toContain(`oracles: review ${NOTE}`);
  });

  it("prefers the flag to the environment", async () => {
    logged();
    const { bases, changed } = recorder();
    const env = { ORACLE_REVIEW_BASE: "origin/develop" };
    const argv = ["--changed-since", "abc123"];
    await expect(main(argv, repository(), { env, changed })).resolves.toBe(0);
    expect(bases).toEqual(["abc123"]);
  });

  it("asks for no diff when neither names a base, and an empty variable names none", async () => {
    logged();
    const { bases, changed } = recorder();
    const root = repository();
    await expect(main([], root, { env: {}, changed })).resolves.toBe(0);
    const env = { ORACLE_REVIEW_BASE: "" };
    await expect(main([], root, { env, changed })).resolves.toBe(0);
    expect(bases).toEqual([]);
  });

  it("prints each note as a notice on the run when GitHub Actions runs it", async () => {
    const log = logged();
    const { changed } = recorder();

    const env = {
      ORACLE_REVIEW_BASE: "origin/develop",
      GITHUB_ACTIONS: "true",
    };

    await expect(main([], repository(), { env, changed })).resolves.toBe(0);
    expect(log.mock.calls.flat()).toContain(
      `::notice title=Oracle law to read again::${NOTE}`,
    );
  });

  it("lists what this side changed since it left the base, committed or not, and nothing the base changed since", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "oracle-review-base-"));
    roots.push(root);

    const git = (...args: string[]) => {
      const run = spawnSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        { cwd: root, encoding: "utf-8" },
      );

      expect(run.status, `git ${args.join(" ")}: ${run.stderr}`).toBe(0);
    };

    const write = (file: string, text: string) =>
      writeFileSync(path.join(root, file), text);

    git("init", "--quiet", "--initial-branch=base");

    for (const file of ["spec.md", "adr.md", "base-only.md"]) {
      write(file, "one\n");
    }

    git("add", "--all");
    git("commit", "--quiet", "--message=start");
    git("checkout", "--quiet", "-b", "side");
    write("spec.md", "two\n");
    git("commit", "--quiet", "--all", "--message=side");
    git("checkout", "--quiet", "base");
    write("base-only.md", "two\n");
    git("commit", "--quiet", "--all", "--message=base moves");
    git("checkout", "--quiet", "side");
    write("adr.md", "two\n");
    expect(changedSince(root, "base").sort()).toEqual(["adr.md", "spec.md"]);
  });

  it("stops with the reason when the base cannot be found", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "oracle-review-base-"));
    roots.push(root);
    spawnSync("git", ["init", "--quiet"], { cwd: root });
    expect(() => changedSince(root, "no-such-ref")).toThrow(/no-such-ref/);
  });
});

describe("the structure check's exit status", () => {
  const quietConsole = () => ({
    log: vi.spyOn(console, "log").mockImplementation(() => {}),
    error: vi.spyOn(console, "error").mockImplementation(() => {}),
  });

  it("is 0 for a repository whose oracles are in order, and says what it counted", async () => {
    const { log, error } = quietConsole();
    await expect(main([], repository())).resolves.toBe(0);
    expect(error).not.toHaveBeenCalled();
    expect(log.mock.calls.flat()).toContain(
      "oracles: 1 laws in 1 oracle files cite accepted text; companions and ledgers are well formed",
    );
  });

  it("is 1 when one oracle has a problem, and prints the problem", async () => {
    const { error } = quietConsole();
    const root = repository({}, ["packages/p/tests/oracles/money.oracle.md"]);
    await expect(main([], root)).resolves.toBe(1);
    expect(error.mock.calls).toEqual([
      [
        "oracles: FAIL packages/p/tests/oracles/money.oracle.ts: companion packages/p/tests/oracles/money.oracle.md is missing",
      ],
    ]);
  });

  it("reads template literals built from top-level constants and still rejects dynamic interpolations", async () => {
    const authLine =
      "    authority: 'openspec/specs/money/spec.md § Units Stay Exact :: \"keep money as checked integer minor units\"',";

    const valid = repository({
      "packages/p/tests/oracles/money.oracle.ts": [
        'const EXTRA = " Excludes NaN.";',
        "oracleProperty({",
        '  id: "money.parse.exact",',
        "  law: {",
        '    statement: "For every amount, the units survive a parse.",',
        authLine,
        `    limits: \`Listed currencies only.\${EXTRA}\`,`,
        "  },",
        '  owns: ["src/money.ts#parse"],',
        "  histories: { model: () => 0, resolve: () => 0, reached: () => 0, driver: () => 0, check: () => 0 },",
        "});",
      ].join("\n"),
    });

    const validResult = await verifyOracles(valid);

    expect(validResult.problems).toEqual([]);
    expect(
      z
        .array(
          z.object({ properties: z.array(z.object({ limits: z.string() })) }),
        )
        .parse(validResult.files)[0]?.properties[0]?.limits,
    ).toBe("Listed currencies only. Excludes NaN.");

    const dynamic = repository({
      "packages/p/tests/oracles/money.oracle.ts": [
        'const runtimeNote = () => "dynamic";',
        "oracleProperty({",
        '  id: "money.parse.exact",',
        "  law: {",
        '    statement: "For every amount, the units survive a parse.",',
        authLine,
        `    limits: \`Listed currencies only.\${runtimeNote()}\`,`,
        "  },",
        '  owns: ["src/money.ts#parse"],',
        "  histories: { model: () => 0, resolve: () => 0, reached: () => 0, driver: () => 0, check: () => 0 },",
        "});",
      ].join("\n"),
    });

    const { problems } = await verifyOracles(dynamic);

    expect(problems).toContainEqual(
      expect.stringContaining(
        "law.limits must be a non-empty string the check can read",
      ),
    );
  });

  it("lists every law and its citations without judging them", async () => {
    const { log, error } = quietConsole();
    const root = repository({}, ["packages/p/tests/oracles/money.oracle.md"]);
    await expect(main(["--list"], root)).resolves.toBe(0);
    expect(error).not.toHaveBeenCalled();
    expect(log.mock.calls.flat()).toEqual([
      "money.parse.exact  (packages/p/tests/oracles/money.oracle.ts)",
      "  law: For every amount, the units survive a parse.",
      '  authority: openspec/specs/money/spec.md § Units Stay Exact :: "keep money as checked integer minor units"',
      "  owns: src/money.ts#parse",
      "  limits: Listed currencies only.",
    ]);
  });
});
