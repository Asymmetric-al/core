import {
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { STRIPE_API_VERSION } from "../../packages/api/src/stripe/api-version.ts";
import {
  StripeLiveModeRefusedError,
  assertStripeTestModeKey,
} from "../../packages/api/src/stripe/test-mode-key.ts";
import { requireDisposableDatabase } from "../lib/environment-marker.mjs";
import {
  REPO_ROOT,
  holdInterrupts,
  stackValuesFromStatus,
  waitForQuietMachine,
  type StackValues,
} from "./run-n2-on-proof.mts";

export const GUEST_GIVING_PORTS = {
  donor: Number(process.env.GUEST_GIVING_DONOR_PORT || 3165),
  admin: Number(process.env.GUEST_GIVING_ADMIN_PORT || 3166),
};

export const TURNSTILE_TEST_KEYS = {
  site: "1x00000000000000000000AA",
  secret: "1x0000000000000000000000000000000AA",
};

export const PROOF_FLAG = "GIVING_STRIPE_TEST_PROOF";
export const PROOF_CONFIG = "playwright.guest-giving.config.ts";

export const ACCOUNT_VARIABLES = {
  A1: "GIVING_PROOF_ACCOUNT_A1",
  A2: "GIVING_PROOF_ACCOUNT_A2",
  B1: "GIVING_PROOF_ACCOUNT_B1",
} as const;

type AccountName = keyof typeof ACCOUNT_VARIABLES;

export const UNFINISHED_CASES = [
  "C15: the claim of a guest's history waits on WP5's final claim",
  "C21: a payment whose event is dropped stays unrecorded until WP8c's scheduled payment check",
];

const PAYMENT_EVENTS = [
  "payment_intent.succeeded",
  "payment_intent.payment_failed",
  "payment_intent.canceled",
  "payment_intent.processing",
  "charge.refunded",
];

export type ProofSettings = {
  secretKey: string;
  publishableKey: string;
  accounts: Record<AccountName, string>;
};

export function readProofSettings(env: NodeJS.ProcessEnv): ProofSettings {
  if (env[PROOF_FLAG] !== "1") {
    throw new Error(
      `${PROOF_FLAG}=1 is required: this proof calls Stripe's TEST API and runs only when asked`,
    );
  }
  const secretKey = assertStripeTestModeKey(env.STRIPE_SECRET_KEY ?? "");
  const publishableKey = (env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "").trim();
  if (/^pk_live_/.test(publishableKey)) throw new StripeLiveModeRefusedError();
  if (!/^pk_test_/.test(publishableKey)) {
    throw new Error(
      "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY must be a Stripe test publishable key (pk_test_)",
    );
  }
  const accounts = {} as Record<AccountName, string>;
  for (const [name, variable] of Object.entries(ACCOUNT_VARIABLES) as Array<
    [AccountName, string]
  >) {
    const value = (env[variable] ?? "").trim();
    if (!/^acct_[A-Za-z0-9]+$/.test(value)) {
      throw new Error(
        `${variable} must name the TEST connected account ${name} (acct_...)`,
      );
    }
    accounts[name] = value;
  }
  return { secretKey, publishableKey, accounts };
}

const SECRET_PATTERNS = [
  /\b(?:sk|rk)_(?:test|live)_[A-Za-z0-9]+/g,
  /\bwhsec_[A-Za-z0-9]+/g,
  /[A-Za-z0-9_]*_secret_[A-Za-z0-9]+/g,
];

export function redactor(secrets: readonly string[]): (text: string) => string {
  const values = [...secrets, TURNSTILE_TEST_KEYS.secret].filter(Boolean);
  return (text) => {
    let out = text;
    for (const value of values) out = out.split(value).join("[redacted]");
    for (const pattern of SECRET_PATTERNS)
      out = out.replace(pattern, "[redacted]");
    return out;
  };
}

export function evidencePath(root: string, at: Date): string {
  const stamp = at
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replaceAll("-", "")
    .replaceAll(":", "");
  return path.join(root, ".e2e-logs", "giving-stripe-test", stamp);
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export type StripeGet = (path: string, account?: string) => Promise<unknown>;

export function stripeGetter(fetchImpl: Fetch, secretKey: string): StripeGet {
  return async (pathname, account) => {
    const headers = new Headers({
      authorization: `Bearer ${secretKey}`,
      "stripe-version": STRIPE_API_VERSION,
    });
    if (account) headers.set("stripe-account", account);
    const response = await fetchImpl(`https://api.stripe.com${pathname}`, {
      method: "GET",
      headers,
    });
    if (!response.ok) {
      throw new Error(`Stripe answered ${response.status} for ${pathname}`);
    }
    return response.json();
  };
}

export async function verifyTestAccounts(
  get: StripeGet,
  accounts: Record<AccountName, string>,
): Promise<void> {
  for (const [name, id] of Object.entries(accounts)) {
    const account = (await get(`/v2/core/accounts/${id}`)) as {
      livemode?: unknown;
    };
    if (account.livemode !== false) {
      throw new Error(
        `${name} (${id}) is not a TEST account: livemode is ${String(account.livemode)}`,
      );
    }
  }
}

export type IntentReadback = {
  id: string;
  livemode: boolean;
  payment_method_types: string[];
  amount?: number;
  currency?: string;
  status?: string;
  customer?: string | null;
  metadata?: Record<string, string>;
};

export async function paymentIntentsSince(
  get: StripeGet,
  account: string,
  since: number,
): Promise<IntentReadback[]> {
  const query = new URLSearchParams({
    "created[gte]": String(since),
    limit: "100",
  });
  const page = (await get(`/v1/payment_intents?${query}`, account)) as {
    data?: Array<Record<string, unknown>>;
  };
  return (page.data ?? []).map((intent) => {
    if (intent.livemode !== false) {
      throw new Error(
        `${String(intent.id)} on ${account}: livemode is not false`,
      );
    }
    return {
      id: String(intent.id),
      livemode: false,
      payment_method_types: intent.payment_method_types as string[],
      amount: intent.amount as number | undefined,
      currency: intent.currency as string | undefined,
      status: intent.status as string | undefined,
      customer: intent.customer as string | null | undefined,
      metadata: intent.metadata as Record<string, string> | undefined,
    };
  });
}

export function serverEnvironment(
  settings: ProofSettings,
  webhookSecret: string,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    [PROOF_FLAG]: "1",
    GUEST_GIVING_ENABLED: "true",
    TURNSTILE_SECRET_KEY: TURNSTILE_TEST_KEYS.secret,
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: TURNSTILE_TEST_KEYS.site,
    STRIPE_SECRET_KEY: settings.secretKey,
    NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: settings.publishableKey,
    STRIPE_PAYMENT_EVENTS_WEBHOOK_SECRET: webhookSecret,
    GIVING_PROOF_ACCOUNT_A1: settings.accounts.A1,
    GIVING_PROOF_ACCOUNT_A2: settings.accounts.A2,
    GIVING_PROOF_ACCOUNT_B1: settings.accounts.B1,
    PAYLOAD_SECRET: randomBytes(32).toString("hex"),
  };
  delete env.CORE_SERVE_UNDER_PATHS;
  return env;
}

function stackEnvironment(stack: StackValues): NodeJS.ProcessEnv {
  return {
    NEXT_PUBLIC_SUPABASE_URL: stack.apiUrl,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: stack.anonKey,
    SUPABASE_SERVICE_ROLE_KEY: stack.serviceKey,
    GUEST_GIVING_E2E_DB_URL: stack.dbUrl,
  };
}

export type StatusRun = (
  command: string,
  args: readonly string[],
) => { stdout?: string | null };

const runStatus: StatusRun = (command, args) =>
  spawnSync(command, [...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    shell: false,
  });

export function readStack(
  env: NodeJS.ProcessEnv,
  run: StatusRun = runStatus,
): StackValues {
  const workdir = env.GIVING_PROOF_SUPABASE_WORKDIR?.trim();
  const status = run(process.execPath, [
    "scripts/supabase-cli.mjs",
    "status",
    "-o",
    "env",
    ...(workdir ? ["--workdir", workdir] : []),
  ]);
  return stackValuesFromStatus(
    status.stdout ?? "",
    "GIVING_PROOF_SUPABASE_WORKDIR",
  );
}

function signingSecret(secretKey: string): string {
  const printed = spawnSync("stripe", ["listen", "--print-secret"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: { ...process.env, STRIPE_API_KEY: secretKey },
    shell: false,
  });
  const secret = (printed.stdout ?? "").trim();
  if (printed.status !== 0 || !/^whsec_[A-Za-z0-9]+$/.test(secret)) {
    throw new Error(
      "the Stripe CLI did not print a signing secret; run `stripe login` in test mode first",
    );
  }
  return secret;
}

export function portAnswering(
  port: number,
  hosts: readonly string[] = ["127.0.0.1", "::1"],
): Promise<boolean> {
  return Promise.all(
    hosts.map(
      (host) =>
        new Promise<boolean>((resolve) => {
          const socket = net.connect({ host, port });
          socket.setTimeout(1_000);
          socket.once("connect", () => {
            socket.destroy();
            resolve(true);
          });
          socket.once("timeout", () => {
            socket.destroy();
            resolve(false);
          });
          socket.once("error", () => resolve(false));
        }),
    ),
  ).then((answers) => answers.some(Boolean));
}

export type SpawnLike = (
  command: string,
  args: readonly string[],
  options: SpawnOptions,
) => ChildProcess;

const spawnChild: SpawnLike = (command, args, options) =>
  spawn(command, [...args], options);

function piped(
  child: ChildProcess,
  redact: (text: string) => string,
  sink: string[],
  echo: boolean,
  seen: (chunk: string) => void = () => undefined,
) {
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding("utf8");
    stream?.on("data", (chunk: string) => {
      const clean = redact(chunk);
      sink.push(clean);
      if (echo) process.stdout.write(clean);
      seen(chunk);
    });
  }
}

