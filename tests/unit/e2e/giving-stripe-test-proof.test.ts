import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { describe, expect, it, vi } from "vitest";

import { StripeLiveModeRefusedError } from "../../../packages/api/src/stripe/test-mode-key";
import * as journeys from "../../e2e/helpers/guest-giving";
import {
  ACCOUNT_VARIABLES,
  GUEST_GIVING_PORTS,
  PROOF_FLAG,
  TURNSTILE_TEST_KEYS,
  compareReadbacks,
  evidencePath,
  main,
  paymentIntentsSince,
  portAnswering,
  readProofSettings,
  readStack,
  redactor,
  serverEnvironment,
  stripeGetter,
  verifyTestAccounts,
  type ProofDeps,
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
  new Response(JSON.stringify(body), {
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
    const fetch = vi.fn(async (url: string | URL) =>
      answer({
        id: String(url).split("/").pop(),
        livemode: String(url).endsWith("acct_1ProofB1"),
      }),
    );
    const get = stripeGetter(fetch, TEST_SECRET);
    await expect(
      verifyTestAccounts(get, readProofSettings(opted()).accounts),
    ).rejects.toThrow(/B1 .*livemode/);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.stripe.com/v2/core/accounts/acct_1ProofA1");
    expect(new Headers(init.headers).get("authorization")).toBe(
      `Bearer ${TEST_SECRET}`,
    );
  });

  it("reads back the payment intents of an account since the run began, on that account, and refuses a live one", async () => {
    const fetch = vi.fn(async () =>
      answer({
        data: [
          {
            id: "pi_1",
            livemode: false,
            payment_method_types: ["card"],
            client_secret: ["pi_1", "secret", "abc"].join("_"),
          },
        ],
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
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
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
    const scripts = (
      JSON.parse(readFileSync("package.json", "utf8")) as {
        scripts: Record<string, string>;
      }
    ).scripts;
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
      const text = readFileSync(path.join(".github/workflows", file), "utf8");
      expect(text, file).not.toMatch(
        /proof:giving:stripe-test|run-giving-stripe-test-proof|GIVING_STRIPE_TEST_PROOF/,
      );
    }
  });

  it("runs its browser cases only when the opt-in flag is set", () => {
    const spec = readFileSync("tests/e2e/guest-giving.spec.ts", "utf8");
    const level2 = spec.slice(spec.indexOf('test.describe("Level 2'));
    expect(level2).toContain(
      'test.skip(process.env.GIVING_STRIPE_TEST_PROOF !== "1"',
    );
    expect(level2).toContain("@level2");
  });
});

type FakeChild = EventEmitter & {
  stdout: PassThrough;
  stderr: PassThrough;
  kill: ReturnType<typeof vi.fn>;
};

function fakeChild(): FakeChild {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  }) as FakeChild;
  child.kill.mockImplementation((signal: string = "SIGTERM") => {
    queueMicrotask(() => {
      child.emit("exit", null, signal);
      child.emit("close", null, signal);
    });
    return true;
  });
  return child;
}

const READY_LINE =
  "> Ready! You are using Stripe API Version [2026-01-28]. Your webhook signing secret is whsec_listen123 (^C to quit)\n";

type ListenerPlan = "ready" | "dead" | "enoent" | "silent";
type ProofPlan = "pass" | "hang";

