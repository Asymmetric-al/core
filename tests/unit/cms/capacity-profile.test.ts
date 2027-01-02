import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  budgetLimit,
  CAPACITY_PROFILE,
  COHORTS,
  NOT_MEASURED,
  REQUIRED_CELLS,
  SAFE_LIMITS,
  withinBudget,
} from "@asym/lib/cms/capacity-profile";
import type { BudgetName } from "@asym/lib/cms/capacity-profile";
import {
  cohortSupport,
  readCapacityProfile,
} from "@asym/lib/cms/capacity-profile-reader";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { VERIFIED_NAME_TIMEOUT_MS } from "../../../packages/auth/verified-name";
import {
  VIDEO_START_LIMIT,
  visibleTitle,
} from "../../../packages/database/cms-video";

const root = path.resolve(import.meta.dirname, "../../..");
const source = "packages/lib/cms/capacity-profile.ts";

const FINGERPRINTS = new Map([
  [1, "aac084c70d44ed2813c2a4e69bb5049e811049f52690195a49cffb6e886d032f"],
  [2, "194dc904d6524aa7f10d0329a3873e0f4e1a24dd8fdb296565ee231ef0432b1a"],
  [3, "74f70c4673c54f46c8d63d20bb8ee59eabc5f0d0446a2c3c412fbbb94308e687"],
  [4, "81592d096ef94914a40c78bdcc74439ede5a74aca69d0b695a45c4b02f9c81c4"],
]);

const names = Object.keys(CAPACITY_PROFILE.budgets).filter(
  (name): name is BudgetName => name in CAPACITY_PROFILE.budgets,
);

const digest = (value: z.infer<ReturnType<typeof z.json>>) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

const fingerprint = () =>
  digest({
    budgets: [...names]
      .sort()
      .map((name) => [
        name,
        CAPACITY_PROFILE.budgets[name].lane,
        CAPACITY_PROFILE.budgets[name].unit,
        CAPACITY_PROFILE.budgets[name].limit,
      ]),
    cohorts: z.json().parse(CAPACITY_PROFILE.cohorts),
  });

const copy = () => structuredClone(CAPACITY_PROFILE);

const measured = (value: number) => ({
  value,
  place: "production" as const,
  date: "2027-01-10",
  commit: "a".repeat(40),
  environment: "Public website, 28 days of visits",
  command: "field report 12",
  sampleSize: 1200,
});

const CEILINGS = [
  ["largest contentful paint (ms, 75th percentile)", 2500],
  ["interaction to next paint (ms, 75th percentile)", 200],
  ["cumulative layout shift (75th percentile)", 0.1],
] as const;

const VISITOR_CELLS = ["phone", "computer"].flatMap((device) =>
  CEILINGS.map(([metric, ceiling]) => ({
    cell: `visitor, ${device}: ${metric}`,
    ceiling,
  })),
);

const DIMENSIONS = {
  public: [
    "domains",
    "locales",
    "public sessions",
    "places",
    "devices",
    "networks",
    "dynamic sources",
    "items in one list",
    "search entries",
  ],
  staff: [
    "organizations",
    "websites",
    "pages",
    "page tree depth",
    "source records",
    "menus",
    "redirects",
    "versions",
    "autosaves",
    "reusable sections",
    "topics",
    "forms",
    "saved views",
    "trash",
    "presentation packages",
    "presentation variants",
    "pictures",
    "picture bytes",
    "picture pixels",
    "editors at once",
    "tabs at once",
    "previews",
    "releases",
  ],
  background: [
    "schedules",
    "imports",
    "exports",
    "picture renditions",
    "reconciliation",
  ],
};

const SURFACES = {
  public: [
    "public pages",
    "public search",
    "picture delivery",
    "form acceptance",
  ],
  staff: [
    "lists",
    "page tree",
    "search",
    "open",
    "save",
    "autosave",
    "history",
    "preview",
    "release validation",
    "release preparation",
    "release activation",
    "rollback",
    "picture upload",
  ],
  background: [
    "public convergence",
    "reindex",
    "scheduling",
    "picture preparation",
    "form routing",
    "operational recovery",
  ],
};

const OUTCOMES = [
  "latency",
  "tail latency",
  "throughput",
  "queue age",
  "freshness",
  "correctness",
  "errors",
  "availability",
  "storage growth",
  "database queries",
  "database connections",
  "recovery",
  "fairness",
  "headroom",
  "unit cost",
];