type Listener = {
  ready: Promise<void>;
  exited: Promise<string>;
  stop(): void;
};

function startListener(
  spawnFn: SpawnLike,
  secretKey: string,
  redact: (text: string) => string,
  sink: string[],
  readyTimeoutMs: number,
): Listener {
  const child = spawnFn(
    "stripe",
    [
      "listen",
      "--forward-connect-to",
      `http://localhost:${GUEST_GIVING_PORTS.admin}/api/webhooks/stripe-payment-events`,
      "--events",
      PAYMENT_EVENTS.join(","),
    ],
    {
      cwd: REPO_ROOT,
      env: { ...process.env, STRIPE_API_KEY: secretKey },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let settleReady: (error?: Error) => void = () => undefined;
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        settleReady(
          new Error(
            `the Stripe CLI listener printed no ready line within ${Math.round(readyTimeoutMs / 1000)} s`,
          ),
        ),
      readyTimeoutMs,
    );
    settleReady = (error) => {
      clearTimeout(timer);
      settleReady = () => undefined;
      if (error) reject(error);
      else resolve();
    };
  });
  ready.catch(() => undefined);
  let gone = false;
  let markGone: (why: string) => void = () => undefined;
  const exited = new Promise<string>((resolve) => {
    markGone = (why) => {
      if (gone) return;
      gone = true;
      resolve(why);
    };
  });
  piped(child, redact, sink, false, (chunk) => {
    if (/\bReady!/.test(chunk)) settleReady();
  });
  child.on("error", (error) => {
    markGone(`it could not start: ${error.message}`);
    settleReady(
      new Error(`the Stripe CLI listener could not start: ${error.message}`),
    );
  });
  child.on("exit", (code, signal) => {
    const why = signal ? `signal ${signal}` : `exit code ${String(code)}`;
    markGone(why);
    settleReady(
      new Error(`the Stripe CLI listener stopped before it was ready (${why})`),
    );
  });
  return {
    ready,
    exited,
    stop: () => {
      settleReady(new Error("the run stopped the Stripe CLI listener"));
      if (!gone) child.kill("SIGTERM");
    },
  };
}