function harness(
  listenerPlan: ListenerPlan,
  proofPlan: ProofPlan,
  readback: { db?: unknown; intents?: Record<string, unknown[]> } = {},
) {
  const order: string[] = [];
  const children: { listener?: FakeChild; proof?: FakeChild } = {};
  const spawn = vi.fn(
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
            child.stderr.write(READY_LINE);
          }
          if (listenerPlan === "dead") {
            child.emit("exit", 1, null);
            child.emit("close", 1, null);
          }
          if (listenerPlan === "enoent")
            child.emit("error", new Error("spawn stripe ENOENT"));
        });
        return child as unknown as ChildProcess;
      }
      children.proof = child;
      order.push("proof");
      const evidence = options.env?.GIVING_PROOF_EVIDENCE_DIR ?? "";
      if (proofPlan === "pass")
        setTimeout(() => {
          if (readback.db !== undefined)
            writeFileSync(
              path.join(evidence, "db-readback.json"),
              JSON.stringify(readback.db),
            );
          child.stdout.write(
            `payload secret ${String(options.env?.PAYLOAD_SECRET)}\n`,
          );
          setTimeout(() => child.emit("close", 0, null), 5);
        }, 5);
      return child as unknown as ChildProcess;
    },
  );
  const intents = readback.intents ?? {};
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes("/v2/core/accounts/")) return answer({ livemode: false });
    const account = new Headers(init.headers).get("stripe-account") ?? "";
    return answer({ data: intents[account] ?? [] });
  });
  let interrupt: (signal: NodeJS.Signals) => void = () => undefined;
  let received: NodeJS.Signals | null = null;
  const signalled = new Promise<NodeJS.Signals>((resolve) => {
    interrupt = (signal) => {
      received = signal;
      resolve(signal);
    };
  });
  const requireDisposable = vi.fn();
  const evidenceRoot = mkdtempSync(path.join(os.tmpdir(), "giving-proof-"));
  const deps = {
    fetch,
    spawn: spawn as unknown as ProofDeps["spawn"],
    readStack: () => ({
      apiUrl: "http://127.0.0.1:1",
      anonKey: "anon",
      serviceKey: "service",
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
    readyTimeoutMs: 2_000,
    evidenceRoot,
  } satisfies Partial<ProofDeps>;
  const runDir = () => {
    const base = path.join(evidenceRoot, ".e2e-logs", "giving-stripe-test");
    return path.join(base, readdirSync(base)[0]!);
  };
  return {
    deps,
    spawn,
    fetch,
    order,
    children,
    interrupt,
    requireDisposable,
    runDir,
  };
}

const DONATION = "11111111-1111-4111-8111-111111111111";
const PI = "pi_3Proof0001";
const paidRow = (over: Record<string, unknown> = {}) => ({
  donation_id: DONATION,
  status: "completed",
  provider_account_ref: "acct_1ProofA1",
  livemode: false,
  stripe_payment_intent_id: PI,
  paid_on: "acct_1ProofA1",
  ...over,
});
const succeeded = (over: Record<string, unknown> = {}) => ({
  id: PI,
  livemode: false,
  payment_method_types: ["card"],
  status: "succeeded",
  metadata: { asym_intake: DONATION, asym_operation: "op-1" },
  ...over,
});
const ACCOUNTS = {
  A1: "acct_1ProofA1",
  A2: "acct_1ProofA2",
  B1: "acct_1ProofB1",
};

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
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const port = (server.address() as net.AddressInfo).port;
    expect(await portAnswering(port, ["127.0.0.1"])).toBe(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(await portAnswering(port, ["127.0.0.1"])).toBe(false);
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
      const servers = config.webServer as Array<{
        command: string;
        reuseExistingServer: boolean;
        env: Record<string, string | undefined>;
      }>;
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
      expect(servers[1]!.env.PAYLOAD_SECRET).toBe("secret-from-the-runner");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});

describe("AL-2681 L3: the event listener is ready before the browser starts, and a dead listener fails the run", () => {
  it("waits for the listener's ready line before it starts the browser", async () => {
    const h = harness("ready", "pass", {
      db: [paidRow()],
      intents: { acct_1ProofA1: [succeeded()] },
    });
    expect(await main([], opted(), h.deps)).toBe(0);
    expect(h.order).toEqual(["listener", "ready", "proof"]);
  });

  it("a listener that cannot start fails the run, starts no browser and still writes the evidence", async () => {
    const h = harness("enoent", "pass");
    await expect(main([], opted(), h.deps)).rejects.toThrow(
      /Stripe CLI listener could not start/,
    );
    expect(h.order).toEqual(["listener"]);
    const manifest = JSON.parse(
      readFileSync(path.join(h.runDir(), "manifest.json"), "utf8"),
    ) as { failure?: string };
    expect(manifest.failure).toMatch(/could not start/);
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
    expect(h.children.listener?.kill).toHaveBeenCalled();
  });

  it("a listener that stops during the run stops the browser and fails the run", async () => {
    const h = harness("ready", "hang");
    const run = main([], opted(), h.deps);
    await vi.waitFor(() => expect(h.order).toContain("proof"));
    h.children.listener!.emit("exit", 1, null);
    await expect(run).rejects.toThrow(/listener stopped during the run/);
    expect(h.children.proof?.kill).toHaveBeenCalled();
  });

  it("a SIGTERM during the run stops the browser and the listener and still writes the evidence", async () => {
    const h = harness("ready", "hang");
    const run = main([], opted(), h.deps);
    await vi.waitFor(() => expect(h.order).toContain("proof"));
    h.interrupt("SIGTERM");
    expect(await run).toBe(130);
    expect(h.children.proof?.kill).toHaveBeenCalled();
    expect(h.children.listener?.kill).toHaveBeenCalled();
    for (const file of ["manifest.json", "stripe-listen.log", "playwright.log"])
      expect(existsSync(path.join(h.runDir(), file)), file).toBe(true);
  });
});