const SITUATIONS = [
  "warm",
  "cold",
  "cache miss",
  "deployment",
  "migration",
  "sustained",
  "burst",
  "correlated peak",
  "noisy neighbor",
  "abuse",
  "slow dependency",
  "partial outage",
  "recovery",
  "rollback",
];

const LANES = ["public", "staff", "background"] as const;

const EXPECTED_CELLS = LANES.flatMap((lane) =>
  [
    ...DIMENSIONS[lane].map((name) => `workload: ${name}`),
    ...SURFACES[lane].flatMap((surface) =>
      OUTCOMES.map((outcome) => `${surface}: ${outcome}`),
    ),
    ...SITUATIONS.map((name) => `situation: ${name}`),
    ...(lane === "public" ? VISITOR_CELLS.map(({ cell }) => cell) : []),
  ].map((cell) => ({ lane, cell })),
);

const evidence = (cell: string) => {
  const ceiling: number | undefined = VISITOR_CELLS.find(
    (entry) => entry.cell === cell,
  )?.ceiling;

  return {
    target: { value: ceiling ?? 200, bound: "at most" as const },
    result: measured(ceiling ?? 150),
  };
};

const complete = () => ({
  ...copy(),
  cohorts: Object.fromEntries(
    COHORTS.map((cohort) => [
      cohort,
      Object.fromEntries(
        Object.entries(REQUIRED_CELLS).map(([lane, cells]) => [
          lane,
          Object.fromEntries(cells.map((cell) => [cell, evidence(cell)])),
        ]),
      ),
    ]),
  ),
});

const withPublicCell = (
  cell: string,
  value: ReturnType<typeof evidence> | typeof NOT_MEASURED,
) => {
  const profile = complete();
  const typical = profile.cohorts.typical ?? {};

  return readCapacityProfile({
    ...profile,
    cohorts: {
      ...profile.cohorts,
      typical: { ...typical, public: { ...typical.public, [cell]: value } },
    },
  });
};

