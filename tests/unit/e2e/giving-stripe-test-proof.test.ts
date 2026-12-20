import { allowUnitLoopback } from "../../setup/unit-network.mjs";
import { ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import packageJson from "../../../package.json" with { type: "json" };
import { isText } from "../../../packages/auth/guards";
import { StripeLiveModeRefusedError } from "../../../packages/api/src/stripe/test-mode-key";
import * as journeys from "../../e2e/helpers/guest-giving";
import {
  ACCOUNT_VARIABLES,
  GUEST_GIVING_PORTS,
  PROOF_FLAG,
  LEVEL_2_CASES,
  TURNSTILE_TEST_KEYS,
  caseResults,
  cliAccount,
  compareReadbacks,
  createEvidenceDir,
  evidencePath,
  main,
  parseStripeAnswer,
  paymentIntentsSince,
  portAnswering,
  processSweep,
  readProofFile,
  readProofSettings,
  readStack,
  redactEvidence,
  redactor,
  serverEnvironment,
  signingSecret,
  startProof,
  stripeGetter,
  verifyTestAccounts,
  waitForQuietOrFail,
} from "../../../scripts/e2e/run-giving-stripe-test-proof.mts";
import type {
  CliRun,
  DbReadbackRow,
  IntentReadback,
  ProofDeps,
} from "../../../scripts/e2e/run-giving-stripe-test-proof.mts";

const TEST_SECRET = ["sk", "test", "proofkey0000000000000000"].join("_");
const LIVE_SECRET = ["sk", "live", "proofkey0000000000000000"].join("_");
const TEST_PUBLISHABLE = ["pk", "test", "proofkey00000000000000"].join("_");
const LIVE_PUBLISHABLE = ["pk", "live", "proofkey00000000000000"].join("_");
const RUN_SIGNING = ["whsec", "runsecret123"].join("_");
const OTHER_SIGNING = ["whsec", "another456"].join("_");
const CLIENT_SECRET = ["pi_3Abc", "secret", "Def456"].join("_");

const opted = (overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  [PROOF_FLAG]: "1",
  STRIPE_SECRET_KEY: TEST_SECRET,
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: TEST_PUBLISHABLE,
  [ACCOUNT_VARIABLES.A1]: "acct_1ProofA1",
  [ACCOUNT_VARIABLES.A2]: "acct_1ProofA2",
  [ACCOUNT_VARIABLES.B1]: "acct_1ProofB1",
  ...overrides,
});

const answer = (body: unknown) =>
  Response.json(body, {
    status: 200,
    headers: { "content-type": "application/json" },
  });