describe("AL-2681 L3: a green proof means Core recorded every payment, on its account", () => {
  it("a run whose every paid gift Core recorded as paid, by its PaymentIntent on its account, passes", () => {
    expect(
      compareReadbacks(
        [paidRow()],
        { A1: [succeeded()], A2: [], B1: [] },
        ACCOUNTS,
      ),
    ).toEqual([]);
  });

  it("a payment that succeeded on Stripe and that Core did not record fails the proof", () => {
    expect(
      compareReadbacks(
        [paidRow({ status: "pending", paid_on: null })],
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
      [
        paidRow({
          provider_account_ref: "acct_1ProofA2",
          paid_on: "acct_1ProofA2",
        }),
      ],
      { A1: [succeeded()], A2: [], B1: [] },
      ACCOUNTS,
    );
    expect(problems.join("\n")).toMatch(/not show succeeded on that account/);
  });

  it("a gift completed without its success observed fails the proof, and so does a missing database readback", () => {
    expect(
      compareReadbacks(
        [paidRow({ paid_on: null })],
        { A1: [succeeded()], A2: [], B1: [] },
        ACCOUNTS,
      ).join("\n"),
    ).toMatch(/its success observed on no account/);
    expect(
      compareReadbacks(null, { A1: [], A2: [], B1: [] }, ACCOUNTS),
    ).toEqual([expect.stringMatching(/db-readback\.json is missing/)]);
  });

  it("a green browser run whose payment Core did not record ends in failure, with the comparison written", async () => {
    const h = harness("ready", "pass", {
      db: [paidRow({ status: "pending", paid_on: null })],
      intents: { acct_1ProofA1: [succeeded()] },
    });
    expect(await main([], opted(), h.deps)).toBe(1);
    const comparison = JSON.parse(
      readFileSync(path.join(h.runDir(), "readback-comparison.json"), "utf8"),
    ) as { problems: string[] };
    expect(comparison.problems.join("\n")).toMatch(
      /succeeded on acct_1ProofA1/,
    );
  });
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
    const h = harness("ready", "pass", {
      db: [paidRow()],
      intents: { acct_1ProofA1: [succeeded()] },
    });
    expect(await main([], opted(), h.deps)).toBe(0);
    const log = readFileSync(path.join(h.runDir(), "playwright.log"), "utf8");
    expect(log).toContain("payload secret [redacted]");
    expect(log).not.toMatch(/payload secret [0-9a-f]{64}/);
  });
});

describe("AL-2681 L4: the runner's smaller things", () => {
  it("takes psql from PSQL_BIN when it is set, and psql otherwise", async () => {
    const withBin = harness("ready", "pass", {
      db: [paidRow()],
      intents: { acct_1ProofA1: [succeeded()] },
    });
    await main([], opted({ PSQL_BIN: "/opt/pg/bin/psql" }), withBin.deps);
    expect(withBin.requireDisposable).toHaveBeenCalledWith(
      expect.objectContaining({ psqlBin: "/opt/pg/bin/psql" }),
    );
    const plain = harness("ready", "pass", {
      db: [paidRow()],
      intents: { acct_1ProofA1: [succeeded()] },
    });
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
});
