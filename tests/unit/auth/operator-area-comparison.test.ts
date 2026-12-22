import { NextRequest } from "next/server";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";

interface OperatorSession {
  user: { id: string } | null;
}

const session = vi.hoisted((): OperatorSession => ({ user: null }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The comparison requests carry no session cookie. Both the bounded operator gate and its reference need the same authenticated operator and list result on every seeded request.
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: session.user }, error: null }),
    },
    rpc: async () => ({ data: true, error: null }),
  }),
}));

const bounded = await import("../../../packages/auth/operator-area");

const { operatorPathFacts } =
  await import("../../../packages/auth/operator-path");

const unbounded =
  await import("../../../packages/auth/tests/fixtures/unbounded-operator-area");

const NOT_FOUND = JSON.stringify({
  status: 404,
  headers: [
    ["cache-control", "no-store"],
    ["x-robots-tag", "noindex"],
  ],
  body: "",
});

const SEED = Number(process.env.OPERATOR_AREA_COMPARISON_SEED ?? 0x5e_ed_29_10);
const CLASSIFIED_PATHS = 20_000;
const ADMITTED_PATHS = 3000;
const OPS = "ops.example:3130";
const USER = "00000000-0000-4000-8000-0000000000a1";
const UPPER = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
const LOWER = UPPER.toLowerCase();
const MIXED = "AaAaAaAa-aAaA-4AaA-8aAa-AaAaAaAaAaAa";

const HEADS = [
  "",
  "",
  "",
  "",
  `/${UPPER}`,
  `/${LOWER}`,
  `/${MIXED}`,
  `/${LOWER}~finance`,
  `/${UPPER}~FINANCE`,
  `/%41${UPPER.slice(1)}`,
  `/%2541${UPPER.slice(1)}`,
  "/~finance",
  "/~FINANCE",
  "/~Member_Care",
  "/%7Efinance",
  "/%257Efinance",
  "/_next/data/b",
  "/_next/data/build-id",
  `/_next/data/b/${UPPER}`,
  "/_next/data/b/~finance",
];

const WORDS = [
  "/operator",
  "/OPERATOR",
  "/Operator",
  "/%6Fperator",
  "/%256Fperator",
  "/operator/domains",
  "/api/operator",
  "/api/operator/domains",
  "/API/operator/domains",
  "/%61pi/operator/domains",
  "/%2561pi/operator/domains",
  "/api/%6Fperator/mfa",
  "/settings/eve",
  "/Settings/EVE",
  "/settings/%65ve",
  "/api/admin/eve",
  "/api/admin/eve/governance",
  "/api/Admin/EVE",
  "/operators",
  "/operatorx",
  "/api/operators",
  "/settings/eve-something",
  "/settings/everyone",
  "/api/admin/evening",
  "/x",
  "/q",
  "",
];

const TAILS = [
  ".rsc",
  ".rsc.rsc",
  ".RSC",
  ".segments/_full.segment.rsc",
  ".segments/_tree.segment.rsc",
  ".segments/",
  ".segments/x",
  ".SEGMENTS/z",
  "%2Esegments/_full.segment",
  "%252Esegments/x",
  "%2Ersc",
  "%252Ersc",
  ".json",
  "/x.json",
  ";x",
  ";",
  "//",
  "/",
  "%2F",
  "%252F",
  "%3B",
  "%3Bx",
  "%253B",
  "%25",
  "%zz",
  "%",
  "%e2%80%a8",
  "%E2%80%A9",
  "%c3%a9",
  "%e9",
  "%0A",
  "%09",
  "%5C",
  "/q.segments/z",
  "/domains",
  "/x.segments/y.json",
];

const RAW_ONLY = ["\t", "\\", "\n", "\u2028", "é", "//"];

