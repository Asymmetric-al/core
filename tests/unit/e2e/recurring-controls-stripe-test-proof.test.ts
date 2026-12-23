import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import packageJson from "../../../package.json" with { type: "json" };
import { createOneSend } from "../../../packages/api/src/donate/recurring-operations/stripe-adapter";
import { createStripeClient } from "../../../packages/api/src/stripe/client";
import { StripeLiveModeRefusedError } from "../../../packages/api/src/stripe/test-mode-key";
import {
  PROOF_CASES,
  PROOF_FLAG,
  chooseProofAccount,
  main,
  passed,
  report,
} from "../../../scripts/e2e/run-recurring-controls-stripe-test-proof.mts";

const TEST_SECRET = ["sk", "test", "proofkey0000000000000000"].join("_");
const LIVE_SECRET = ["sk", "live", "proofkey0000000000000000"].join("_");

const opted = (overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  [PROOF_FLAG]: "1",
  STRIPE_SECRET_KEY: TEST_SECRET,
  ...overrides,
});

const root = () => mkdtempSync(path.join(os.tmpdir(), "al813-proof-"));

const markedAccount = { id: "acct_1Marked", metadata: { core_proof: "A1" } };

function answerTo(
  method: string,
  route: string,
  answers: { accounts?: unknown[]; livemode?: boolean; keepClock?: boolean },
) {
  const known = new Map<string, unknown>([
    [
      "GET /v1/accounts",
      { data: answers.accounts ?? [markedAccount], has_more: false },
    ],
    ["GET /v1/balance", { livemode: answers.livemode ?? false }],
    ["POST /v1/test_helpers/test_clocks", { id: "clock_1" }],
    ["POST /v1/customers", { id: "cus_1" }],
    ["POST /v1/products", { id: "prod_1" }],
    ["POST /v1/products/prod_1", { id: "prod_1" }],
  ]);

  if (!answers.keepClock) {
    known.set("DELETE /v1/test_helpers/test_clocks/clock_1", {
      id: "clock_1",
      deleted: true,
    });
  }

  const body = known.get(`${method} ${route}`);

  return body === undefined
    ? Response.json(
        { error: { message: `no gift was made with ${TEST_SECRET}` } },
        { status: 400 },
      )
    : Response.json(body);
}

function stripeAnswering(answers: Parameters<typeof answerTo>[2]) {
  const writes: string[] = [];

  const transport = async (...[url, init]: Parameters<typeof fetch>) => {
    const request = new Request(url, init);
    const { pathname } = new URL(request.url);

    if (request.method !== "GET") {
      const body = await request.text();
      writes.push(`${request.method} ${pathname} ${body}`.trim());
    }

    return answerTo(request.method, pathname, answers);
  };

  const oneRequest = () =>
    createOneSend(new AbortController().signal, transport);

  const limits = {
    maxNetworkRetries: 0,
    telemetry: false,
    httpClient: {
      getClientName: () => "proof-test",
      makeRequest: (
        ...request: Parameters<ReturnType<typeof oneRequest>["makeRequest"]>
      ) => oneRequest().makeRequest(...request),
    },
  };

  return { stripe: createStripeClient(TEST_SECRET, limits), writes };
}

describe("the monthly gift controls proof runs only when asked, and only in test mode", () => {
  it.each([
    ["without its flag", opted({ [PROOF_FLAG]: undefined }), PROOF_FLAG],
    ["without a key", opted({ STRIPE_SECRET_KEY: undefined }), "missing"],
    [
      "with a key of another kind",
      opted({ STRIPE_SECRET_KEY: "whatever" }),
      "sk_test_",
    ],
  ])("refuses %s, before it makes a client", async (_name, env, words) => {
    const createStripe = vi.fn(() => stripeAnswering({}).stripe);
    await expect(main(env, root(), { createStripe })).rejects.toThrow(words);
    expect(createStripe).not.toHaveBeenCalled();
  });

  it("refuses a live key, before it makes a client", async () => {
    const createStripe = vi.fn(() => stripeAnswering({}).stripe);
    await expect(
      main(opted({ STRIPE_SECRET_KEY: LIVE_SECRET }), root(), { createStripe }),
    ).rejects.toBeInstanceOf(StripeLiveModeRefusedError);
    expect(createStripe).not.toHaveBeenCalled();
  });

  it("refuses an account that answers in live mode, and writes nothing to it", async () => {
    const { stripe, writes } = stripeAnswering({ livemode: true });
    await expect(
      main(opted(), root(), { createStripe: () => stripe }),
    ).rejects.toBeInstanceOf(StripeLiveModeRefusedError);
    expect(writes).toEqual([]);
  });

  it("writes only to a connected account made for proofs", async () => {
    expect(
      chooseProofAccount([
        { id: "acct_1Other", metadata: {} },
        markedAccount,
        { id: "acct_1Later", metadata: { team: "x" } },
      ]),
    ).toBe("acct_1Marked");

    const { stripe, writes } = stripeAnswering({
      accounts: [{ id: "acct_1Other", metadata: {} }],
    });

    await expect(
      main(opted(), root(), { createStripe: () => stripe }),
    ).rejects.toThrow(/core_proof/);
    expect(writes).toEqual([]);
  });
});