describe("the Level 2 runner runs only when asked, and only in test mode", () => {
  it("refuses to start without its opt-in flag, before any call", async () => {
    const fetch = vi.fn();
    await expect(
      main([], opted({ [PROOF_FLAG]: undefined }), { fetch }),
    ).rejects.toThrow(new RegExp(PROOF_FLAG));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a live secret key before any HTTP call", async () => {
    const fetch = vi.fn();
    await expect(
      main([], opted({ STRIPE_SECRET_KEY: LIVE_SECRET }), { fetch }),
    ).rejects.toBeInstanceOf(StripeLiveModeRefusedError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refuses a live publishable key before any HTTP call", async () => {
    const fetch = vi.fn();
    await expect(
      main(
        [],
        opted({ NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: LIVE_PUBLISHABLE }),
        { fetch },
      ),
    ).rejects.toBeInstanceOf(StripeLiveModeRefusedError);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("names each of the three TEST accounts it needs, and refuses one that is not an account ID", () => {
    expect(ACCOUNT_VARIABLES).toEqual({
      A1: "GIVING_PROOF_ACCOUNT_A1",
      A2: "GIVING_PROOF_ACCOUNT_A2",
      B1: "GIVING_PROOF_ACCOUNT_B1",
    });
    expect(readProofSettings(opted()).accounts).toEqual({
      A1: "acct_1ProofA1",
      A2: "acct_1ProofA2",
      B1: "acct_1ProofB1",
    });
    expect(() =>
      readProofSettings(opted({ [ACCOUNT_VARIABLES.A2]: undefined })),
    ).toThrow(/GIVING_PROOF_ACCOUNT_A2/);
    expect(() =>
      readProofSettings(opted({ [ACCOUNT_VARIABLES.B1]: "cus_123" })),
    ).toThrow(/GIVING_PROOF_ACCOUNT_B1/);
  });

  it("checks livemode is false on every account and refuses a live one", async () => {
    const fetch = vi.fn<ProofDeps["fetch"]>(async (url) =>
      answer({
        id: url.split("/").pop(),
        livemode: url.endsWith("acct_1ProofB1"),
      }),
    );

    const get = stripeGetter(fetch, TEST_SECRET);
    await expect(
      verifyTestAccounts(get, readProofSettings(opted()).accounts),
    ).rejects.toThrow(/B1 .*livemode/);
    const first = fetch.mock.calls[0];
    assert.isDefined(first);
    const [url, init] = first;
    expect(url).toBe("https://api.stripe.com/v2/core/accounts/acct_1ProofA1");
    expect(new Headers(init.headers).get("authorization")).toBe(
      `Bearer ${TEST_SECRET}`,
    );
  });

  it("reads back the payment intents of an account since the run began, on that account, and refuses a live one", async () => {
    const fetch = vi.fn<ProofDeps["fetch"]>(async () =>
      answer({
        data: [
          {
            id: "pi_1",
            livemode: false,
            payment_method_types: ["card"],
            client_secret: ["pi_1", "secret", "abc"].join("_"),
          },
        ],
        has_more: false,
      }),
    );

    const read = await paymentIntentsSince(
      stripeGetter(fetch, TEST_SECRET),
      "acct_1ProofA1",
      1_800_000_000,
    );

    expect(read).toEqual([
      { id: "pi_1", livemode: false, payment_method_types: ["card"] },
    ]);
    const first = fetch.mock.calls[0];
    assert.isDefined(first);
    const [url, init] = first;
    expect(url).toBe(
      "https://api.stripe.com/v1/payment_intents?created%5Bgte%5D=1800000000&limit=100",
    );
    expect(new Headers(init.headers).get("stripe-account")).toBe(
      "acct_1ProofA1",
    );
    fetch.mockImplementationOnce(async () =>
      answer({ data: [{ id: "pi_2", livemode: true }] }),
    );
    await expect(
      paymentIntentsSince(stripeGetter(fetch, TEST_SECRET), "acct_1ProofA1", 0),
    ).rejects.toThrow(/livemode/);
  });
});

describe("the runner keeps every secret out of what it writes", () => {
  it("redacts the run's keys, any Stripe key, signing secret or client secret, and the Turnstile secret", () => {
    const redact = redactor([TEST_SECRET, RUN_SIGNING]);

    const line = [
      TEST_SECRET,
      ["rk", "test", "other0000"].join("_"),
      RUN_SIGNING,
      OTHER_SIGNING,
      CLIENT_SECRET,
      TURNSTILE_TEST_KEYS.secret,
      "acct_1ProofA1",
    ].join(" ");

    const out = redact(line);
    expect(out).not.toContain(TEST_SECRET);
    expect(out).not.toMatch(/(?:sk|rk)_test_[A-Za-z0-9]/);
    expect(out).not.toMatch(/whsec_[A-Za-z0-9]/);
    expect(out).not.toMatch(/_secret_[A-Za-z0-9]/);
    expect(out).not.toContain(TURNSTILE_TEST_KEYS.secret);
    expect(out).toContain("acct_1ProofA1");
  });

  it("writes its evidence under .e2e-logs/giving-stripe-test/<time>/", () => {
    expect(evidencePath("/repo", new Date("2026-11-28T05:06:07.890Z"))).toBe(
      path.join("/repo", ".e2e-logs", "giving-stripe-test", "20261128T050607Z"),
    );
  });

  it("opens giving on its servers with Turnstile's always-pass test keys and the run's test keys", () => {
    const settings = readProofSettings(opted());
    const env = serverEnvironment(settings, RUN_SIGNING, {});
    expect(env).toMatchObject({
      GUEST_GIVING_ENABLED: "true",
      TURNSTILE_SECRET_KEY: TURNSTILE_TEST_KEYS.secret,
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: TURNSTILE_TEST_KEYS.site,
      STRIPE_SECRET_KEY: TEST_SECRET,
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: TEST_PUBLISHABLE,
      STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET: RUN_SIGNING,
    });
    expect(env.CORE_SERVE_UNDER_PATHS).toBeUndefined();
    expect(TURNSTILE_TEST_KEYS).toEqual({
      site: "1x00000000000000000000AA",
      secret: "1x0000000000000000000000000000000AA",
    });
  });
});

describe("the runner and the journeys agree", () => {
  it("on the servers' ports and on Turnstile's test keys", () => {
    expect(GUEST_GIVING_PORTS).toEqual(journeys.GUEST_GIVING_PORTS);
    expect(TURNSTILE_TEST_KEYS).toEqual(journeys.TURNSTILE_TEST_KEYS);
  });
});

describe("the Level 2 proof is excluded from CI and from every suite", () => {
  it("is started only by its package script", () => {
    const { scripts } = packageJson;

    expect(
      Object.entries(scripts).filter(([, command]) =>
        command.includes("giving-stripe-test"),
      ),
    ).toEqual([
      [
        "proof:giving:stripe-test",
        "node scripts/e2e/run-giving-stripe-test-proof.mts",
      ],
    ]);
  });

  it("is named by no workflow", () => {
    for (const file of readdirSync(".github/workflows")) {
      const text = readFileSync(path.join(".github/workflows", file), "utf-8");
      expect(text, file).not.toMatch(
        /proof:giving:stripe-test|run-giving-stripe-test-proof|GIVING_STRIPE_TEST_PROOF/,
      );
    }
  });

  it("runs its browser cases only when the opt-in flag is set", () => {
    const spec = readFileSync("tests/e2e/guest-giving.spec.ts", "utf-8");
    const level2 = spec.slice(spec.indexOf('test.describe("Level 2'));
    expect(level2).toContain(
      'test.skip(process.env.GIVING_STRIPE_TEST_PROOF !== "1"',
    );
    expect(level2).toContain("@level2");
  });
});

function fakeChild() {
  const child = Object.assign(new ChildProcess(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn<ChildProcess["kill"]>(),
  });

  child.kill.mockImplementation((signal = "SIGTERM") => {
    queueMicrotask(() => {
      child.stdout.end();
      child.stderr.end();
      child.emit("exit", null, signal);
      child.emit("close", null, signal);
    });

    return true;
  });

  return child;
}

const CASES = [
  "C01 a guest gives on a website-only name and on the home @level2",
  "C05 a designation of the second entity pays on that entity's account @level2",
  "C07 a designation of another organization is refused before any payment @level2",
  "C17 two tabs with one gift make one payment @level2",
  "C24 a declined card keeps the payment open, and a good card on the same payment in the same tab is received with no second request @level2",
  "C24 a card that asks for a check is received once the check passes, and the run records whether the check left the page @level2",
  "C30 a signed-in gift on Core's donor name is received @level2",
  "C31 a typed amount is the amount charged, and a reload after success shows the same thank-you @level2",
];

type ResultStatus =
  | "passed"
  | "failed"
  | "skipped"
  | "timedOut"
  | "interrupted";

function report(
  results: Record<string, ResultStatus[]> = {},
  extra: { title: string; statuses: ResultStatus[] }[] = [],
) {
  const specs = [
    ...CASES.map((title) => ({
      title,
      statuses: results[title.slice(0, 3)] ?? ["passed"],
    })),
    ...extra,
  ].flatMap((spec) =>
    spec.statuses.length === 0
      ? []
      : [
          {
            title: spec.title,
            tests: [
              {
                results: spec.statuses.map((status, retry) => ({
                  status,
                  retry,
                  errors: [
                    {
                      message: `opened /checkout?payment_intent_client_secret=${CLIENT_SECRET}`,
                    },
                  ],
                })),
              },
            ],
          },
        ],
  );

  return {
    suites: [
      {
        title: "guest-giving.spec.ts",
        specs: [],
        suites: [{ title: "Level 2", specs, suites: [] }],
      },
    ],
  };
}

const TENANTS = {
  A: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  B: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
};

const DONATION = "11111111-1111-4111-8111-111111111111";
const PI = "pi_3Proof0001";

const paidRow = (over: Partial<DbReadbackRow> = {}) => ({
  donation_id: DONATION,
  tenant_id: TENANTS.A,
  status: "completed",
  amount: 1100,
  currency: "usd",
  provider_account_ref: "acct_1ProofA1",
  livemode: false,
  stripe_payment_intent_id: PI,
  paid_on: "acct_1ProofA1",
  ...over,
});

const dbReadback = <Row>(rows: Row[]) => ({ tenants: TENANTS, rows });

const succeeded = (over: Partial<IntentReadback> = {}) => ({
  id: PI,
  livemode: false,
  payment_method_types: ["card"],
  status: "succeeded",
  amount: 1100,
  currency: "usd",
  metadata: { asym_intake: DONATION, asym_operation: "op-1" },
  ...over,
});

const ACCOUNTS = {
  A1: "acct_1ProofA1",
  A2: "acct_1ProofA2",
  B1: "acct_1ProofB1",
};

type ListenerPlan = "ready" | "dead" | "enoent" | "silent";

type ProofPlan = "pass" | "hang";

class ProofChildren {
  declare listener?: ReturnType<typeof fakeChild>;
  declare proof?: ReturnType<typeof fakeChild>;
}

const manifestSchema = z.looseObject({
  failure: z.string().nullish(),
  cases: z
    .array(
      z.looseObject({
        case: z.string(),
        results: z.array(z.string()),
        passed: z.boolean(),
      }),
    )
    .optional(),
  teardown: z
    .looseObject({
      portsAnswering: z.array(z.number()),
      processesAlive: z.array(z.number()),
    })
    .optional(),
});

function harness(
  listenerPlan: ListenerPlan,
  proofPlan: ProofPlan,
  readback: {
    db?: unknown;
    intents?: Record<string, unknown[]>;
    report?: unknown;
  } = {},
) {
  const order: string[] = [];
  const children = new ProofChildren();
  let reportPath: string | undefined;

  const spawnProof = vi.fn<ProofDeps["spawn"]>(
    (
      command: string,
      _args: readonly string[],
      options: { env?: NodeJS.ProcessEnv },
    ) => {
      const child = fakeChild();

      if (command === "stripe") {
        children.listener = child;
        order.push("listener");
        queueMicrotask(() => {
          if (listenerPlan === "ready") {
            order.push("ready");
            child.stderr.write(
              `> Ready! You are using Stripe API Version [2026-01-28]. Your webhook signing secret is ${RUN_SIGNING.slice(0, 9)}`,
            );
            setTimeout(() => {
              child.stderr.write(`${RUN_SIGNING.slice(9)} (^C to quit)\n`);
            }, 2);
          }

          if (listenerPlan === "dead") {
            child.emit("exit", 1, null);
            child.emit("close", 1, null);
          }

          if (listenerPlan === "enoent") {
            child.emit(
              "error",
              Object.assign(new Error("spawn stripe ENOENT"), {
                code: "ENOENT",
              }),
            );
          }
        });

        return child;
      }

      children.proof = child;
      order.push("proof");
      const evidence = options.env?.GIVING_PROOF_EVIDENCE_DIR ?? "";
      reportPath = options.env?.PLAYWRIGHT_JSON_OUTPUT_NAME;

      if (proofPlan === "pass") {
        setTimeout(() => {
          if (readback.db !== undefined) {
            writeFileSync(
              path.join(evidence, "db-readback.json"),
              JSON.stringify(readback.db),
            );
          }

          if (reportPath) {
            writeFileSync(
              reportPath,
              JSON.stringify(readback.report ?? report()),
            );
          }

          child.stdout.write(
            `payload secret ${String(options.env?.PAYLOAD_SECRET)}\nconfirmed ${CLIENT_SECRET.slice(0, 8)}`,
          );
          setTimeout(() => {
            child.stdout.write(`${CLIENT_SECRET.slice(8)} again\n`);
            setTimeout(() => {
              child.stdout.end();
              child.stderr.end();
              child.emit("close", 0, null);
            }, 5);
          }, 2);
        }, 5);
      }

      return child;
    },
  );

  const intents = readback.intents ?? {};

  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes("/v2/core/accounts/")) {
      return answer({ livemode: false });
    }

    if (url.endsWith("/v1/account")) {
      return answer({ id: "acct_1Platform" });
    }

    const account = new Headers(init.headers).get("stripe-account") ?? "";

    return answer({ data: intents[account] ?? [], has_more: false });
  });

  let interrupt: (signal: NodeJS.Signals) => void = () => undefined;
  let received: NodeJS.Signals | null = null;

  const signalled = new Promise<NodeJS.Signals>((resolve) => {
    interrupt = (signal) => {
      received = signal;
      resolve(signal);
    };
  });

  const requireDisposable = vi.fn<ProofDeps["requireDisposable"]>();

  const sweep = {
    track: vi.fn(),
    stopAll: vi.fn(async (): Promise<number[]> => []),
  };

  const evidenceRoot = mkdtempSync(path.join(os.tmpdir(), "giving-proof-"));

  const deps = {
    fetch,
    spawn: spawnProof,
    readStack: () => ({
      apiUrl: "http://127.0.0.1:1",
      anonKey: "anon",
      serviceKey: "service",
      secretKey: "secret",
      dbUrl: "postgresql://postgres:postgres@127.0.0.1:1/postgres",
    }),
    signingSecret: () => RUN_SIGNING,
    requireDisposable,
    portAnswering: async () => false,
    waitForQuiet: async () => undefined,
    interrupts: () => ({
      signal: () => received,
      wait: () => signalled,
      release: () => undefined,
    }),
    sweep: () => sweep,
    cliAccount: () => "acct_1Platform",
    accountRetryMs: 5,
    readyTimeoutMs: 2000,
    stopDeadlineMs: 50,
    evidenceRoot,
  } satisfies Partial<ProofDeps>;

  const runDir = () => {
    const base = path.join(evidenceRoot, ".e2e-logs", "giving-stripe-test");

    const entry1 = readdirSync(base)[0];
    assert.isDefined(entry1);

    return path.join(base, entry1);
  };

  const manifest = () =>
    manifestSchema.parse(
      JSON.parse(readFileSync(path.join(runDir(), "manifest.json"), "utf-8")),
    );

  return {
    deps,
    spawn: spawnProof,
    fetch,
    order,
    children,
    interrupt,
    requireDisposable,
    sweep,
    get raw() {
      return { json: reportPath };
    },
    runDir,
    manifest,
  };
}