const NAMED_PATHS = [
  "/api/operator",
  "/~finance/operator",
  "/~FINANCE/operator",
  "/API/operator/domains",
  `/${UPPER}/_next/data/b/operator/q.segments/z.json.segments/w`,
  `/${UPPER}/_next/data/b/operator/q.segments/z.json`,
  `/${UPPER}/api%25253Bx.segments/operator.rsc.segments/w`,
  `/${UPPER}/api%2525252525253Bx.segments/operator.rsc.segments/w`,
  `/${UPPER}/%2f_next/data/b/operator/%zz.json.segments/y`,
  `/${UPPER}/_next/data/b/%6fperator/%e2%80%a8.json.segments/%zz`,
  `/${UPPER}/_next/data/b/%6fperator/%e2%80%a8.json.segments/x.json.segments/%zz`,
  `/${UPPER}/_next/data/b/%25252525256fperator/%e2%80%a8.json.segments/%zz`,
  `/${UPPER}/%252525252f%252525252525256fperator`,
  `/${UPPER}/%2525252f%2525252525256fperator`,
  `/${UPPER}/~finance%3Bx.segments/operator.rsc.segments/w`,
  `/${UPPER}/%3Bz.segments/operator.segments/w`,
  `/${UPPER}/operator%3Bq.rsc.rsc`,
  `/${UPPER}/x.segments/operator.rsc.segments/y`,
  `/${UPPER}/_next/data/b/~finance/operator.json`,
  "/_next/data/b/operator.segments/x.json",
  "/operator.segments/x.segments/y",
  "/x.segments/operator.segments/y",
];