describe("the proof leaves nothing behind and keeps the key out of its words", () => {
  it("deletes every clock and archives every product when a case fails, and says it failed", async () => {
    const { stripe, writes } = stripeAnswering({});
    const dir = root();
    const printed: string[] = [];

    const code = await main(opted(), dir, {
      createStripe: () => stripe,
      print: (text) => {
        printed.push(text);
      },
    });

    const count = (what: string) =>
      writes.filter((entry) => entry.startsWith(what)).length;

    expect(code).toBe(1);
    expect(PROOF_CASES).toHaveLength(4);
    expect(count("POST /v1/test_helpers/test_clocks")).toBe(PROOF_CASES.length);
    expect(count("DELETE /v1/test_helpers/test_clocks/clock_1")).toBe(
      PROOF_CASES.length,
    );
    expect(count("POST /v1/products name=")).toBe(PROOF_CASES.length);
    expect(count("POST /v1/products/prod_1 active=false")).toBe(
      PROOF_CASES.length,
    );
    expect(printed.join("\n")).toContain("no gift was made with [redacted]");
    const logs = path.join(dir, ".e2e-logs", "recurring-controls-stripe-test");
    const [stamp] = readdirSync(logs);
    expect(stamp).toMatch(/^\d{8}T\d{6}Z$/);
    expect(
      readFileSync(path.join(logs, String(stamp), "summary.txt"), "utf-8"),
    ).not.toContain(TEST_SECRET);
  });

  it("fails when a clock could not be deleted", async () => {
    const { stripe } = stripeAnswering({ keepClock: true });
    const printed: string[] = [];
    await main(opted(), root(), {
      createStripe: () => stripe,
      print: (text) => {
        printed.push(text);
      },
    });
    expect(printed.join("\n")).toContain("clock_1");
    expect(printed.join("\n")).toContain("was not cleaned up");
  });

  it("passes only when every case has results and every result held", () => {
    const held = { fact: "a", held: true, seen: "x" };
    const good = { name: "one", checks: [held], notes: [] };
    expect(passed([good])).toBe(true);
    expect(passed([])).toBe(false);
    expect(passed([good, { name: "two", checks: [], notes: [] }])).toBe(false);
    expect(passed([good, { ...good, error: "stopped" }])).toBe(false);
    const wrong = { ...good, checks: [held, { ...held, held: false }] };
    expect(passed([wrong])).toBe(false);
    expect(report([wrong])).toContain("NOT OK: a (x)");
  });
});

describe("the proof is excluded from CI and from every suite", () => {
  it("is started only by its package script", () => {
    expect(
      Object.entries(packageJson.scripts).filter(([, command]) =>
        command.includes("recurring-controls-stripe-test"),
      ),
    ).toEqual([
      [
        "proof:recurring-controls:stripe-test",
        "bun scripts/e2e/run-recurring-controls-stripe-test-proof.mts",
      ],
    ]);
    expect(
      existsSync("scripts/e2e/run-recurring-controls-stripe-test-proof.mts"),
    ).toBe(true);
  });

  it("is named by no workflow", () => {
    for (const file of readdirSync(".github/workflows")) {
      const text = readFileSync(path.join(".github/workflows", file), "utf-8");
      expect(text, file).not.toMatch(
        /recurring-controls:stripe-test|recurring-controls-stripe-test-proof|RECURRING_CONTROLS_STRIPE_TEST_PROOF/,
      );
    }
  });
});