function startProof(
  spawnFn: SpawnLike,
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  redact: (text: string) => string,
  sink: string[],
  evidence: string,
): { done: Promise<number>; stop(): void } {
  const child = spawnFn(
    process.execPath,
    [
      path.join(REPO_ROOT, "node_modules", "@playwright", "test", "cli.js"),
      "test",
      "-c",
      PROOF_CONFIG,
      "--grep",
      "@level2",
      "--reporter=list,json",
      ...argv,
    ],
    {
      cwd: REPO_ROOT,
      env: {
        ...env,
        GIVING_PROOF_EVIDENCE_DIR: evidence,
        PLAYWRIGHT_JSON_OUTPUT_NAME: path.join(evidence, "playwright.json"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  piped(child, redact, sink, true);
  const done = new Promise<number>((resolve) => {
    child.on("close", (code) => resolve(code ?? 1));
    child.on("error", () => resolve(1));
  });
  return { done, stop: () => void child.kill("SIGTERM") };
}

export type DbReadbackRow = {
  donation_id: string;
  status: string;
  provider_account_ref: string | null;
  livemode: boolean | null;
  stripe_payment_intent_id: string | null;
  paid_on: string | null;
};

function readDbReadback(evidence: string): DbReadbackRow[] | null {
  try {
    const rows: unknown = JSON.parse(
      readFileSync(path.join(evidence, "db-readback.json"), "utf8"),
    );
    return Array.isArray(rows) ? (rows as DbReadbackRow[]) : null;
  } catch {
    return null;
  }
}

const recordedPaid = (row: DbReadbackRow) =>
  row.status === "completed" &&
  row.livemode === false &&
  typeof row.stripe_payment_intent_id === "string" &&
  row.paid_on !== null &&
  row.paid_on === row.provider_account_ref;

export function compareReadbacks(
  rows: readonly DbReadbackRow[] | null,
  stripe: Record<string, readonly IntentReadback[]>,
  accounts: Record<string, string>,
): string[] {
  if (!rows)
    return [
      "db-readback.json is missing, so the run cannot show what Core recorded",
    ];
  const problems: string[] = [];
  const byGift = new Map(rows.map((row) => [row.donation_id, row]));
  const intents = Object.entries(stripe).flatMap(([name, list]) =>
    list.map((intent) => ({ intent, account: accounts[name] })),
  );
  for (const row of rows) {
    if ((row.status === "completed" || row.paid_on) && !recordedPaid(row))
      problems.push(
        `gift ${row.donation_id} is ${row.status}, recorded on ${String(row.provider_account_ref)}, its success observed on ${row.paid_on ?? "no account"}`,
      );
    if (!recordedPaid(row)) continue;
    const found = intents.find(
      ({ intent }) => intent.id === row.stripe_payment_intent_id,
    );
    if (
      !found ||
      found.intent.status !== "succeeded" ||
      found.account !== row.provider_account_ref
    )
      problems.push(
        `gift ${row.donation_id} is recorded as paid by ${String(row.stripe_payment_intent_id)} on ${String(row.provider_account_ref)}, which Stripe does not show succeeded on that account`,
      );
  }
  for (const { intent, account } of intents) {
    const gift = intent.metadata?.asym_intake;
    if (!gift || intent.status !== "succeeded") continue;
    const row = byGift.get(gift);
    if (!row) continue;
    if (
      !recordedPaid(row) ||
      row.stripe_payment_intent_id !== intent.id ||
      row.provider_account_ref !== account
    )
      problems.push(
        `${intent.id} succeeded on ${String(account)}, and Core has not recorded gift ${gift} as paid by it on that account`,
      );
  }
  if (!rows.some(recordedPaid)) problems.push("Core recorded no gift as paid");
  return problems;
}

export type Interrupts = {
  signal(): NodeJS.Signals | null;
  wait(): Promise<NodeJS.Signals>;
  release(): void;
};

export type ProofDeps = {
  fetch: Fetch;
  spawn: SpawnLike;
  readStack: (env: NodeJS.ProcessEnv) => StackValues;
  signingSecret: (secretKey: string) => string;
  requireDisposable: (options: {
    databaseUrl: string;
    action: string;
    psqlBin: string;
  }) => unknown;
  portAnswering: (port: number) => Promise<boolean>;
  waitForQuiet: (stopped: Promise<unknown>) => Promise<void>;
  interrupts: () => Interrupts;
  readyTimeoutMs: number;
  evidenceRoot: string;
};

const DEFAULT_DEPS: ProofDeps = {
  fetch: (url, init) => fetch(url, init),
  spawn: spawnChild,
  readStack: (env) => readStack(env),
  signingSecret,
  requireDisposable: (options) => requireDisposableDatabase(options),
  portAnswering: (port) => portAnswering(port),
  waitForQuiet: (stopped) => waitForQuietMachine(10, stopped),
  interrupts: holdInterrupts,
  readyTimeoutMs: 120_000,
  evidenceRoot: REPO_ROOT,
};

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  deps: Partial<ProofDeps> = {},
): Promise<number> {
  const settings = readProofSettings(env);
  const d: ProofDeps = { ...DEFAULT_DEPS, ...deps };
  for (const port of [GUEST_GIVING_PORTS.donor, GUEST_GIVING_PORTS.admin]) {
    if (await d.portAnswering(port))
      throw new Error(
        `port ${port} already answers: the Level 2 proof builds and starts its own servers and drives no other; stop what serves port ${port} (a Level 1 run or an older proof) and run it again`,
      );
  }
  const get = stripeGetter(d.fetch, settings.secretKey);
  const startedAt = new Date();
  const since = Math.floor(startedAt.getTime() / 1000) - 60;
  const evidence = evidencePath(d.evidenceRoot, startedAt);
  mkdirSync(path.join(evidence, "screenshots"), { recursive: true });

  await verifyTestAccounts(get, settings.accounts);
  const stack = d.readStack(env);
  d.requireDisposable({
    databaseUrl: stack.dbUrl,
    action: "write the giving proof's fixture",
    psqlBin: env.PSQL_BIN?.trim() || "psql",
  });

  const webhookSecret = d.signingSecret(settings.secretKey);
  const servers = serverEnvironment(settings, webhookSecret, env);
  const redact = redactor([
    settings.secretKey,
    webhookSecret,
    servers.PAYLOAD_SECRET ?? "",
  ]);
  const listenerLog: string[] = [];
  const proofLog: string[] = [];
  const interrupts = d.interrupts();
  const listener = startListener(
    d.spawn,
    settings.secretKey,
    redact,
    listenerLog,
    d.readyTimeoutMs,
  );
  let code = 1;
  let failure: string | null = null;
  try {
    const before = await Promise.race([
      listener.ready.then(() => null),
      interrupts.wait(),
    ]);
    if (before) return 130;
    await d.waitForQuiet(interrupts.wait());
    if (interrupts.signal()) return 130;
    const proof = startProof(
      d.spawn,
      argv,
      {
        ...servers,
        ...stackEnvironment(stack),
      },
      redact,
      proofLog,
      evidence,
    );
    const outcome = await Promise.race([
      proof.done.then((exit) => ({ exit })),
      listener.exited.then((stopped) => ({ stopped })),
      interrupts.wait().then((signal) => ({ signal })),
    ]);
    if (!("exit" in outcome)) {
      proof.stop();
      await proof.done;
    }
    if ("stopped" in outcome)
      throw new Error(
        `the Stripe CLI listener stopped during the run (${outcome.stopped}): no event after that reached Core, so the run proves nothing`,
      );
    if ("signal" in outcome) return 130;
    code = outcome.exit;
    const readback: Record<string, IntentReadback[]> = {};
    for (const [name, account] of Object.entries(settings.accounts))
      readback[name] = await paymentIntentsSince(get, account, since);
    writeFileSync(
      path.join(evidence, "stripe-readback.json"),
      redact(JSON.stringify(readback, null, 2)),
    );
    const problems = compareReadbacks(
      readDbReadback(evidence),
      readback,
      settings.accounts,
    );
    writeFileSync(
      path.join(evidence, "readback-comparison.json"),
      redact(JSON.stringify({ problems }, null, 2)),
    );
    if (problems.length > 0) {
      failure = `Core's database and Stripe disagree: ${problems.join("; ")}`;
      process.stderr.write(`[giving-proof] ${redact(failure)}\n`);
      return code === 0 ? 1 : code;
    }
    return interrupts.signal() ? 130 : code;
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    listener.stop();
    interrupts.release();
    writeFileSync(
      path.join(evidence, "stripe-listen.log"),
      listenerLog.join(""),
    );
    writeFileSync(path.join(evidence, "playwright.log"), proofLog.join(""));
    writeFileSync(
      path.join(evidence, "manifest.json"),
      redact(
        JSON.stringify(
          {
            startedAt: startedAt.toISOString(),
            finishedAt: new Date().toISOString(),
            playwrightExit: code,
            interrupted: interrupts.signal(),
            failure,
            accounts: settings.accounts,
            donorPort: GUEST_GIVING_PORTS.donor,
            adminPort: GUEST_GIVING_PORTS.admin,
            unfinished: UNFINISHED_CASES,
          },
          null,
          2,
        ),
      ),
    );
  }
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(
        `[giving-proof] ${redactor([process.env.STRIPE_SECRET_KEY ?? ""])(
          error instanceof Error ? error.message : String(error),
        )}\n`,
      );
      process.exit(1);
    },
  );
}