function random(seed: number) {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pathGenerator(seed: number, raw: boolean) {
  const sample = random(seed);

  const pick = <T>(items: readonly T[]): T => {
    const item = items[Math.floor(sample() * items.length)];
    assert.isDefined(item);

    return item;
  };

  const pieces = raw ? [...TAILS, ...WORDS, ...RAW_ONLY] : [...TAILS, ...WORDS];

  const flipCase = (text: string) =>
    text.replaceAll(/[A-Za-z]/g, (letter) => {
      if (sample() >= 0.08) {
        return letter;
      }

      return letter === letter.toLowerCase()
        ? letter.toUpperCase()
        : letter.toLowerCase();
    });

  const encodeOneLetter = (text: string) => {
    const letters = [...text.matchAll(/[a-z~.]/gi)];

    if (letters.length === 0) {
      return text;
    }

    const { index } = pick(letters);
    const code = text.codePointAt(index);
    assert.isDefined(code);
    const escape = `%${code.toString(16)}`;
    const encoded = sample() < 0.5 ? escape.toUpperCase() : escape;

    return `${text.slice(0, index)}${encoded}${text.slice(index + 1)}`;
  };

  const addLayer = (text: string) => {
    const from = Math.floor(sample() * text.length);
    const to = from + Math.floor(sample() * (text.length - from + 1));

    return `${text.slice(0, from)}${text.slice(from, to).replaceAll("%", "%25")}${text.slice(to)}`;
  };

  return () => {
    let path = pick(HEADS);

    if (sample() < 0.2) {
      path += pick([";x", "//", "%2F", ";"]);
    }

    path += pick(WORDS);
    const tails = Math.floor(sample() * 5);

    for (let count = 0; count < tails; count += 1) {
      path += pick(pieces);
    }

    if (sample() < 0.3) {
      path = encodeOneLetter(path);
    }

    if (sample() < 0.3) {
      path = addLayer(path);
    }

    if (sample() < 0.3) {
      path = flipCase(path);
    }

    return path.startsWith("/") ? path : `/${path}`;
  };
}

type Variant = {
  name: string;
  method: "GET" | "POST";
  host: string;
  user: { id: string } | null;
  headers: Record<string, string>;
};

const VARIANTS: Variant[] = [
  {
    name: "a signed-out read",
    method: "GET",
    host: OPS,
    user: null,
    headers: {},
  },
  {
    name: "an operator's read",
    method: "GET",
    host: OPS,
    user: { id: USER },
    headers: {},
  },
  {
    name: "a foreign write",
    method: "POST",
    host: OPS,
    user: { id: USER },
    headers: {
      origin: "https://evil.example",
      "sec-fetch-site": "cross-site",
      "content-type": "application/json",
    },
  },
  {
    name: "an operator's own write",
    method: "POST",
    host: OPS,
    user: { id: USER },
    headers: {
      origin: `http://${OPS}`,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
  },
  {
    name: "a read on another host",
    method: "GET",
    host: "unlisted.example",
    user: { id: USER },
    headers: {},
  },
];

const MODES = [
  { name: "off", base: "" },
  { name: "on", base: "/admin" },
] as const;

function requestFor(base: string, path: string, variant: Variant) {
  return new NextRequest(`http://${OPS}${base}${path}`, {
    method: variant.method,
    headers: { host: variant.host, ...variant.headers },
    nextConfig: base ? { basePath: base } : undefined,
  });
}

async function answerOf(response: Response | null) {
  if (response === null) {
    return "not the gate's";
  }

  return JSON.stringify({
    status: response.status,
    headers: [...response.headers.entries()].sort((a, b) => {
      const left = a.join(",");
      const right = b.join(",");

      if (left === right) {
        return 0;
      }

      return left < right ? -1 : 1;
    }),
    body: await response.text(),
  });
}

const INTENDED_DIFFERENCES: {
  reason: string;
  applies: (
    mode: string,
    path: string,
    variant: Variant,
    before: string,
  ) => boolean;
}[] = [
  {
    reason:
      "with the switch on, a sub-role address for an operator path in any casing, encoding or transport is refused before the session",
    applies: (mode, path) =>
      mode === "on" && unbounded.isSubRoleContainedOperatorPath(path),
  },
  {
    reason:
      "a write the old gate sent to the session at an operator API address the mutation check does not read is refused before it",
    applies: (_mode, path, variant, before) =>
      variant.method === "POST" &&
      unbounded.isOperatorApiPath(path) &&
      unbounded.previousPostRoute(path) === "outside" &&
      before.startsWith('{"status":200'),
  },
];

const differences = new Set<string>();

async function compare(mode: (typeof MODES)[number], path: string) {
  const answers: string[] = [];

  for (const variant of VARIANTS) {
    session.user = variant.user;

    const before = await answerOf(
      await unbounded.admitOperatorArea(
        requestFor(mode.base, path, variant),
        process.env,
      ),
    );

    const after = await answerOf(
      await bounded.admitOperatorArea(
        requestFor(mode.base, path, variant),
        process.env,
      ),
    );

    const boundedAnswer = await answerOf(
      bounded.refuseEveOffOperations(
        requestFor(mode.base, path, variant),
        process.env,
      ),
    );

    const unboundedAnswer = await answerOf(
      unbounded.refuseEveOffOperations(
        requestFor(mode.base, path, variant),
        process.env,
      ),
    );

    expect(boundedAnswer, `${mode.name} ${variant.name} Eve ${path}`).toBe(
      unboundedAnswer,
    );
    answers.push(before);
    const seen = requestFor(mode.base, path, variant).nextUrl.pathname;

    const reason = INTENDED_DIFFERENCES.find((difference) =>
      difference.applies(mode.name, seen, variant, before),
    )?.reason;

    const label = reason
      ? `${reason} ${path}`
      : `${mode.name} ${variant.name} ${path}`;

    expect(after, label).toBe(reason ? NOT_FOUND : before);

    if (reason && after !== before) {
      differences.add(reason);
    }
  }

  return answers;
}

beforeEach(() => {
  const restorePublicEnv = stubSupabasePublicEnv();

  vi.stubEnv("OPERATIONS_NAMES", OPS);
  vi.stubEnv("FRONT_STAMP_KEY", "0123456789abcdef0123456789abcdef");
  vi.spyOn(console, "error").mockReturnValue(undefined);

  return restorePublicEnv;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("operator path reach", () => {
  it("keeps both API and domains reach when decoding adds a more specific root", () => {
    expect(operatorPathFacts("/api/operator/%64omains")).toEqual({
      area: false,
      api: true,
      domains: true,
      eve: false,
      behindTenant: false,
      behindSubRole: false,
    });
  });

  it.each(["\u2028", "\u2029"])(
    "stops a data page at the Unicode separator %j",
    (separator) => {
      const prefix = "/_next/data/b/api/operator/domains/";
      expect(operatorPathFacts(`${prefix}${separator}.json`)).toEqual({
        area: false,
        api: false,
        domains: false,
        eve: false,
        behindTenant: false,
        behindSubRole: false,
      });
    },
  );
});

describe("AL-2910 lane A2d: the bounded host gate answers as the unbounded gate it replaced", () => {
  it(`classifies ${CLASSIFIED_PATHS} generated paths alike, seed ${SEED}`, () => {
    const generate = pathGenerator(SEED, true);

    const paths = [
      ...NAMED_PATHS,
      ...Array.from({ length: CLASSIFIED_PATHS }, generate),
    ];

    const counts = {
      area: 0,
      api: 0,
      eve: 0,
      domains: 0,
      behindTenant: 0,
      behindSubRole: 0,
    };

    for (const path of paths) {
      const area = unbounded.isOperatorAreaPath(path);
      const api = unbounded.isOperatorApiPath(path);
      const eve = unbounded.isEvePath(path);
      const domains = unbounded.isUnderAny(path, ["/api/operator/domains"]);
      const behindTenant = unbounded.isTenantContainedOperatorPath(path);
      const behindSubRole = unbounded.isSubRoleContainedOperatorPath(path);
      expect(bounded.isOperatorAreaPath(path), `area ${path}`).toBe(area);
      expect(bounded.isOperatorApiPath(path), `api ${path}`).toBe(api);
      expect(bounded.isEvePath(path), `Eve ${path}`).toBe(eve);
      const facts = operatorPathFacts(path);
      expect(
        { area, api, eve, domains, behindTenant, behindSubRole },
        `facts ${path}`,
      ).toEqual({
        area: facts.area,
        api: facts.api,
        eve: facts.eve,
        domains: facts.domains,
        behindTenant: facts.behindTenant,
        behindSubRole: facts.behindSubRole,
      });
      counts.area += Number(area);
      counts.api += Number(api);
      counts.eve += Number(eve);
      counts.domains += Number(domains);
      counts.behindTenant += Number(behindTenant);
      counts.behindSubRole += Number(behindSubRole);
    }

    for (const count of Object.values(counts)) {
      expect(count).toBeGreaterThan(paths.length / 20);
      expect(count).toBeLessThan(paths.length - paths.length / 20);
    }
  });

  it.each(MODES)(
    `answers ${ADMITTED_PATHS} generated requests alike in every request shape, switch $name, seed ${SEED}`,
    async (mode) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
      const generate = pathGenerator(SEED + 1, false);

      const paths = [
        ...NAMED_PATHS,
        ...Array.from({ length: ADMITTED_PATHS }, generate),
      ];

      differences.clear();
      let refused = 0;
      let passed = 0;

      for (const path of paths) {
        const [signedOutRead] = await compare(mode, path);

        if (signedOutRead === "not the gate's") {
          passed += 1;
        } else if (signedOutRead?.startsWith('{"status":404')) {
          refused += 1;
        }
      }

      expect(refused).toBeGreaterThan(paths.length / 10);
      expect(passed).toBeGreaterThan(paths.length / 10);
      expect([...differences].sort()).toEqual(
        INTENDED_DIFFERENCES.flatMap(({ reason }) =>
          mode.name === "on" || !reason.startsWith("with the switch on")
            ? [reason]
            : [],
        ).sort(),
      );
    },
  );
});
