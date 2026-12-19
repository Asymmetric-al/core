import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { describe, expect, it, test } from "vitest";

import config, {
  parityRules,
  presetParityRules,
  scopedPresetParityRules,
  reasons,
} from "../../../oxlint.config.mts";

const change = new URL(
  "../../../openspec/changes/archive/2026-12-19-adopt-ultracite-quality-toolchain/",
  import.meta.url,
);

const design = readFileSync(new URL("design.md", change), "utf-8");
const tasks = readFileSync(new URL("tasks.md", change), "utf-8");
const decisions = readFileSync(new URL("pause-handoff.md", change), "utf-8");

const everySource = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";

const citation =
  /^(Design \d+\.\d+|Design L\d+|Decision 6\.\d+|PL-\d+(?: F\d+)?|TS-\d+|AL-\d+|ADR-\d+)(?: tier \d+)?: (.+)$/u;

const escaped = (id: string) => id.replaceAll(".", String.raw`\.`);

function defined(cited: string): boolean {
  const [kind = "", id = ""] = cited.split(" ");

  if (kind === "Design") {
    return new RegExp(`^### ${escaped(id)}[. ]`, "mu").test(design);
  }

  if (kind === "Decision") {
    return new RegExp(`^\\| ${escaped(id)} \\|`, "mu").test(decisions);
  }

  if (/^(?:PL|TS)-\d+$/u.test(kind)) {
    return tasks.includes(`**${kind}**`);
  }

  return true;
}

function problems(reason: string): string[] {
  const sentence =
    reason.trim() === reason && reason.endsWith(".")
      ? []
      : ["is not one trimmed sentence"];

  const match = citation.exec(reason);

  if (match === null) {
    return [
      ...sentence,
      "cites no design section, decision, task, ADR or issue",
    ];
  }

  const [, cited = "", text = ""] = match;

  return [
    ...sentence,
    ...(defined(cited)
      ? []
      : [`cites ${cited}, which the change never defines`]),
    ...(text.split(/\s+/u).length < 6
      ? ["explains itself in fewer than six words"]
      : []),
  ];
}

const unclear = (entries: { reason: string }[]) =>
  entries.flatMap((entry) =>
    problems(entry.reason).map((problem) => `${entry.reason} ${problem}`),
  );

const written = Object.fromEntries(
  reasons.adaptations.flatMap((group) => Object.entries(group.rules)),
);

const overrides = config.overrides ?? [];

const carriers = overrides.flatMap((override, index) =>
  Object.keys(written).every((name) => override.rules?.[name] !== undefined)
    ? [index]
    : [],
);

describe("root lint policy reasons", () => {
  it("states one distinct reason for every ignored path", () => {
    const patterns = reasons.ignores.flatMap((ignore) => ignore.patterns);

    const stated = reasons.ignores.map((ignore) => ignore.reason);

    expect(patterns).toEqual(config.ignorePatterns);
    expect(new Set(patterns).size).toBe(patterns.length);
    expect(new Set(stated).size).toBe(stated.length);
    expect(
      reasons.ignores.filter(
        (ignore) =>
          ignore.patterns.length === 0 ||
          ignore.reason.trim() !== ignore.reason ||
          ignore.reason.length <= 12 ||
          !ignore.reason.endsWith("."),
      ),
    ).toEqual([]);
  });

  it("states the reason for the category setting the config applies", () => {
    expect(reasons.category).toMatchObject({ categories: config.categories });
    expect(config.categories).toEqual({ correctness: "off" });
    expect(unclear([reasons.category])).toEqual([]);
    expect(reasons.category.reason).toMatch(/^Design 4\.2: /u);
  });

  it("grounds every adaptation in design 4.2 or a recorded decision, once", () => {
    const names = reasons.adaptations.flatMap((group) =>
      Object.keys(group.rules),
    );

    const stated = reasons.adaptations.map((group) => group.reason);

    expect(new Set(names).size).toBe(names.length);
    expect(new Set(stated).size).toBe(stated.length);
    expect(unclear(reasons.adaptations)).toEqual([]);
    expect(
      stated.filter(
        (reason) => !/^(?:Design 4\.2|Decision 6\.\d+): /u.test(reason),
      ),
    ).toEqual([]);
  });

  it("applies exactly the written adaptations to every source file in one block, with the parity-only rules off", () => {
    const parityOff = Object.fromEntries(
      [...parityRules].flatMap((rule) =>
        presetParityRules.has(rule) || scopedPresetParityRules.has(rule)
          ? []
          : [[rule.replace(/^eslint\//u, ""), "off"]],
      ),
    );

    const [at = -1] = carriers;

    const block = overrides[at];

    expect(carriers).toHaveLength(1);
    expect(Object.keys(written).filter((name) => name in parityOff)).toEqual(
      [],
    );
    expect(block?.files).toEqual([everySource]);
    expect(block?.excludeFiles).toBeUndefined();
    expect(block?.rules).toEqual({ ...written, ...parityOff });
  });

  it("lets no later block or top-level rule undo an adaptation", () => {
    const [at = overrides.length] = carriers;

    const undone = overrides.slice(at + 1).flatMap((override, offset) =>
      Object.entries(override.rules ?? {})
        .filter(
          ([name, value]) =>
            name in written &&
            value !== "off" &&
            !isDeepStrictEqual(value, written[name]),
        )
        .map(([name]) => `override ${at + 1 + offset}: ${name}`),
    );

    expect(undone).toEqual([]);
    expect(config.rules).toBeUndefined();
  });

  it("grounds every scoped override in a cited source and never reuses a reason outside one series", () => {
    expect(reasons.overrides.map((entry) => entry.override)).toEqual(
      config.overrides,
    );
    expect(unclear(reasons.overrides)).toEqual([]);

    const runs = reasons.overrides.filter(
      (entry, index) =>
        entry.series !== true ||
        reasons.overrides[index - 1]?.reason !== entry.reason,
    );

    const stated = [
      ...reasons.adaptations.map((group) => group.reason),
      ...runs.map((run) => run.reason),
    ];

    expect(
      stated.filter((reason, index) => stated.indexOf(reason) !== index),
    ).toEqual([]);
  });
});

test("records a distinct decision for every optional Landmines rule outside the active policy", () => {
  const omitted = [
    "landmines-structure/colocated-tests",
    "landmines-structure/package-exports",
    "landmines-structure/test-file-names",
    "landmines-style/no-comments",
    "landmines-testing/no-fixed-sleep",
    "landmines-testing/no-flake-masking",
    "landmines-testing/no-test-doubles",
    "landmines-testing/no-unsignaled-poll",
    "landmines-testing/strict-msw",
    "landmines-types/no-explicit-return-types",
  ];

  expect(Object.keys(reasons.landmines)).toEqual(omitted);
  const explanations = Object.values(reasons.landmines);
  expect(new Set(explanations).size).toBe(omitted.length);
  expect(explanations.flatMap(problems)).toEqual([]);
  expect(JSON.stringify(config)).not.toContain("landmines-");
});
