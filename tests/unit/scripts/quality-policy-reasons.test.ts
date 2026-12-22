import { isDeepStrictEqual } from "node:util";

import landmines from "ultracite/oxlint/landmines";
import { describe, expect, it, test } from "vitest";

import config, {
  parityRules,
  presetParityRules,
  scopedPresetParityRules,
  reasons,
} from "../../../oxlint.config.mts";

const { sources } = reasons;

const everySource = "**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}";

const citation =
  /^(Design \d+\.\d+|Design L\d+|Decision 6\.\d+|PL-\d+(?: F\d+)?|TS-\d+|AL-\d+|ADR-\d+)(?: tier \d+)?: (.+)$/u;

const recorded = /^(?:Design|Decision|PL-|TS-)/u;

const source = (cited: string) => cited.replace(/ F\d+$/u, "");

const defined = (cited: string) =>
  !recorded.test(cited) || Object.hasOwn(sources, source(cited));

const cites = (reason: string) => citation.exec(reason)?.[1] ?? "";

const archived = new Set([
  "Design 4.1",
  "Design 4.2",
  "Design 4.3",
  "Design 4.4",
  "Design 4.5",
  "Design L2",
  "Design L3",
  "Design L5",
  "Design L10",
  "Decision 6.1",
  "Decision 6.7",
  "Decision 6.8",
  "Decision 6.13",
  "Decision 6.14",
  "Decision 6.21",
  "PL-0",
  "TS-3",
]);

const unrecordable = (keys: string[]) =>
  keys.filter((key) => !archived.has(key) && !/^AL-\d+$/u.test(key));

const adaptationCitation = /^(?:Design 4\.2|Decision 6\.\d+|AL-\d+)$/u;

const ungrounded = (stated: string[]) =>
  stated.filter(
    (reason) =>
      !adaptationCitation.test(cites(reason)) ||
      !Object.hasOwn(sources, cites(reason)),
  );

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
      : [`cites ${cited}, which reasons.sources never defines`]),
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

  it("grounds every adaptation, once, in design 4.2 or a decision the register records", () => {
    const names = reasons.adaptations.flatMap((group) =>
      Object.keys(group.rules),
    );

    const stated = reasons.adaptations.map((group) => group.reason);

    expect(new Set(names).size).toBe(names.length);
    expect(new Set(stated).size).toBe(stated.length);
    expect(unclear(reasons.adaptations)).toEqual([]);
    expect(ungrounded(stated)).toEqual([]);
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
    expect(config).not.toHaveProperty("rules");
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

const omissions = Object.entries(reasons.landmines).flatMap(
  ([presetLevel, rules]) =>
    Object.entries(rules).map(([name, reason]) => ({
      name,
      presetLevel,
      reason,
    })),
);

test("reviews every optional Landmines rule when its name or preset severity changes", () => {
  const upstream = Object.entries(landmines.rules).map(([name, setting]) => [
    name,
    Array.isArray(setting) ? setting[0] : setting,
  ]);

  const reviewed = omissions.map(({ name, presetLevel }) => [
    name,
    presetLevel,
  ]);

  expect(reviewed).toHaveLength(upstream.length);
  expect(Object.fromEntries(reviewed)).toEqual(Object.fromEntries(upstream));
});

test("keeps each omitted Landmines rule out of the policy for a distinct reason", () => {
  expect(new Set(omissions.map(({ reason }) => reason)).size).toBe(
    omissions.length,
  );
  expect(unclear(omissions)).toEqual([]);
  expect(JSON.stringify(config)).not.toContain("landmines");
});

describe("the register of cited sources", () => {
  const everyReason = [
    reasons.category.reason,
    ...reasons.adaptations.map((group) => group.reason),
    ...reasons.overrides.map((entry) => entry.reason),
    ...omissions.map(({ reason }) => reason),
  ];

  it("records exactly the design sections, decisions and tasks the reasons cite, and each adaptation's issue", () => {
    const needed = new Set([
      ...everyReason.flatMap((reason) => {
        const cited = cites(reason);

        return recorded.test(cited) ? [source(cited)] : [];
      }),
      ...reasons.adaptations.map((group) => cites(group.reason)),
    ]);

    expect(Object.keys(sources).toSorted()).toEqual([...needed].toSorted());
  });

  it("holds no id but those the archived change defined and Core issues", () => {
    expect(unrecordable(Object.keys(sources))).toEqual([]);
    expect(
      unrecordable([
        "Design 4.3",
        "Design 4.6",
        "Decision 6.30",
        "PL-9",
        "TS-33",
        "ADR-3",
        "AL-12",
      ]),
    ).toEqual(["Design 4.6", "Decision 6.30", "PL-9", "TS-33", "ADR-3"]);
  });

  it("keeps each recorded source trimmed, distinct, closed with a period and at least twelve words long", () => {
    const texts = Object.values(sources);

    expect(new Set(texts).size).toBe(texts.length);
    expect(
      Object.entries(sources).filter(
        ([, text]) =>
          text.trim() !== text ||
          !text.endsWith(".") ||
          text.split(/\s+/u).length < 12,
      ),
    ).toEqual([]);
  });

  it("refuses a reason that cites a source the register does not record", () => {
    expect(
      problems("Decision 6.99: a decision that no record defines anywhere."),
    ).toEqual(["cites Decision 6.99, which reasons.sources never defines"]);
    expect(
      problems("Design 9.9: a design section that no record defines anywhere."),
    ).toEqual(["cites Design 9.9, which reasons.sources never defines"]);
    expect(
      problems("PL-99 F1: a parity task that no record defines anywhere."),
    ).toEqual(["cites PL-99 F1, which reasons.sources never defines"]);
  });

  it("refuses an adaptation whose issue the register does not record", () => {
    expect(
      ungrounded([
        "AL-1: an adaptation whose decision no register entry records.",
        "Design 4.5: repairs never ground an adaptation of the preset.",
      ]),
    ).toHaveLength(2);
  });
});