describe("Website capacity profile", () => {
  it("reads the current profile and an older version whose limits have since changed", () => {
    expect(readCapacityProfile(copy())).toEqual(CAPACITY_PROFILE);

    const older = {
      ...copy(),
      version: 1,
      budgets: {
        "page.columns": {
          lane: "public",
          unit: "columns",
          limit: 3,
          owner: "apps/donor",
          basis: { kind: "decided", source: "AL-1" },
        },
      },
    };

    expect(readCapacityProfile(older, 2)).toEqual(older);
  });

  it.each([0, -1, 1.5, "1", null, undefined, 2])(
    "refuses the unsupported version %s",
    (version) => {
      expect(() => readCapacityProfile({ ...copy(), version }, 1)).toThrow(
        z.ZodError,
      );
    },
  );

  it("refuses unknown fields and an unknown or missing lane at every level", () => {
    const profile = copy();
    const budget = profile.budgets["menu.links"];
    const { lane: _lane, ...noLane } = budget;
    const { background: _background, ...twoLanes } = profile.cohorts.typical;

    for (const broken of [
      { ...profile, plan: "large" },
      { ...profile, budgets: {} },
      { ...profile, budgets: { a: { ...budget, plan: 1 } } },
      { ...profile, budgets: { a: { ...budget, lane: "partner" } } },
      { ...profile, budgets: { a: noLane } },
      { ...profile, cohorts: {} },
      { ...profile, cohorts: { ...profile.cohorts, huge: twoLanes } },
      { ...profile, cohorts: { ...profile.cohorts, typical: twoLanes } },
      {
        ...profile,
        cohorts: {
          ...profile.cohorts,
          typical: { ...profile.cohorts.typical, partner: {} },
        },
      },
    ]) {
      expect(() => readCapacityProfile(broken)).toThrow(z.ZodError);
    }
  });

  it("refuses a profile that leaves out one required cell or adds one", () => {
    for (const cohort of COHORTS) {
      const profile = copy();
      const [cell = "", ...rest] = REQUIRED_CELLS.staff;

      const staff = Object.fromEntries(
        rest.map((name) => [name, NOT_MEASURED]),
      );

      for (const changed of [
        staff,
        { ...staff, [cell]: NOT_MEASURED, extra: NOT_MEASURED },
        {},
      ]) {
        expect(() =>
          readCapacityProfile({
            ...profile,
            cohorts: {
              ...profile.cohorts,
              [cohort]: { ...profile.cohorts[cohort], staff: changed },
            },
          }),
        ).toThrow(z.ZodError);
      }
    }
  });

  it("keeps every number of a version. A changed number needs a new version, a migration that raises the release default, and a new line here", () => {
    expect(fingerprint()).toBe(FINGERPRINTS.get(CAPACITY_PROFILE.version));
    expect([...FINGERPRINTS.keys()]).toEqual(
      Array.from({ length: CAPACITY_PROFILE.version }, (_, i) => i + 1),
    );
  });

  it("gives every limit a positive whole number and an owner that exists", () => {
    for (const name of names) {
      const { limit, owner } = CAPACITY_PROFILE.budgets[name];
      expect(Number.isSafeInteger(limit) && limit > 0, name).toBe(true);
      expect(budgetLimit(name)).toBe(limit);

      expect(
        owner.startsWith("database function ") ||
          existsSync(path.join(root, owner)),
        `${name}: ${owner}`,
      ).toBe(true);
    }
  });

  it("keeps each fixed number for a broken limit equal to the number in the list", () => {
    const fixed = names.filter((name) => name in SAFE_LIMITS);
    expect(SAFE_LIMITS).toEqual(
      Object.fromEntries(
        fixed.map((name) => [name, CAPACITY_PROFILE.budgets[name].limit]),
      ),
    );
  });

  it.each(names)("admits %s at its limit and refuses one more", (name) => {
    const { limit } = CAPACITY_PROFILE.budgets[name];
    expect(withinBudget(name, 0)).toEqual({ ok: true });
    expect(withinBudget(name, limit)).toEqual({ ok: true });
    expect(withinBudget(name, limit + 1)).toEqual({
      ok: false,
      limit,
      value: limit + 1,
    });
  });

  it("agrees with the packages that cannot read the profile and keep their own number", () => {
    const longest = budgetLimit("video.titleCharacters");

    expect(VIDEO_START_LIMIT).toBe(budgetLimit("video.startSeconds"));
    expect(VERIFIED_NAME_TIMEOUT_MS).toBe(budgetLimit("public.readTime"));
    expect(visibleTitle.safeParse("a".repeat(longest)).success).toBe(true);
    expect(visibleTitle.safeParse("a".repeat(longest + 1)).success).toBe(false);
  });

  it("never reads an empty or broken value as no limit", () => {
    for (const value of [
      undefined,
      null,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -1,
    ]) {
      expect(withinBudget("page.sections", value)).toEqual({
        ok: false,
        limit: 50,
        value,
      });
    }
  });

  it.each([Number.POSITIVE_INFINITY, Number.NaN, 0, -5, 1.5, null, undefined])(
    "refuses a profile whose limit is %s",
    (limit) => {
      const profile = copy();

      expect(() =>
        readCapacityProfile({
          ...profile,
          budgets: {
            ...profile.budgets,
            "page.sections": { ...profile.budgets["page.sections"], limit },
          },
        }),
      ).toThrow(z.ZodError);
    },
  );

  it("calls no size of organization supported today and names each cell that is not measured", () => {
    for (const cohort of COHORTS) {
      const support = cohortSupport(CAPACITY_PROFILE, cohort);
      expect(support.supported).toBe(false);
      expect(support.missing).toHaveLength(
        Object.values(REQUIRED_CELLS).flat().length,
      );
    }
  });

  it("asks for each workload, surface, outcome and situation on its own, and for the visitor targets", () => {
    expect(
      LANES.flatMap((lane) =>
        REQUIRED_CELLS[lane].map((cell) => ({ lane, cell })),
      ),
    ).toEqual(EXPECTED_CELLS);

    for (const cohort of COHORTS) {
      expect(CAPACITY_PROFILE.cohorts[cohort].public).toMatchObject(
        Object.fromEntries(
          VISITOR_CELLS.map(({ cell, ceiling }) => [
            cell,
            {
              target: { value: ceiling, bound: "at most" },
              result: NOT_MEASURED,
            },
          ]),
        ),
      );
    }
  });

  it("supports no size when any one required measurement is absent", () => {
    const full = readCapacityProfile(complete());

    for (const { lane, cell } of EXPECTED_CELLS) {
      const lanes = full.cohorts.typical;

      const support = (value: Record<string, typeof NOT_MEASURED>) => {
        const { [cell]: _absent, ...rest } = lanes[lane];

        return cohortSupport(
          {
            ...full,
            cohorts: {
              ...full.cohorts,
              typical: { ...lanes, [lane]: { ...rest, ...value } },
            },
          },
          "typical",
        );
      };

      const refused = { supported: false, missing: [`${lane}, ${cell}`] };
      expect(support({}), cell).toEqual(refused);
      expect(support({ [cell]: NOT_MEASURED }), cell).toEqual(refused);
    }
  });

  it.each(VISITOR_CELLS)(
    "holds $cell to $ceiling, whatever target the profile states",
    ({ cell, ceiling }) => {
      const over = ceiling * 1.01;
      const target = { value: ceiling, bound: "at most" as const };
      const refused = { supported: false, missing: [`public, ${cell}`] };

      const support = (value: ReturnType<typeof evidence>) =>
        cohortSupport(withPublicCell(cell, value), "typical");

      expect(support({ target, result: measured(ceiling) }).supported).toBe(
        true,
      );
      expect(
        support({
          target: { ...target, value: ceiling / 2 },
          result: measured(ceiling / 2),
        }).supported,
      ).toBe(true);

      for (const broken of [
        { target, result: measured(over) },
        { target: { ...target, value: over }, result: measured(over) },
        { target: { ...target, value: over }, result: measured(ceiling / 2) },
        {
          target: { ...target, value: ceiling / 2 },
          result: measured(ceiling),
        },
      ]) {
        expect(support(broken)).toEqual(refused);
      }

      const turned = withPublicCell(cell, evidence(cell));
      const typical = turned.cohorts.typical;

      expect(
        cohortSupport(
          {
            ...turned,
            cohorts: {
              ...turned.cohorts,
              typical: {
                ...typical,
                public: {
                  ...typical.public,
                  [cell]: {
                    target: { value: ceiling, bound: "at least" },
                    result: measured(ceiling),
                  },
                },
              },
            },
          },
          "typical",
        ),
      ).toEqual(refused);
    },
  );

  it("supports a size only when every required cell has a production result that meets its target", () => {
    expect(cohortSupport(readCapacityProfile(complete()), "typical")).toEqual({
      supported: true,
      missing: [],
    });

    const cell = REQUIRED_CELLS.background[0] ?? "";
    const target = { value: 200, bound: "at most" as const };

    for (const broken of [
      NOT_MEASURED,
      { target, result: NOT_MEASURED },
      { target: NOT_MEASURED, result: measured(150) },
      { target, result: measured(201) },
      {
        target: { ...target, bound: "at least" as const },
        result: measured(150),
      },
      { target, result: { ...measured(150), place: "local" as const } },
    ]) {
      const profile = complete();
      const typical = profile.cohorts.typical ?? {};

      const read = readCapacityProfile({
        ...profile,
        cohorts: {
          ...profile.cohorts,
          typical: {
            ...typical,
            background: { ...typical.background, [cell]: broken },
          },
        },
      });

      expect(cohortSupport(read, "typical")).toEqual({
        supported: false,
        missing: [`background, ${cell}`],
      });
      expect(cohortSupport(read, "minimum").supported).toBe(true);
    }
  });

  it("does not call an empty list of cells supported", () => {
    expect(
      cohortSupport(
        {
          ...CAPACITY_PROFILE,
          cohorts: {
            ...CAPACITY_PROFILE.cohorts,
            typical: { public: {}, staff: {}, background: {} },
          },
        },
        "typical",
      ).supported,
    ).toBe(false);
  });

  it("names no provider and imports nothing, so a page in the browser reads the same numbers", async () => {
    const code = readFileSync(path.join(root, source), "utf-8");

    expect(code).not.toMatch(
      /vercel|supabase|inngest|cloudinary|resend|stripe|sentry|payload|postgres|next\.?js|aws|cloudflare/i,
    );
    expect(code).not.toMatch(/\bimport\b|\brequire\b|process\.|globalThis/);

    const { build } = await import("vite");

    const built = await build({
      configFile: false,
      logLevel: "silent",
      root,
      build: {
        write: false,
        minify: true,
        lib: { entry: source, formats: ["es"], fileName: "capacity" },
      },
    });

    const [bundle] = [built].flat();

    const chunk = bundle && "output" in bundle ? bundle.output[0] : undefined;

    const browser: unknown = await import(
      /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(chunk?.code ?? "").toString("base64")}`
    );

    expect(browser).toMatchObject({ CAPACITY_PROFILE });
  });
});