const green = () =>
  harness("ready", "pass", {
    db: dbReadback([paidRow()]),
    intents: { acct_1ProofA1: [succeeded()] },
  });

function evidenceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? evidenceFiles(path.join(dir, entry.name))
      : [path.join(dir, entry.name)],
  );
}

describe("AL-2681 L2: the Level 2 proof drives no server it did not build", () => {
  it("a port that already answers stops the run with a sentence naming it, before any Stripe call or child", async () => {
    const h = harness("ready", "pass");
    await expect(
      main([], opted(), {
        ...h.deps,
        portAnswering: async (port) => port === GUEST_GIVING_PORTS.admin,
      }),
    ).rejects.toThrow(
      new RegExp(`port ${GUEST_GIVING_PORTS.admin} already answers`),
    );
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it("finds a port that answers on this machine, and none once it is closed", async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();

    if (address === null || isText(address)) {
      throw new TypeError("Expected a listening TCP address");
    }

    const { port } = address;
    allowUnitLoopback(`http://127.0.0.1:${port}`);
    await expect(portAnswering(port, ["127.0.0.1"])).resolves.toBe(true);
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    await expect(portAnswering(port, ["127.0.0.1"])).resolves.toBe(false);
  });

  it("at Level 2 both servers are built and started by the run and never reused, even when reuse is asked for", async () => {
    vi.resetModules();
    vi.stubEnv("GIVING_STRIPE_TEST_PROOF", "1");
    vi.stubEnv("PLAYWRIGHT_REUSE_EXISTING_SERVER", "1");
    vi.stubEnv("CI", "");
    vi.stubEnv("PAYLOAD_SECRET", "secret-from-the-runner");

    try {
      const config = (await import("../../../playwright.guest-giving.config"))
        .default;

      const servers = config.webServer;

      if (!Array.isArray(servers)) {
        throw new TypeError("Expected an array of proof servers");
      }

      expect(servers).toHaveLength(2);
      expect(servers.map((server) => server.command)).toEqual([
        expect.stringMatching(
          /^bun run --cwd apps\/donor build && bun run --cwd apps\/donor start -- /,
        ),
        expect.stringMatching(
          /^bun run --cwd apps\/admin build && bun run --cwd apps\/admin start -- /,
        ),
      ]);
      expect(servers.map((server) => server.reuseExistingServer)).toEqual([
        false,
        false,
      ]);
      expect(servers[1]?.env?.PAYLOAD_SECRET).toBe("secret-from-the-runner");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe("AL-2681 L3: the event listener is ready before the browser starts, and a dead listener fails the run", () => {
  it("waits for the listener's ready line before it starts the browser", async () => {
    const h = green();
    await expect(main([], opted(), h.deps)).resolves.toBe(0);
    expect(h.order).toEqual(["listener", "ready", "proof"]);
  });

  it("a listener that cannot start fails the run, starts no browser and still writes the evidence", async () => {
    const h = harness("enoent", "pass");
    await expect(main([], opted(), h.deps)).rejects.toThrow(
      /Stripe CLI listener could not start/,
    );
    expect(h.order).toEqual(["listener"]);
    expect(h.manifest().failure).toMatch(/could not start/);
  });

  it("a listener that exits before its ready line fails the run and starts no browser", async () => {
    const h = harness("dead", "pass");
    await expect(main([], opted(), h.deps)).rejects.toThrow(
      /stopped before it was ready/,
    );
    expect(h.order).toEqual(["listener"]);
    expect(existsSync(path.join(h.runDir(), "stripe-listen.log"))).toBe(true);
  });

  it("a listener that prints no ready line in time fails the run and starts no browser", async () => {
    const h = harness("silent", "pass");
    await expect(
      main([], opted(), { ...h.deps, readyTimeoutMs: 20 }),
    ).rejects.toThrow(/no ready line/);
    expect(h.order).toEqual(["listener"]);
    expect(h.children.listener?.kill).toHaveBeenCalledWith("SIGTERM");
  });

  it("a listener that stops during the run stops the browser and fails the run", async () => {
    const h = harness("ready", "hang");
    const run = main([], opted(), h.deps);
    await vi.waitFor(() => expect(h.order).toContain("proof"));
    assert.isDefined(h.children.listener);
    h.children.listener.emit("exit", 1, null);
    await expect(run).rejects.toThrow(/listener stopped during the run/);
    expect(h.children.proof?.kill).toHaveBeenCalledWith("SIGINT");
  });

  it("a SIGTERM during the run stops the browser and the listener and still writes the evidence", async () => {
    const h = harness("ready", "hang");
    const run = main([], opted(), h.deps);
    await vi.waitFor(() => expect(h.order).toContain("proof"));
    h.interrupt("SIGTERM");
    await expect(run).resolves.toBe(130);
    expect(h.children.proof?.kill).toHaveBeenCalledWith("SIGINT");
    expect(h.children.listener?.kill).toHaveBeenCalledWith("SIGTERM");

    for (const file of [
      "manifest.json",
      "stripe-listen.log",
      "playwright.log",
    ]) {
      expect(existsSync(path.join(h.runDir(), file)), file).toBe(true);
    }
  });
});

describe("AL-2681 L3 and M5: a green proof means Core recorded every payment, on its account, for Stripe's amount", () => {
  it("a run whose every paid gift Core recorded as paid, by its PaymentIntent on its account, passes", () => {
    expect(
      compareReadbacks(
        dbReadback([paidRow()]),
        { A1: [succeeded()], A2: [], B1: [] },
        ACCOUNTS,
      ),
    ).toEqual([]);
  });

  it("a payment that succeeded on Stripe and that Core did not record fails the proof", () => {
    expect(
      compareReadbacks(
        dbReadback([paidRow({ status: "pending", paid_on: null })]),
        { A1: [succeeded()], A2: [], B1: [] },
        ACCOUNTS,
      ),
    ).toEqual([
      expect.stringMatching(/pi_3Proof0001 succeeded on acct_1ProofA1/),
      expect.stringMatching(/recorded no gift as paid/),
    ]);
  });

  it("a gift recorded on another account than the one its payment succeeded on fails the proof", () => {
    const problems = compareReadbacks(
      dbReadback([
        paidRow({
          provider_account_ref: "acct_1ProofA2",
          paid_on: "acct_1ProofA2",
        }),
      ]),
      { A1: [succeeded()], A2: [], B1: [] },
      ACCOUNTS,
    );

    expect(problems.join("\n")).toMatch(/not show succeeded on that account/);
  });

  it("a gift completed without its success observed fails the proof, and so does a missing database readback", () => {
    expect(
      compareReadbacks(
        dbReadback([paidRow({ paid_on: null })]),
        { A1: [succeeded()], A2: [], B1: [] },
        ACCOUNTS,
      ).join("\n"),
    ).toMatch(/its success observed on no account/);
    expect(
      compareReadbacks(null, { A1: [], A2: [], B1: [] }, ACCOUNTS),
    ).toEqual([expect.stringMatching(/db-readback\.json is missing/)]);
  });

  it("M5: a gift whose amount or currency is not Stripe's fails the proof", () => {
    expect(
      compareReadbacks(
        dbReadback([paidRow({ amount: 1000 })]),
        { A1: [succeeded()], A2: [], B1: [] },
        ACCOUNTS,
      ).join("\n"),
    ).toMatch(/recorded for 1000 usd, and Stripe charged 1100 usd/);
    expect(
      compareReadbacks(
        dbReadback([paidRow()]),
        { A1: [succeeded({ currency: "cad" })], A2: [], B1: [] },
        ACCOUNTS,
      ).join("\n"),
    ).toMatch(/recorded for 1100 usd, and Stripe charged 1100 cad/);
  });

  it("M5: a gift recorded in another organization than the one that owns its account fails the proof", () => {
    expect(
      compareReadbacks(
        dbReadback([paidRow({ tenant_id: TENANTS.B })]),
        { A1: [succeeded()], A2: [], B1: [] },
        ACCOUNTS,
      ).join("\n"),
    ).toMatch(
      /recorded in another organization than the one that owns acct_1ProofA1/,
    );
  });

  it("M5: any PaymentIntent on B1 since the run began fails the proof", () => {
    expect(
      compareReadbacks(
        dbReadback([paidRow()]),
        {
          A1: [succeeded()],
          A2: [],
          B1: [succeeded({ id: "pi_3OnB1", metadata: {} })],
        },
        ACCOUNTS,
      ).join("\n"),
    ).toMatch(
      /B1 \(acct_1ProofB1\) has 1 PaymentIntent created since the run began/,
    );
  });

  it("a green browser run whose payment Core did not record ends in failure, with the comparison written", async () => {
    const h = harness("ready", "pass", {
      db: dbReadback([paidRow({ status: "pending", paid_on: null })]),
      intents: { acct_1ProofA1: [succeeded()] },
    });

    await expect(main([], opted(), h.deps)).resolves.toBe(1);

    const comparison = z
      .looseObject({ problems: z.array(z.string()) })
      .parse(
        JSON.parse(
          readFileSync(
            path.join(h.runDir(), "readback-comparison.json"),
            "utf-8",
          ),
        ),
      );

    expect(comparison.problems.join("\n")).toMatch(
      /succeeded on acct_1ProofA1/,
    );
  });
});

describe("AL-2681 M2: a green proof says which cases ran", () => {
  it("the runner's eight cases are the spec's eight Level 2 cases, each named by one prefix", () => {
    const spec = readFileSync("tests/e2e/guest-giving.spec.ts", "utf-8");

    const titles = [...spec.matchAll(/test\(\s*"(C\d\d [^"]*@level2)"/g)].map(
      ([, title]) => {
        assert.isDefined(title);

        return title;
      },
    );

    expect(titles).toHaveLength(8);
    expect(LEVEL_2_CASES).toHaveLength(8);

    const named = titles.map((title) => {
      const prefixes = LEVEL_2_CASES.filter(
        (name) => title === name || title.startsWith(`${name} `),
      );

      expect(prefixes, title).toHaveLength(1);

      const [prefix] = prefixes;
      assert.isDefined(prefix);

      return prefix;
    });

    expect([...named].sort()).toEqual([...LEVEL_2_CASES].sort());
  });

  it("refuses any argument, before any call: no argument can select, skip or repeat a case", async () => {
    for (const argv of [
      ["--grep-invert", "C24"],
      ["-g", "C05"],
      ["--last-failed"],
      ["--shard", "1/2"],
      ["--retries", "1"],
    ]) {
      const h = green();
      await expect(main(argv, opted(), h.deps)).rejects.toThrow(
        /takes no arguments/,
      );
      expect(h.fetch).not.toHaveBeenCalled();
      expect(h.spawn).not.toHaveBeenCalled();
    }
  });

  it("a run in which a case did not run fails, and the manifest names each case with its result", async () => {
    const h = harness("ready", "pass", {
      db: dbReadback([paidRow()]),
      intents: { acct_1ProofA1: [succeeded()] },
      report: report({ C31: [] }),
    });

    await expect(main([], opted(), h.deps)).resolves.toBe(1);
    const cases = h.manifest().cases ?? [];
    expect(cases.map((entry) => entry.case)).toEqual([...LEVEL_2_CASES]);
    expect(cases.find((entry) => entry.case === "C31")).toMatchObject({
      results: [],
      passed: false,
    });
    expect(h.manifest().failure).toMatch(/C31 did not run/);
  });

  it("a case that ran twice or did not pass fails the run", () => {
    expect(caseResults(report()).problems).toEqual([]);
    expect(caseResults(report({ C05: ["failed", "passed"] })).problems).toEqual(
      [expect.stringMatching(/C05 ran 2 times/)],
    );
    expect(caseResults(report({ C07: ["skipped"] })).problems).toEqual([
      expect.stringMatching(/C07 .*skipped/),
    ]);
    expect(
      caseResults(
        report({}, [
          { title: "C99 another case @level2", statuses: ["passed"] },
        ]),
      ).problems,
    ).toEqual([
      expect.stringMatching(/C99 another case @level2.*not one of the eight/),
    ]);
    expect(caseResults(null).problems).toEqual([
      expect.stringMatching(/Playwright's report is missing/),
    ]);
  });
});

describe("AL-2681 M3: nothing in the evidence folder is unredacted, and git ignores the folder", () => {
  it("every file the run leaves passed the one redactor on whole lines: Playwright's report and secrets split across chunks included", async () => {
    const h = green();
    await expect(main([], opted(), h.deps)).resolves.toBe(0);
    const files = evidenceFiles(h.runDir());
    expect(files.map((file) => path.basename(file)).sort()).toEqual(
      expect.arrayContaining([
        "playwright.json",
        "playwright.log",
        "stripe-listen.log",
        "manifest.json",
      ]),
    );

    for (const file of files) {
      const text = readFileSync(file, "utf-8");
      expect(text, file).not.toMatch(/_secret_[A-Za-z0-9]/);
      expect(text, file).not.toContain(RUN_SIGNING.slice(9));
      expect(text, file).not.toContain(CLIENT_SECRET.slice(8));
      expect(text, file).not.toContain(TEST_SECRET);
    }

    expect(
      readFileSync(path.join(h.runDir(), "stripe-listen.log"), "utf-8"),
    ).toContain("signing secret is [redacted] (^C to quit)");
    expect(h.raw.json && existsSync(h.raw.json)).toBe(false);
  });

  it("the root .gitignore ignores the evidence folder", () => {
    const ignored = spawnSync("git", [
      "check-ignore",
      "-q",
      ".e2e-logs/giving-stripe-test/x/manifest.json",
    ]);

    expect(ignored.status).toBe(0);
  });
});

describe("AL-2681 M4: a stopped run leaves nothing behind", () => {
  it("after a passing run the runner stops what the run started, confirms the ports are free, and records it", async () => {
    const h = green();
    await expect(main([], opted(), h.deps)).resolves.toBe(0);
    expect(h.sweep.stopAll).toHaveBeenCalledWith();
    expect(h.manifest().teardown).toEqual({
      portsAnswering: [],
      processesAlive: [],
    });
  });

  it("a port that still answers after the run fails it, named in the manifest", async () => {
    const h = green();
    let calls = 0;

    const ports = async (port: number) =>
      ++calls > 2 && port === GUEST_GIVING_PORTS.admin;

    await expect(
      main([], opted(), { ...h.deps, portAnswering: ports }),
    ).resolves.toBe(1);
    expect(h.manifest().teardown?.portsAnswering).toEqual([
      GUEST_GIVING_PORTS.admin,
    ]);
    expect(h.manifest().failure).toMatch(
      new RegExp(
        `port ${GUEST_GIVING_PORTS.admin} still answers after the run`,
      ),
    );
  });

  it("after a signal or a lost listener the runner stops the browser and sweeps what the run started", async () => {
    const signalled = harness("ready", "hang");
    const run = main([], opted(), signalled.deps);
    await vi.waitFor(() => expect(signalled.order).toContain("proof"));
    signalled.interrupt("SIGINT");
    await expect(run).resolves.toBe(130);
    expect(signalled.sweep.stopAll).toHaveBeenCalledWith();
    const lost = harness("ready", "hang");
    const lostRun = main([], opted(), lost.deps);
    await vi.waitFor(() => expect(lost.order).toContain("proof"));
    assert.isDefined(lost.children.listener);
    lost.children.listener.emit("exit", 1, null);
    await expect(lostRun).rejects.toThrow(/listener stopped/);
    expect(lost.sweep.stopAll).toHaveBeenCalledWith();
  });

  it.skipIf(process.platform !== "linux")(
    "the process sweep ends every process a run started, its own process groups included",
    async () => {
      const root = spawn("sh", ["-c", "setsid sleep 120 & sleep 120 & wait"], {
        detached: true,
        stdio: "ignore",
      });

      const sweep = processSweep(undefined, 50);
      assert.isDefined(root.pid);
      sweep.track(root.pid);
      await new Promise((resolve) => {
        setTimeout(resolve, 300);
      });
      const alive = await sweep.stopAll(2000);
      expect(alive).toEqual([]);
    },
    20_000,
  );

  it.skipIf(process.platform !== "linux")(
    "a signal to a real Playwright run stops it and its web server: the server's port no longer answers and nothing of the run is alive",
    async () => {
      mkdirSync(".e2e-logs", { recursive: true });

      const dir = mkdtempSync(
        path.join(process.cwd(), ".e2e-logs", "proof-stop-"),
      );

      const free = net.createServer();
      await new Promise<void>((resolve) => {
        free.listen(0, "127.0.0.1", resolve);
      });
      const address = free.address();

      if (address === null || isText(address)) {
        throw new TypeError("Expected a listening TCP address");
      }

      const { port } = address;
      allowUnitLoopback(`http://127.0.0.1:${port}`);
      await new Promise<void>((resolve) => {
        free.close(() => resolve());
      });
      writeFileSync(
        path.join(dir, "stub.mjs"),
        'import http from "node:http";\nhttp.createServer((q, s) => s.end("ok")).listen(Number(process.argv[2]), "127.0.0.1");\n',
      );
      writeFileSync(
        path.join(dir, "hang.spec.mjs"),
        'import { test } from "@playwright/test";\ntest("hangs @level2", async () => { await new Promise(() => {}); });\n',
      );
      writeFileSync(
        path.join(dir, "stop.config.mjs"),
        `export default { testDir: ".", testMatch: ["hang.spec.mjs"], outputDir: "out", timeout: 120000, reporter: [["list"]], webServer: { command: "node stub.mjs ${port}", url: "http://127.0.0.1:${port}/", reuseExistingServer: false, timeout: 60000 } };\n`,
      );
      const log: string[] = [];

      const proof = startProof(
        (command, args, options) => spawn(command, [...args], options),
        { config: path.join(dir, "stop.config.mjs"), grep: "@level2" },
        { ...process.env, CI: "" },
        (text) => text,
        log,
        dir,
        path.join(dir, "raw.json"),
      );

      const sweep = processSweep(undefined, 200);
      assert.isDefined(proof.pid);
      sweep.track(proof.pid);

      try {
        await vi.waitFor(
          async () =>
            await expect(portAnswering(port, ["127.0.0.1"])).resolves.toBe(
              true,
            ),
          { timeout: 60_000, interval: 250 },
        );
        await new Promise((resolve) => {
          setTimeout(resolve, 1500);
        });
        await proof.stop(30_000);
        const alive = await sweep.stopAll(5000);
        expect(alive).toEqual([]);
        await expect(portAnswering(port, ["127.0.0.1"])).resolves.toBe(false);
      } finally {
        await sweep.stopAll(1000);
        rmSync(dir, { recursive: true, force: true });
      }
    },
    120_000,
  );
});

describe("AL-2681 L2: the servers the run builds get what a production build needs", () => {
  it("each run gives its servers a fresh Payload secret, which the admin's production build requires", () => {
    const settings = readProofSettings(opted());
    const first = serverEnvironment(settings, RUN_SIGNING, {});
    const second = serverEnvironment(settings, RUN_SIGNING, {});
    expect(first.PAYLOAD_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(second.PAYLOAD_SECRET).toMatch(/^[0-9a-f]{64}$/);
    expect(second.PAYLOAD_SECRET).not.toBe(first.PAYLOAD_SECRET);
  });

  it("the run's Payload secret is redacted from everything the run writes", async () => {
    const h = green();
    await expect(main([], opted(), h.deps)).resolves.toBe(0);
    const log = readFileSync(path.join(h.runDir(), "playwright.log"), "utf-8");
    expect(log).toContain("payload secret [redacted]");
    expect(log).not.toMatch(/payload secret [0-9a-f]{64}/);
  });
});

describe("AL-2681 L4 and M6: the runner's smaller things", () => {
  it("takes psql from PSQL_BIN when it is set, and psql otherwise", async () => {
    const withBin = green();
    await main([], opted({ PSQL_BIN: "/opt/pg/bin/psql" }), withBin.deps);
    expect(withBin.requireDisposable).toHaveBeenCalledWith(
      expect.objectContaining({ psqlBin: "/opt/pg/bin/psql" }),
    );
    const plain = green();
    await main([], opted(), plain.deps);
    expect(plain.requireDisposable).toHaveBeenCalledWith(
      expect.objectContaining({ psqlBin: "psql" }),
    );
  });

  it("a stack that reports nothing names the variable this runner reads, and its work directory is passed on", () => {
    const run = vi.fn(() => ({ stdout: "" }));
    expect(() =>
      readStack({ GIVING_PROOF_SUPABASE_WORKDIR: "/scratch/stack" }, run),
    ).toThrow(/GIVING_PROOF_SUPABASE_WORKDIR/);
    expect(() => readStack({}, run)).not.toThrow(/N2_ON_SUPABASE_WORKDIR/);
    expect(run).toHaveBeenCalledWith(
      process.execPath,
      expect.arrayContaining(["--workdir", "/scratch/stack"]),
    );
  });

  it("M6: the wait for a quiet machine has a deadline, and its failure names the load", async () => {
    await expect(
      waitForQuietOrFail(
        new Promise(() => {}),
        20,
        10,
        () => 12.5,
        () => true,
      ),
    ).rejects.toThrow(
      /stayed at or above 10 .*12\.50.*GIVING_PROOF_QUIET_WAIT_MINUTES/,
    );
    await expect(
      waitForQuietOrFail(
        new Promise(() => {}),
        20,
        10,
        () => 3,
        () => true,
      ),
    ).resolves.toBeUndefined();
  });

  it("M6: a failure after the evidence directory exists always writes the manifest", async () => {
    const live = green();
    live.fetch.mockImplementation(async () => answer({ livemode: true }));
    await expect(main([], opted(), live.deps)).rejects.toThrow(
      /not a TEST account/,
    );
    expect(live.manifest().failure).toMatch(/not a TEST account/);
    const quiet = green();
    await expect(
      main([], opted(), {
        ...quiet.deps,
        waitForQuiet: async () => {
          throw new Error(
            "the one-minute load stayed at or above 10 for 30 minutes (it is 11.20)",
          );
        },
      }),
    ).rejects.toThrow(/stayed at or above 10/);
    expect(quiet.manifest().failure).toMatch(/it is 11\.20/);
  });

  it("M6: at Level 2 an ambient PAYLOAD_DATABASE_URI that is not the stack's database is refused", async () => {
    const h = green();
    await expect(
      main(
        [],
        opted({
          PAYLOAD_DATABASE_URI: "postgresql://someone@db.example.com/prod",
        }),
        h.deps,
      ),
    ).rejects.toThrow(/PAYLOAD_DATABASE_URI names another database/);
    expect(h.spawn).not.toHaveBeenCalled();
    const same = green();
    await expect(
      main(
        [],
        opted({
          PAYLOAD_DATABASE_URI:
            "postgresql://postgres:postgres@127.0.0.1:1/postgres",
        }),
        same.deps,
      ),
    ).resolves.toBe(0);
  });

  it("M6: a missing Stripe CLI is reported as missing from PATH, not as a login problem", () => {
    const missing = () => ({
      status: null,
      stdout: "",
      error: Object.assign(new Error("spawn stripe ENOENT"), {
        code: "ENOENT",
      }),
    });

    expect(() => signingSecret(TEST_SECRET, missing)).toThrow(/not on PATH/);
    expect(() => signingSecret(TEST_SECRET, missing)).not.toThrow(/login/);
  });

  it("M6: a listener that cannot start because the Stripe CLI is missing says it is not on PATH", async () => {
    const h = harness("enoent", "pass");
    await expect(main([], opted(), h.deps)).rejects.toThrow(/not on PATH/);
  });
});

describe("AL-2681 first real runs N4: the Stripe CLI answers for the key's own account before anything is charged", () => {
  it("a CLI that answers for another account than the key's stops the run, naming both, before any listener or charge", async () => {
    const h = green();
    await expect(
      main([], opted(), { ...h.deps, cliAccount: () => "acct_1Elsewhere" }),
    ).rejects.toThrow(
      /the Stripe CLI on PATH answers for acct_1Elsewhere, not for acct_1Platform/,
    );
    expect(h.spawn).not.toHaveBeenCalled();
    expect(h.manifest().failure).toMatch(/acct_1Elsewhere/);
  });

  it("reads the CLI's account with the key in its environment, never on its command line, and says when the CLI is not on PATH", () => {
    const run = vi.fn<CliRun>(() => ({
      status: 0,
      stdout: JSON.stringify({ id: "acct_1Platform", object: "account" }),
    }));

    expect(cliAccount(TEST_SECRET, run)).toBe("acct_1Platform");
    expect(run).toHaveBeenCalledWith(
      "stripe",
      ["get", "/v1/account"],
      expect.objectContaining({ STRIPE_API_KEY: TEST_SECRET }),
    );
    expect(JSON.stringify(run.mock.calls[0]?.[1])).not.toContain(TEST_SECRET);
    expect(() =>
      cliAccount(TEST_SECRET, () => ({
        status: null,
        stdout: "",
        error: Object.assign(new Error("spawn stripe ENOENT"), {
          code: "ENOENT",
        }),
      })),
    ).toThrow(/not on PATH/);
    expect(() =>
      cliAccount(TEST_SECRET, () => ({ status: 1, stdout: "not json" })),
    ).toThrow(/did not say which account it answers for/);
  });
});

describe("AL-2681 first real runs N5: an account Stripe cannot read yet is waited for, with a deadline that names it", () => {
  const notYet = () =>
    Response.json(
      {
        error: {
          code: "account_not_yet_compatible_with_v2",
          message: "This account is not yet compatible; try again shortly.",
        },
      },
      { status: 400, headers: { "content-type": "application/json" } },
    );

  it("waits while Stripe answers account_not_yet_compatible_with_v2, then goes on", async () => {
    const h = green();
    const usual = h.fetch.getMockImplementation();
    assert.isDefined(usual);

    let refusals = 2;
    h.fetch.mockImplementation(async (url: string, init: RequestInit) =>
      url.includes("/v2/core/accounts/") && refusals-- > 0
        ? notYet()
        : await usual(url, init),
    );
    await expect(
      main([], opted(), { ...h.deps, accountWaitMs: 5000 }),
    ).resolves.toBe(0);
  });

  it("past its deadline the run fails naming the account and Stripe's code", async () => {
    const h = green();
    const usual = h.fetch.getMockImplementation();
    assert.isDefined(usual);
    h.fetch.mockImplementation(async (url: string, init: RequestInit) =>
      url.includes("/v2/core/accounts/") ? notYet() : await usual(url, init),
    );
    await expect(
      main([], opted(), { ...h.deps, accountWaitMs: 30 }),
    ).rejects.toThrow(
      /A1 \(acct_1ProofA1\) cannot yet be read through Stripe's accounts API \(account_not_yet_compatible_with_v2\)/,
    );
    expect(h.spawn).not.toHaveBeenCalled();
  });
});

describe("AL-2681 part C item zero, item 59: the proof's harness", () => {
  const at = new Date("2026-11-30T05:06:07.000Z");

  const scratch = (prefix: string) =>
    mkdtempSync(path.join(os.tmpdir(), `giving-proof-${prefix}-`));

  it("two runs started in the same second write to two folders, and neither writes into a folder that was already there", () => {
    const root = scratch("root");

    try {
      const first = createEvidenceDir(root, at);
      const second = createEvidenceDir(root, at);
      expect(first).toBe(evidencePath(root, at));
      expect(second).not.toBe(first);
      expect(path.dirname(second)).toBe(path.dirname(first));

      for (const dir of [first, second]) {
        expect(existsSync(path.join(dir, "screenshots")), dir).toBe(true);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("the redaction walk redacts what is in the folder and follows no link out of it or back into it", () => {
    const root = scratch("walk");
    const outside = scratch("outside");

    try {
      const dir = createEvidenceDir(root, at);
      writeFileSync(path.join(dir, "log.txt"), `key ${TEST_SECRET}\n`);
      writeFileSync(path.join(outside, "keep.txt"), TEST_SECRET);
      const kind = process.platform === "win32" ? "junction" : "dir";
      symlinkSync(outside, path.join(dir, "out"), kind);
      symlinkSync(dir, path.join(dir, "loop"), kind);
      redactEvidence(dir, redactor([TEST_SECRET]));
      expect(readFileSync(path.join(dir, "log.txt"), "utf-8")).toBe(
        "key [redacted]\n",
      );
      expect(readFileSync(path.join(outside, "keep.txt"), "utf-8")).toBe(
        TEST_SECRET,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("reads every page of an account's payment intents: it follows Stripe's pages until has_more is false", async () => {
    const pages = [
      {
        data: [{ id: "pi_1", livemode: false, payment_method_types: ["card"] }],
        has_more: true,
      },
      {
        data: [{ id: "pi_2", livemode: false, payment_method_types: ["card"] }],
        has_more: false,
      },
    ];

    const fetch = vi.fn<ProofDeps["fetch"]>(async () => answer(pages.shift()));

    const read = await paymentIntentsSince(
      stripeGetter(fetch, TEST_SECRET),
      "acct_1ProofA1",
      1_800_000_000,
    );

    expect(read.map((intent) => intent.id)).toEqual(["pi_1", "pi_2"]);
    const secondCall = fetch.mock.calls[1];
    assert.isDefined(secondCall);
    const [second] = secondCall;
    expect(new URL(second).searchParams.get("starting_after")).toBe("pi_1");
  });

  it("a list that never ends fails the read instead of answering part of it", async () => {
    let n = 0;

    const fetch = vi.fn(async () => {
      n += 1;

      return answer({
        data: [
          { id: `pi_${n}`, livemode: false, payment_method_types: ["card"] },
        ],
        has_more: true,
      });
    });

    await expect(
      paymentIntentsSince(stripeGetter(fetch, TEST_SECRET), "acct_1ProofA1", 0),
    ).rejects.toThrow(/more than/);
  });

  it("a page that says there is more but names no intent fails the read", async () => {
    const fetch = vi.fn(async () => answer({ data: [], has_more: true }));
    await expect(
      paymentIntentsSince(stripeGetter(fetch, TEST_SECRET), "acct_1ProofA1", 0),
    ).rejects.toThrow(/has_more/);
  });

  it("the journeys record no Playwright trace, at either level", async () => {
    const config = (await import("../../../playwright.guest-giving.config"))
      .default;

    expect(config.use?.trace).toBe("off");
  });
});

describe("AL-2674: every Stripe answer the proof reads is parsed with a schema", () => {
  const refusal = (run: () => object | null): string => {
    try {
      run();
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }

    return "";
  };

  it("an answer that fits its schema comes back as the schema reads it, and one that does not stops naming the call and the fields, with no value from the answer", () => {
    const schema = z.object({
      id: z.string(),
      metadata: z.record(z.string(), z.string()),
    });

    expect(
      parseStripeAnswer(
        schema,
        { id: "acct_1Fits", metadata: {}, client_secret: CLIENT_SECRET },
        "GET /v1/example",
      ),
    ).toEqual({ id: "acct_1Fits", metadata: {} });

    const message = refusal(() =>
      parseStripeAnswer(
        schema,
        { id: { key: TEST_SECRET }, metadata: { [CLIENT_SECRET]: 7 } },
        "GET /v1/example",
      ),
    );

    expect(message).toBe(
      "Stripe's answer to GET /v1/example is not the shape the proof reads (id, metadata)",
    );
    expect(message).not.toContain(TEST_SECRET);
    expect(message).not.toContain(CLIENT_SECRET);
  });

  it("a payment-intent page of the wrong shape stops the read, naming the call and the field", async () => {
    const fetch = vi.fn(async () =>
      answer({ data: [{ ...succeeded(), amount: "1100" }], has_more: false }),
    );

    await expect(
      paymentIntentsSince(stripeGetter(fetch, TEST_SECRET), "acct_1ProofA1", 0),
    ).rejects.toThrow(
      "Stripe's answer to GET /v1/payment_intents on acct_1ProofA1 is not the shape the proof reads (data.0.amount)",
    );
    fetch.mockImplementationOnce(async () => answer({ data: [] }));
    await expect(
      paymentIntentsSince(stripeGetter(fetch, TEST_SECRET), "acct_1ProofA1", 0),
    ).rejects.toThrow(
      "Stripe's answer to GET /v1/payment_intents on acct_1ProofA1 is not the shape the proof reads (has_more)",
    );
  });

  it("an account answer without livemode stops the check, naming the call", async () => {
    const fetch = vi.fn(async () => answer({ id: "acct_1ProofA1" }));
    await expect(
      verifyTestAccounts(stripeGetter(fetch, TEST_SECRET), ACCOUNTS),
    ).rejects.toThrow(
      "Stripe's answer to GET /v2/core/accounts/acct_1ProofA1 is not the shape the proof reads (livemode)",
    );
  });

  it("an answer for the key's own account without an account ID stops the run before any listener, naming the call", async () => {
    const h = green();
    const usual = h.fetch.getMockImplementation();
    assert.isDefined(usual);
    h.fetch.mockImplementation(async (url: string, init: RequestInit) =>
      url.endsWith("/v1/account")
        ? answer({ object: "account" })
        : await usual(url, init),
    );
    await expect(main([], opted(), h.deps)).rejects.toThrow(
      "Stripe's answer to GET /v1/account is not the shape the proof reads (id)",
    );
    expect(h.spawn).not.toHaveBeenCalled();
    expect(h.manifest().failure).toMatch(/GET \/v1\/account/);
  });
});

async function failure(promise: Promise<unknown>) {
  try {
    await promise;

    return "";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe("AL-2674: the proof's own readback and report files are read with a schema", () => {
  const refusal = (run: () => object | null): string => {
    try {
      run();
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }

    return "";
  };

  it("a file that is missing reads as missing, one that fits comes back as the schema reads it, and one that is not JSON or of another shape stops naming the file, with no value from it", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ast-proof-file-"));

    try {
      const schema = z.object({ count: z.number() });
      const file = path.join(dir, "evidence.json");
      expect(readProofFile(file, schema, "evidence.json")).toBeNull();
      writeFileSync(file, JSON.stringify({ count: 2, note: TEST_SECRET }));
      expect(readProofFile(file, schema, "evidence.json")).toEqual({
        count: 2,
      });
      writeFileSync(file, `{"count": ${TEST_SECRET}`);

      const notJson = refusal(() =>
        readProofFile(file, schema, "evidence.json"),
      );

      expect(notJson).toBe(
        "evidence.json is not JSON, so the proof cannot read it",
      );
      writeFileSync(file, JSON.stringify({ count: TEST_SECRET }));
      const wrong = refusal(() => readProofFile(file, schema, "evidence.json"));
      expect(wrong).toBe(
        "evidence.json is not the shape the proof reads (count)",
      );
      writeFileSync(file, JSON.stringify(TEST_SECRET));
      expect(refusal(() => readProofFile(file, schema, "evidence.json"))).toBe(
        "evidence.json is not the shape the proof reads (the whole file)",
      );

      for (const message of [notJson, wrong]) {
        expect(message).not.toContain(TEST_SECRET);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("a database readback of another shape stops the run, naming the file and the fields, with no value from it", async () => {
    const h = harness("ready", "pass", {
      db: dbReadback([
        { ...paidRow(), amount: "1100", currency: { TEST_SECRET } },
      ]),
      intents: { acct_1ProofA1: [succeeded()] },
    });

    const message = await failure(main([], opted(), h.deps));

    expect(message).toBe(
      "db-readback.json is not the shape the proof reads (rows.0.amount, rows.0.currency)",
    );
    expect(message).not.toContain(TEST_SECRET);
    expect(h.manifest().failure).toMatch(/db-readback\.json/);
  });

  it("a Playwright report of another shape stops the run, naming the report and the field", async () => {
    const h = harness("ready", "pass", {
      db: dbReadback([paidRow()]),
      intents: { acct_1ProofA1: [succeeded()] },
      report: { suites: [{ specs: [{ title: 7, tests: [] }] }] },
    });

    await expect(main([], opted(), h.deps)).rejects.toThrow(
      "Playwright's JSON report is not the shape the proof reads (suites.0.specs.0.title)",
    );
    expect(h.manifest().failure).toMatch(/Playwright's JSON report/);
  });
});

describe("PR 3028 review, notes 1, 3 and 4: what the proof echoes is checked first, and each failure says what it is", () => {
  it("a success answer that is not JSON stops the read, naming the call (note 1)", async () => {
    const fetch = vi.fn(
      async () =>
        new Response(`{"id": ${TEST_SECRET}`, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    const message = await failure(
      stripeGetter(fetch, TEST_SECRET)(
        "/v1/payment_intents?limit=100",
        "acct_1ProofA1",
      ),
    );

    expect(message).toBe(
      "Stripe's answer to GET /v1/payment_intents?limit=100 on acct_1ProofA1 is not JSON, so the proof cannot read it",
    );
    expect(message).not.toContain(TEST_SECRET);
  });

  it("an error answer's code is named only when it has the shape of Stripe's codes (note 1)", async () => {
    const fetch = vi.fn(async () =>
      Response.json(
        {
          error: { code: `resource_missing ${TEST_SECRET}` },
        },
        {
          status: 404,
          headers: { "content-type": "text/plain;charset=UTF-8" },
        },
      ),
    );

    const odd = await failure(stripeGetter(fetch, TEST_SECRET)("/v1/account"));
    expect(odd).toBe("Stripe answered 404 for /v1/account");
    fetch.mockImplementationOnce(async () =>
      Response.json(
        { error: { code: "resource_missing" } },
        {
          status: 404,
          headers: { "content-type": "text/plain;charset=UTF-8" },
        },
      ),
    );
    await expect(
      failure(stripeGetter(fetch, TEST_SECRET)("/v1/account")),
    ).resolves.toBe("Stripe answered 404 (resource_missing) for /v1/account");
  });

  it("a PaymentIntent's id is named only when it has the shape of Stripe's ids, and a page that names another id stops the read (note 1)", async () => {
    const fetch = vi.fn(async () =>
      answer({ data: [{ id: TEST_SECRET, livemode: true }], has_more: false }),
    );

    const live = await failure(
      paymentIntentsSince(stripeGetter(fetch, TEST_SECRET), "acct_1ProofA1", 0),
    );

    expect(live).toBe(
      "a PaymentIntent on acct_1ProofA1 whose id is not of Stripe's shape: livemode is not false",
    );
    expect(live).not.toContain(TEST_SECRET);
    fetch.mockImplementationOnce(async () =>
      answer({ data: [succeeded({ id: CLIENT_SECRET })], has_more: false }),
    );

    const page = await failure(
      paymentIntentsSince(stripeGetter(fetch, TEST_SECRET), "acct_1ProofA1", 0),
    );

    expect(page).toBe(
      "Stripe's answer to GET /v1/payment_intents on acct_1ProofA1 is not the shape the proof reads (data.0.id)",
    );
    expect(page).not.toContain(CLIENT_SECRET);
  });

  it.each([
    ["no status", {}],
    ["a status Playwright does not give", { status: "flaky" }],
  ])(
    "a Playwright result with %s stops the run naming the field, even outside the seven cases (note 3)",
    async (_case, result) => {
      const full = report();

      const h = harness("ready", "pass", {
        db: dbReadback([paidRow()]),
        intents: { acct_1ProofA1: [succeeded()] },
        report: {
          suites: [
            ...full.suites,
            {
              title: "setup",
              specs: [
                { title: "a setup step", tests: [{ results: [result] }] },
              ],
              suites: [],
            },
          ],
        },
      });

      await expect(main([], opted(), h.deps)).rejects.toThrow(
        `Playwright's JSON report is not the shape the proof reads (suites.${full.suites.length}.specs.0.tests.0.results.0.status)`,
      );
    },
  );

  it("an evidence file that is there but cannot be read is said to be unreadable, not invalid JSON (note 4)", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "ast-proof-file-"));

    try {
      const file = path.join(dir, "evidence.json");
      mkdirSync(file);
      expect(() => readProofFile(file, z.object({}), "evidence.json")).toThrow(
        "evidence.json is there but cannot be read (EISDIR)",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
