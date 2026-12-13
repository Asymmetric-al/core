import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as TenantAddress from "../../../packages/auth/tenant-address";

const work = vi.hoisted(() => ({
  forms: 0,
  characters: 0,
  formBudget: Number.POSITIVE_INFINITY,
  characterBudget: Number.POSITIVE_INFINITY,
}));

function spend(text: unknown, form: boolean) {
  if (form) {
    work.forms += 1;
  }

  work.characters += typeof text === "string" ? text.length : 0;

  if (work.forms > work.formBudget || work.characters > work.characterBudget) {
    throw new Error("the host gate's work bound is exceeded");
  }
}

vi.mock("../../../packages/auth/tenant-address", async (importOriginal) => {
  const actual = await importOriginal<typeof TenantAddress>();

  return Object.fromEntries(
    Object.entries(actual).map(([name, value]) => [
      name,
      typeof value === "function"
        ? (...args: unknown[]) => {
            spend(args[0], true);

            return (value as (...inner: unknown[]) => unknown)(...args);
          }
        : value,
    ]),
  );
});

vi.mock("@asym/database/supabase/config", () => ({
  getSupabasePublicConfig: () => ({
    url: "https://example.supabase.co",
    key: "anon-key",
    keyType: "anon",
  }),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    rpc: async () => ({ data: true, error: null }),
  }),
}));

const { admitOperatorArea, refuseEveOffOperations } =
  await import("../../../packages/auth/operator-area");

const { operatorPathFacts } =
  await import("../../../packages/auth/operator-path");

const OPS = "ops.example:3130";
const UPPER = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
const FORM_BOUND = 400;
const CHARACTER_FACTOR = 200;
const REPEATS = 2_000;

const SHAPES: [string, (repeats: number) => string][] = [
  [
    "a tenant address with overlapping operator roots after decoding",
    (n) => `/${UPPER}/api/operator/%64omains${".rsc".repeat(n)}`,
  ],
  [
    "an upper-case tenant address with .rsc suffixes",
    (n) => `/${UPPER}/x${".rsc".repeat(n)}`,
  ],
  [
    "an upper-case tenant address with segment markers",
    (n) => `/${UPPER}/x${".segments/a".repeat(n)}`,
  ],
  [
    "an upper-case tenant address with markers and suffixes mixed",
    (n) =>
      `/${UPPER}/x${".segments/a.rsc".repeat(n / 2)}${".rsc".repeat(n / 2)}`,
  ],
  [
    "an upper-case tenant address with markers each before .json",
    (n) => `/${UPPER}/_next/data/b/operator/q${".json.segments/a".repeat(n)}`,
  ],
  [
    "an upper-case tenant address with encoded markers",
    (n) => `/${UPPER}/x${"%2Esegments/a".repeat(n)}`,
  ],
  [
    "an upper-case tenant address with twice-encoded markers and suffixes",
    (n) => `/${UPPER}/x${"%252Esegments/a%252Ersc".repeat(n)}`,
  ],
  [
    "an upper-case tenant address with encoded parameters before markers",
    (n) => `/${UPPER}/x${"%3Bq.segments/".repeat(n)}`,
  ],
  [
    "a lower-case tenant address with markers",
    (n) => `/${UPPER.toLowerCase()}/operator${".segments/a".repeat(n)}`,
  ],
  [
    "an upper-case sub-role address with markers",
    (n) => `/~FINANCE/x${".segments/a.rsc".repeat(n)}`,
  ],
  ["a bare path with markers", (n) => `/operator${".segments/a".repeat(n)}`],
  ["a bare path with .rsc suffixes", (n) => `/x${".rsc".repeat(n)}`],
  [
    "the data route with markers",
    (n) => `/_next/data/b/operator${".segments/a.json".repeat(n)}`,
  ],
  [
    "the operator API with parameters and slashes",
    (n) => `/api/operator${";x//".repeat(n)}`,
  ],
];

const MODES = [
  { name: "off", base: "" },
  { name: "on", base: "/admin" },
] as const;

function requestFor(base: string, path: string) {
  return new NextRequest(`http://${OPS}${base}${path}`, {
    headers: { host: OPS },
    ...(base ? { nextConfig: { basePath: base } } : {}),
  });
}

async function measure(base: string, path: string) {
  const request = requestFor(base, path);
  const decode = globalThis.decodeURIComponent;
  vi.spyOn(globalThis, "decodeURIComponent").mockImplementation((text) => {
    spend(text, false);

    return decode(text);
  });
  work.forms = 0;
  work.characters = 0;
  work.formBudget = FORM_BOUND;
  work.characterBudget = CHARACTER_FACTOR * path.length;

  try {
    await admitOperatorArea(request, process.env);
    refuseEveOffOperations(request, process.env);

    return { forms: work.forms, characters: work.characters };
  } finally {
    work.formBudget = Number.POSITIVE_INFINITY;
    work.characterBudget = Number.POSITIVE_INFINITY;
    vi.mocked(globalThis.decodeURIComponent).mockRestore();
  }
}

beforeEach(() => {
  vi.stubEnv("OPERATIONS_NAMES", OPS);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(MODES)(
  "AL-2910 lane A2d: the host gate bounds address calls and argument lengths, switch $name",
  (mode) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
    });

    it.each(SHAPES)(
      `%s, ${REPEATS} times: at most ${FORM_BOUND} address calls and ${CHARACTER_FACTOR} input units passed per path unit, the same forms at twice the length`,
      async (_shape, build) => {
        const path = build(REPEATS);
        const once = await measure(mode.base, path);
        expect(once.forms).toBeLessThanOrEqual(FORM_BOUND);
        expect(once.characters).toBeLessThanOrEqual(
          CHARACTER_FACTOR * path.length,
        );
        const longer = build(REPEATS * 2);
        const twice = await measure(mode.base, longer);
        expect(twice.forms).toBe(once.forms);
        expect(twice.characters).toBeLessThanOrEqual(
          2 * once.characters + 4 * CHARACTER_FACTOR,
        );
      },
    );
  },
);

describe("AL-2910 lane A2d: suffix work across overlapping path prefixes", () => {
  it.each(["", ".segments/a"])(
    "bounds the actual .rsc probes on a run followed by %j",
    (tail) => {
      for (const count of [256, 512]) {
        const path = `/${UPPER}/x${".rsc".repeat(count)}${tail}`;
        const starts = vi.spyOn(String.prototype, "startsWith");
        let probes: number;

        try {
          operatorPathFacts(path);
          probes = starts.mock.calls.filter(([part]) => part === ".rsc").length;
        } finally {
          starts.mockRestore();
        }

        expect(probes).toBeGreaterThanOrEqual(count);
        expect(probes).toBeLessThanOrEqual(5 * count + 8);
      }
    },
  );
});
