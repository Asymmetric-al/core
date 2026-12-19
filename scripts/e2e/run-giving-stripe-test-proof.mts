import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { z } from "zod";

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
} from "./run-n2-on-proof.mts";
import type { StackValues } from "./run-n2-on-proof.mts";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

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

const ACCOUNT_ID = /^acct_[A-Za-z0-9]+$/;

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

function accountIdFrom(env: NodeJS.ProcessEnv, name: AccountName): string {
  const variable = ACCOUNT_VARIABLES[name];
  const value = (env[variable] ?? "").trim();

  if (!ACCOUNT_ID.test(value)) {
    throw new Error(
      `${variable} must name the TEST connected account ${name} (acct_...)`,
    );
  }

  return value;
}

export function readProofSettings(env: NodeJS.ProcessEnv): ProofSettings {
  if (env[PROOF_FLAG] !== "1") {
    throw new Error(
      `${PROOF_FLAG}=1 is required: this proof calls Stripe's TEST API and runs only when asked`,
    );
  }

  const secretKey = assertStripeTestModeKey(env.STRIPE_SECRET_KEY ?? "");
  const publishableKey = (env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? "").trim();

  if (publishableKey.startsWith("pk_live_")) {
    throw new StripeLiveModeRefusedError();
  }

  if (!publishableKey.startsWith("pk_test_")) {
    throw new Error(
      "NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY must be a Stripe test publishable key (pk_test_)",
    );
  }

  const accounts = {
    A1: accountIdFrom(env, "A1"),
    A2: accountIdFrom(env, "A2"),
    B1: accountIdFrom(env, "B1"),
  };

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

    for (const value of values) {
      out = out.split(value).join("[redacted]");
    }

    for (const pattern of SECRET_PATTERNS) {
      out = out.replace(pattern, "[redacted]");
    }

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

function errorCode(error: unknown): string | undefined {
  const failure: NodeJS.ErrnoException | undefined =
    error instanceof Error ? error : undefined;

  return failure?.code;
}

const EVIDENCE_TRIES = 100;

export function createEvidenceDir(root: string, at: Date): string {
  const base = evidencePath(root, at);
  mkdirSync(path.dirname(base), { recursive: true });

  for (let n = 1; n <= EVIDENCE_TRIES; n += 1) {
    const dir = n === 1 ? base : `${base}-${n}`;

    try {
      mkdirSync(dir);
    } catch (error) {
      if (errorCode(error) === "EEXIST") {
        continue;
      }

      throw error;
    }

    mkdirSync(path.join(dir, "screenshots"));

    return dir;
  }

  throw new Error(
    `${EVIDENCE_TRIES} proof runs already wrote under ${base}: remove the old folders and run again`,
  );
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export type StripeAnswer =
  | string
  | number
  | boolean
  | null
  | StripeAnswer[]
  | { [key: string]: StripeAnswer };

export type StripeGet = (
  path: string,
  account?: string,
) => Promise<StripeAnswer>;

const KEYED_BY_THE_ANSWER = "metadata";

function fieldOf(at: readonly PropertyKey[], whole: string): string {
  const cut = at.indexOf(KEYED_BY_THE_ANSWER);
  const kept = cut === -1 ? at : at.slice(0, cut + 1);

  return kept.map(String).join(".") || whole;
}

function parseProofValue<T>(
  schema: z.ZodType<T>,
  value: unknown,
  what: string,
  whole: string,
): T {
  const parsed = schema.safeParse(value);

  if (parsed.success) {
    return parsed.data;
  }

  const fields = new Set(
    parsed.error.issues.map((issue) => fieldOf(issue.path, whole)),
  );

  throw new Error(
    `${what} is not the shape the proof reads (${[...fields].join(", ")})`,
  );
}

export function parseStripeAnswer<T>(
  schema: z.ZodType<T>,
  answer: unknown,
  call: string,
): T {
  return parseProofValue(
    schema,
    answer,
    `Stripe's answer to ${call}`,
    "the whole answer",
  );
}

export function readProofFile<T>(
  file: string,
  schema: z.ZodType<T>,
  name: string,
): T | null {
  if (!existsSync(file)) {
    return null;
  }

  let text: string;

  try {
    text = readFileSync(file, "utf-8");
  } catch (error) {
    throw new Error(
      `${name} is there but cannot be read (${errorCode(error) ?? "no error code"})`,
      { cause: error },
    );
  }

  let value: unknown;

  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${name} is not JSON, so the proof cannot read it`);
  }

  return parseProofValue(schema, value, name, "the whole file");
}

const STRIPE_ERROR_CODE = /^[a-z0-9_]{1,100}$/;

const PAYMENT_INTENT_ID = /^pi_[A-Za-z0-9]{1,250}$/;

const StripeErrorAnswer = z.object({
  error: z.object({ code: z.string().regex(STRIPE_ERROR_CODE) }),
});

const AccountAnswer = z.object({ livemode: z.boolean() });

const KeyAccountAnswer = z.object({ id: z.string().regex(ACCOUNT_ID) });

const IntentAnswer = z.object({
  id: z.string().regex(PAYMENT_INTENT_ID),
  livemode: z.literal(false),
  payment_method_types: z.array(z.string()),
  amount: z.number().int().optional(),
  currency: z.string().optional(),
  status: z.string().optional(),
  customer: z.string().nullable().optional(),
  metadata: z.record(z.string(), z.string()).optional(),
});

const IntentLivemode = z.object({
  id: z.string().regex(PAYMENT_INTENT_ID).optional().catch(undefined),
  livemode: z.unknown(),
});

const IntentLivemodes = z.object({
  data: z.array(IntentLivemode),
});

const IntentPageAnswer = z.object({
  data: z.array(IntentAnswer),
  has_more: z.boolean(),
});

const JsonAnswer = z.json();

export function stripeGetter(fetchImpl: Fetch, secretKey: string): StripeGet {
  return async (pathname, account) => {
    const headers = new Headers({
      authorization: `Bearer ${secretKey}`,
      "stripe-version": STRIPE_API_VERSION,
    });

    if (account) {
      headers.set("stripe-account", account);
    }

    const response = await fetchImpl(`https://api.stripe.com${pathname}`, {
      method: "GET",
      headers,
    });

    if (!response.ok) {
      const body = StripeErrorAnswer.safeParse(
        await response.json().catch(() => null),
      );

      const code = body.success ? body.data.error.code : undefined;
      throw Object.assign(
        new Error(
          `Stripe answered ${response.status}${code ? ` (${code})` : ""} for ${pathname}`,
        ),
        { code },
      );
    }

    try {
      return JsonAnswer.parse(await response.json());
    } catch {
      throw new Error(
        `Stripe's answer to GET ${pathname}${account ? ` on ${account}` : ""} is not JSON, so the proof cannot read it`,
      );
    }
  };
}

const NOT_YET_READABLE = "account_not_yet_compatible_with_v2";

async function readAccount(
  get: StripeGet,
  name: string,
  id: string,
  waitMs: number,
  retryMs: number,
): Promise<z.infer<typeof AccountAnswer>> {
  const until = Date.now() + waitMs;
  const at = `/v2/core/accounts/${id}`;

  for (;;) {
    try {
      return parseStripeAnswer(AccountAnswer, await get(at), `GET ${at}`);
    } catch (error) {
      if (errorCode(error) !== NOT_YET_READABLE) {
        throw error;
      }

      if (Date.now() >= until) {
        throw new Error(
          `${name} (${id}) cannot yet be read through Stripe's accounts API (${NOT_YET_READABLE}): a new TEST account becomes readable some minutes after it is made, and the run waited ${Math.round(waitMs / 60_000)} minutes (GIVING_PROOF_ACCOUNT_WAIT_MINUTES); run it again later`,
          { cause: error },
        );
      }

      await new Promise((resolve) => {
        setTimeout(resolve, Math.min(retryMs, Math.max(0, until - Date.now())));
      });
    }
  }
}

export async function verifyTestAccounts(
  get: StripeGet,
  accounts: Record<AccountName, string>,
  wait: { waitMs?: number; retryMs?: number } = {},
): Promise<void> {
  for (const [name, id] of Object.entries(accounts)) {
    const account = await readAccount(
      get,
      name,
      id,
      wait.waitMs ?? 0,
      wait.retryMs ?? 30_000,
    );

    if (account.livemode) {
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

const INTENT_PAGES = 20;

function refuseLiveIntents(
  data: readonly z.infer<typeof IntentLivemode>[],
  account: string,
): void {
  for (const intent of data) {
    if (intent.livemode !== false) {
      throw new Error(
        intent.id === undefined
          ? `a PaymentIntent on ${account} whose id is not of Stripe's shape: livemode is not false`
          : `${intent.id} on ${account}: livemode is not false`,
      );
    }
  }
}

export async function paymentIntentsSince(
  get: StripeGet,
  account: string,
  since: number,
): Promise<IntentReadback[]> {
  const call = `GET /v1/payment_intents on ${account}`;
  const read: IntentReadback[] = [];
  let after: string | null = null;

  for (let page = 0; page < INTENT_PAGES; page += 1) {
    const query = new URLSearchParams({
      "created[gte]": String(since),
      limit: "100",
    });

    if (after) {
      query.set("starting_after", after);
    }

    const answer = await get(
      `/v1/payment_intents?${query.toString()}`,
      account,
    );

    refuseLiveIntents(
      parseStripeAnswer(IntentLivemodes, answer, call).data,
      account,
    );

    const { data, has_more: more } = parseStripeAnswer(
      IntentPageAnswer,
      answer,
      call,
    );

    read.push(...data);

    if (!more) {
      return read;
    }

    const last = data.at(-1)?.id;

    if (last === undefined) {
      throw new Error(
        `Stripe answered has_more for ${account} but named no PaymentIntent to read on from`,
      );
    }

    after = last;
  }

  throw new Error(
    `${account} has more than ${INTENT_PAGES * 100} PaymentIntents since the run began: the read stops rather than answer part of them`,
  );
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
    PAYLOAD_DATABASE_URI: stack.dbUrl,
  };
}

export type StatusRun = (
  command: string,
  args: readonly string[],
) => { stdout?: string | null };

const runStatus: StatusRun = (command, args) =>
  spawnSync(command, [...args], {
    cwd: REPO_ROOT,
    encoding: "utf-8",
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

export type CliRun = (
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) => { status: number | null; stdout?: string | null; error?: Error };

const runCli: CliRun = (command, args, env) =>
  spawnSync(command, [...args], {
    cwd: REPO_ROOT,
    encoding: "utf-8",
    env,
    shell: false,
  });

const CLI_MISSING =
  "the Stripe CLI (stripe) is not on PATH: install it, or put it on PATH, and run again; the run hands it the key itself";

const missing = (error: unknown) => errorCode(error) === "ENOENT";

export function cliAccount(secretKey: string, run: CliRun = runCli): string {
  const answered = run("stripe", ["get", "/v1/account"], {
    ...process.env,
    STRIPE_API_KEY: secretKey,
  });

  if (missing(answered.error)) {
    throw new Error(CLI_MISSING);
  }

  let printed: unknown;

  try {
    printed = JSON.parse(answered.stdout ?? "");
  } catch {
    printed = undefined;
  }

  const account = KeyAccountAnswer.safeParse(printed);

  if (answered.status !== 0 || !account.success) {
    throw new Error(
      `the Stripe CLI on PATH did not say which account it answers for (exit ${String(answered.status)})`,
    );
  }

  return account.data.id;
}

export function signingSecret(secretKey: string, run: CliRun = runCli): string {
  const printed = run("stripe", ["listen", "--print-secret"], {
    ...process.env,
    STRIPE_API_KEY: secretKey,
  });

  if (missing(printed.error)) {
    throw new Error(CLI_MISSING);
  }

  const secret = (printed.stdout ?? "").trim();

  if (printed.status !== 0 || !/^whsec_[A-Za-z0-9]+$/.test(secret)) {
    throw new Error(
      `the Stripe CLI printed no signing secret for this key (exit ${String(printed.status)})`,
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
          socket.setTimeout(1000);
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
  seen: (line: string) => void = () => undefined,
): () => void {
  const flushes: (() => void)[] = [];

  for (const stream of [child.stdout, child.stderr]) {
    if (!stream) {
      continue;
    }

    let carry = "";

    const emit = (raw: string) => {
      const clean = redact(raw);
      sink.push(clean);

      if (echo) {
        process.stdout.write(clean);
      }

      seen(raw);
    };

    const flush = () => {
      if (!carry) {
        return;
      }

      const rest = carry;
      carry = "";
      emit(rest);
    };

    stream.setEncoding("utf-8");
    stream.on("data", (chunk: string) => {
      carry += chunk;
      let end = carry.indexOf("\n");

      while (end >= 0) {
        const line = carry.slice(0, end + 1);
        carry = carry.slice(end + 1);
        emit(line);
        end = carry.indexOf("\n");
      }
    });
    stream.on("end", flush);
    flushes.push(flush);
  }

  return () => {
    for (const flush of flushes) {
      flush();
    }
  };
}

type Listener = {
  ready: Promise<void>;
  exited: Promise<string>;
  stop: () => void;
  flush: () => void;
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

      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };
  });

  ready.catch(() => undefined);
  let gone = false;
  let markGone: (why: string) => void = () => undefined;

  const exited = new Promise<string>((resolve) => {
    markGone = (why) => {
      if (gone) {
        return;
      }

      gone = true;
      resolve(why);
    };
  });

  const flush = piped(child, redact, sink, false, (line) => {
    if (/\bReady!/.test(line)) {
      settleReady();
    }
  });

  child.on("error", (error) => {
    const why = missing(error) ? CLI_MISSING : error.message;
    markGone(`it could not start: ${why}`);
    settleReady(new Error(`the Stripe CLI listener could not start: ${why}`));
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
    flush,
    stop: () => {
      settleReady(new Error("the run stopped the Stripe CLI listener"));

      if (!gone) {
        child.kill("SIGTERM");
      }
    },
  };
}

export type ProofRun = {
  pid: number | undefined;
  done: Promise<number>;
  stop: (deadlineMs: number) => Promise<void>;
  flush: () => void;
};

export function startProof(
  spawnFn: SpawnLike,
  target: { config: string; grep: string },
  env: NodeJS.ProcessEnv,
  redact: (text: string) => string,
  sink: string[],
  evidence: string,
  rawReport: string,
): ProofRun {
  const child = spawnFn(
    process.execPath,
    [
      path.join(REPO_ROOT, "node_modules", "@playwright", "test", "cli.js"),
      "test",
      "-c",
      target.config,
      "--grep",
      target.grep,
      "--reporter=list,json",
    ],
    {
      cwd: REPO_ROOT,
      env: {
        ...env,
        GIVING_PROOF_EVIDENCE_DIR: evidence,
        PLAYWRIGHT_JSON_OUTPUT_NAME: rawReport,
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );

  const flush = piped(child, redact, sink, true);
  let closed = false;

  const done = new Promise<number>((resolve) => {
    child.on("close", (code) => {
      closed = true;
      resolve(code ?? 1);
    });
    child.on("error", () => {
      closed = true;
      resolve(1);
    });
  });

  const signal = (name: NodeJS.Signals) => {
    if (child.pid !== undefined && child.pid > 0) {
      try {
        process.kill(-child.pid, name);

        return;
      } catch {
        child.kill(name);

        return;
      }
    }

    child.kill(name);
  };

  return {
    pid: child.pid,
    done,
    flush,
    stop: async (deadlineMs) => {
      if (closed) {
        return;
      }

      signal("SIGINT");
      let timer: NodeJS.Timeout | undefined;

      const late = new Promise<"late">((resolve) => {
        timer = setTimeout(resolve, deadlineMs, "late");
      });

      const first = await Promise.race([done, late]);
      clearTimeout(timer);

      if (first === "late") {
        signal("SIGKILL");
        await done;
      }
    },
  };
}

type ProcessEntry = { pid: number; ppid: number; pgid: number };

function processTable(): ProcessEntry[] {
  if (os.platform() !== "linux") {
    return [];
  }

  const entries: ProcessEntry[] = [];

  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/.test(name)) {
      continue;
    }

    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf-8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      entries.push({
        pid: Number(name),
        ppid: Number(fields[1]),
        pgid: Number(fields[2]),
      });
    } catch {
      continue;
    }
  }

  return entries;
}

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
};

export type Sweep = {
  track: (pid: number) => void;
  stopAll: (graceMs?: number) => Promise<number[]>;
};

export function processSweep(
  table: () => ProcessEntry[] = processTable,
  intervalMs = 2000,
): Sweep {
  const seen = new Map<number, number>();
  const roots: number[] = [];
  let timer: NodeJS.Timeout | undefined;

  const snapshot = () => {
    const entries = table();
    const children = new Map<number, ProcessEntry[]>();

    for (const entry of entries) {
      if (roots.includes(entry.pid)) {
        seen.set(entry.pid, entry.pgid);
      }

      children.set(entry.ppid, [...(children.get(entry.ppid) ?? []), entry]);
    }

    const queue = [...roots, ...seen.keys()];
    const visited = new Set<number>();

    for (let pid = queue.shift(); pid !== undefined; pid = queue.shift()) {
      if (visited.has(pid)) {
        continue;
      }

      visited.add(pid);

      for (const child of children.get(pid) ?? []) {
        seen.set(child.pid, child.pgid);
        queue.push(child.pid);
      }
    }
  };

  const alive = () => [...seen.keys()].filter(isAlive);

  const settle = async (graceMs: number) => {
    const until = Date.now() + graceMs;

    while (alive().length > 0 && Date.now() < until) {
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    }
  };

  return {
    track: (pid) => {
      roots.push(pid);
      snapshot();
      timer ??= setInterval(snapshot, intervalMs);
      timer.unref();
    },
    stopAll: async (graceMs = 3000) => {
      if (timer) {
        clearInterval(timer);
      }

      timer = undefined;
      snapshot();
      const own = table().find((entry) => entry.pid === process.pid)?.pgid;

      const groups = new Set(
        [...seen.values()].filter((group) => group > 1 && group !== own),
      );

      const send = (name: NodeJS.Signals) => {
        for (const group of groups) {
          try {
            process.kill(-group, name);
          } catch {
            continue;
          }
        }

        for (const pid of alive()) {
          try {
            process.kill(pid, name);
          } catch {
            continue;
          }
        }
      };

      if (alive().length > 0) {
        send("SIGTERM");
        await settle(graceMs);
      }

      if (alive().length > 0) {
        send("SIGKILL");
        await settle(1000);
      }

      return alive();
    },
  };
}

function oneMinuteLoad(): number {
  return Number(readFileSync("/proc/loadavg", "utf-8").split(" ")[0]);
}

export async function waitForQuietOrFail(
  stopped: Promise<unknown>,
  deadlineMs: number,
  limit = 10,
  load: () => number = oneMinuteLoad,
  readable: () => boolean = () => os.platform() === "linux",
): Promise<void> {
  let late = false;
  let timer: NodeJS.Timeout | undefined;

  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      late = true;
      resolve();
    }, deadlineMs);
  });

  await waitForQuietMachine(
    limit,
    Promise.race([stopped, deadline]),
    load,
    readable,
  );
  clearTimeout(timer);

  if (late && readable() && load() >= limit) {
    throw new Error(
      `the one-minute load stayed at or above ${limit} for ${Math.round(deadlineMs / 60_000)} minutes (it is ${load().toFixed(2)}); the run started nothing: run it when the machine is quieter, or give GIVING_PROOF_QUIET_WAIT_MINUTES more minutes`,
    );
  }
}

export const LEVEL_2_CASES = [
  "C01",
  "C05",
  "C07",
  "C17",
  "C24 a declined card",
  "C24 a card that asks for a check",
  "C30",
  "C31",
] as const;

export type CaseOutcome = {
  case: string;
  title: string | null;
  results: string[];
  passed: boolean;
};

type ReportSpec = { title: string; statuses: string[] };

const ReportSpecFile = z.object({
  title: z.string(),
  tests: z.array(
    z.object({
      results: z.array(
        z.object({
          status: z.enum([
            "passed",
            "failed",
            "timedOut",
            "skipped",
            "interrupted",
          ]),
        }),
      ),
    }),
  ),
});

const ReportSuiteFile = z.object({
  specs: z.array(ReportSpecFile),
  get suites(): z.ZodOptional<z.ZodArray<typeof ReportSuiteFile>> {
    return z.array(ReportSuiteFile).optional();
  },
});

const PlaywrightReportFile = z.object({ suites: z.array(ReportSuiteFile) });

type PlaywrightReport = z.infer<typeof PlaywrightReportFile>;

type ReportSuite = z.infer<typeof ReportSuiteFile>;

function reportSpecs(report: PlaywrightReport): ReportSpec[] {
  const specs: ReportSpec[] = [];

  const walk = (suite: ReportSuite) => {
    for (const spec of suite.specs) {
      specs.push({
        title: spec.title,
        statuses: spec.tests.flatMap((test) =>
          test.results.map((result) => result.status),
        ),
      });
    }

    for (const child of suite.suites ?? []) {
      walk(child);
    }
  };

  for (const suite of report.suites) {
    walk(suite);
  }

  return specs;
}

const namedBy = (title: string, name: string) =>
  title === name || title.startsWith(`${name} `);

export type CaseResults = {
  cases: CaseOutcome[];
  problems: string[];
};

export function caseResults(report: PlaywrightReport | null): CaseResults {
  if (!report) {
    return {
      cases: LEVEL_2_CASES.map((name) => ({
        case: name,
        title: null,
        results: [],
        passed: false,
      })),
      problems: [
        "Playwright's report is missing, so the run cannot show which cases ran",
      ],
    };
  }

  const specs = reportSpecs(report).filter(
    (spec) => spec.title.includes("@level2") && spec.statuses.length > 0,
  );

  const problems: string[] = [];

  const cases = LEVEL_2_CASES.map((name) => {
    const found = specs.filter((spec) => namedBy(spec.title, name));
    const results = found.flatMap((spec) => spec.statuses);

    const passed =
      found.length === 1 && results.length === 1 && results[0] === "passed";

    if (found.length === 0) {
      problems.push(`${name} did not run`);
    } else if (found.length > 1) {
      problems.push(`${name} names ${found.length} cases`);
    } else if (results.length > 1) {
      problems.push(
        `${name} ran ${results.length} times (${results.join(", ")})`,
      );
    } else if (!passed) {
      problems.push(`${name} did not pass (${results.join(", ")})`);
    }

    return { case: name, title: found[0]?.title ?? null, results, passed };
  });

  for (const spec of specs) {
    if (!LEVEL_2_CASES.some((name) => namedBy(spec.title, name))) {
      problems.push(
        `${spec.title} ran and is not one of the eight Level 2 cases`,
      );
    }
  }

  return { cases, problems };
}

const DbReadbackRowFile = z.object({
  donation_id: z.string(),
  tenant_id: z.string(),
  status: z.string(),
  amount: z.number(),
  currency: z.string(),
  provider_account_ref: z.string().nullable(),
  livemode: z.boolean().nullable(),
  stripe_payment_intent_id: z.string().nullable(),
  paid_on: z.string().nullable(),
});

const DbReadbackFile = z.object({
  tenants: z.object({ A: z.string(), B: z.string() }),
  rows: z.array(DbReadbackRowFile),
});

export type DbReadbackRow = z.infer<typeof DbReadbackRowFile>;

export type DbReadback = z.infer<typeof DbReadbackFile>;

const readDbReadback = (evidence: string): DbReadback | null =>
  readProofFile(
    path.join(evidence, "db-readback.json"),
    DbReadbackFile,
    "db-readback.json",
  );

const ACCOUNT_NAMES = [
  "A1",
  "A2",
  "B1",
] as const satisfies readonly AccountName[];

const ACCOUNT_TENANT: Record<AccountName, "A" | "B"> = {
  A1: "A",
  A2: "A",
  B1: "B",
};

const recordedPaid = (row: DbReadbackRow) =>
  row.status === "completed" &&
  row.livemode === false &&
  row.stripe_payment_intent_id !== null &&
  row.paid_on !== null &&
  row.paid_on === row.provider_account_ref;

export function compareReadbacks(
  readback: DbReadback | null,
  stripe: Record<string, readonly IntentReadback[]>,
  accounts: Record<AccountName, string>,
): string[] {
  if (!readback) {
    return [
      "db-readback.json is missing, so the run cannot show what Core recorded",
    ];
  }

  const { rows } = readback;
  const problems: string[] = [];

  const owner = new Map<string, string>(
    ACCOUNT_NAMES.map((name) => [
      accounts[name],
      readback.tenants[ACCOUNT_TENANT[name]],
    ]),
  );

  const accountOf = new Map<string, string>(Object.entries(accounts));

  const byGift = new Map(rows.map((row) => [row.donation_id, row]));

  const intents = Object.entries(stripe).flatMap(([name, list]) =>
    list.map((intent) => ({
      intent,
      account: accountOf.get(name),
    })),
  );

  for (const row of rows) {
    if ((row.status === "completed" || row.paid_on) && !recordedPaid(row)) {
      problems.push(
        `gift ${row.donation_id} is ${row.status}, recorded on ${String(row.provider_account_ref)}, its success observed on ${row.paid_on ?? "no account"}`,
      );
    }

    if (!recordedPaid(row)) {
      continue;
    }

    const account = String(row.provider_account_ref);

    if (owner.get(account) !== row.tenant_id) {
      problems.push(
        `gift ${row.donation_id} is recorded in another organization than the one that owns ${account}`,
      );
    }

    const found = intents.find(
      ({ intent }) => intent.id === row.stripe_payment_intent_id,
    );

    if (
      !found ||
      found.intent.status !== "succeeded" ||
      found.account !== row.provider_account_ref
    ) {
      problems.push(
        `gift ${row.donation_id} is recorded as paid by ${String(row.stripe_payment_intent_id)} on ${account}, which Stripe does not show succeeded on that account`,
      );
      continue;
    }

    const charged = `${String(found.intent.amount)} ${String(found.intent.currency).toLowerCase()}`;
    const recorded = `${String(row.amount)} ${row.currency.toLowerCase()}`;

    if (charged !== recorded) {
      problems.push(
        `gift ${row.donation_id} is recorded for ${recorded}, and Stripe charged ${charged}`,
      );
    }
  }

  for (const { intent, account } of intents) {
    const gift = intent.metadata?.asym_intake;

    if (!gift || intent.status !== "succeeded") {
      continue;
    }

    const row = byGift.get(gift);

    if (!row) {
      continue;
    }

    if (
      !recordedPaid(row) ||
      row.stripe_payment_intent_id !== intent.id ||
      row.provider_account_ref !== account
    ) {
      problems.push(
        `${intent.id} succeeded on ${String(account)}, and Core has not recorded gift ${gift} as paid by it on that account`,
      );
    }
  }

  const onB1 = stripe.B1 ?? [];

  if (onB1.length > 0) {
    problems.push(
      `B1 (${accounts.B1}) has ${onB1.length} PaymentIntent${onB1.length === 1 ? "" : "s"} created since the run began; nothing of this run may reach the other organization`,
    );
  }

  if (!rows.some(recordedPaid)) {
    problems.push("Core recorded no gift as paid");
  }

  return problems;
}

export function redactEvidence(dir: string, redact: (text: string) => string) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);

    if (entry.isSymbolicLink()) {
      continue;
    }

    if (entry.isDirectory()) {
      redactEvidence(file, redact);
    } else if (entry.isFile() && !entry.name.endsWith(".png")) {
      writeFileSync(file, redact(readFileSync(file, "utf-8")));
    }
  }
}

export type Interrupts = {
  signal: () => NodeJS.Signals | null;
  wait: () => Promise<NodeJS.Signals>;
  release: () => void;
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
  }) => void;
  portAnswering: (port: number) => Promise<boolean>;
  waitForQuiet: (
    stopped: Promise<unknown>,
    deadlineMs: number,
  ) => Promise<void>;
  interrupts: () => Interrupts;
  sweep: () => Sweep;
  cliAccount: (secretKey: string) => string;
  accountWaitMs?: number;
  accountRetryMs: number;
  readyTimeoutMs: number;
  stopDeadlineMs: number;
  evidenceRoot: string;
};

const DEFAULT_DEPS: ProofDeps = {
  fetch: (url, init) => fetch(url, init),
  spawn: spawnChild,
  readStack: (env) => readStack(env),
  signingSecret: (secretKey) => signingSecret(secretKey),
  requireDisposable: (options) => {
    requireDisposableDatabase(options);
  },
  portAnswering: (port) => portAnswering(port),
  waitForQuiet: (stopped, deadlineMs) =>
    waitForQuietOrFail(stopped, deadlineMs),
  interrupts: holdInterrupts,
  sweep: () => processSweep(),
  cliAccount: (secretKey) => cliAccount(secretKey),
  accountRetryMs: 30_000,
  readyTimeoutMs: 120_000,
  stopDeadlineMs: 120_000,
  evidenceRoot: REPO_ROOT,
};

type ProofState = {
  listener: Listener | null;
  interrupts: Interrupts | null;
  proof: ProofRun | null;
  code: number;
  failure: string | null;
  cases: CaseOutcome[];
};

const PROOF_PORTS = () => [GUEST_GIVING_PORTS.donor, GUEST_GIVING_PORTS.admin];

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
  deps: Partial<ProofDeps> = {},
): Promise<number> {
  if (argv.length > 0) {
    throw new Error(
      `the Level 2 proof takes no arguments: it runs each of its ${LEVEL_2_CASES.length} cases once (it was given: ${argv.join(" ")})`,
    );
  }

  const settings = readProofSettings(env);
  const d: ProofDeps = { ...DEFAULT_DEPS, ...deps };

  for (const port of PROOF_PORTS()) {
    if (await d.portAnswering(port)) {
      throw new Error(
        `port ${port} already answers: the Level 2 proof builds and starts its own servers and drives no other; stop what serves port ${port} (a Level 1 run or an older proof) and run it again`,
      );
    }
  }

  const startedAt = new Date();
  const since = Math.floor(startedAt.getTime() / 1000) - 60;
  const evidence = createEvidenceDir(d.evidenceRoot, startedAt);
  const rawDir = mkdtempSync(path.join(os.tmpdir(), "giving-proof-report-"));
  const rawReport = path.join(rawDir, "playwright.json");

  const quietMs =
    Number(env.GIVING_PROOF_QUIET_WAIT_MINUTES?.trim() || 30) * 60_000;

  const secrets = [settings.secretKey];
  const redact = (text: string) => redactor(secrets)(text);
  const listenerLog: string[] = [];
  const proofLog: string[] = [];
  const sweep = d.sweep();

  const state: ProofState = {
    listener: null,
    interrupts: null,
    proof: null,
    code: 1,
    failure: null,
    cases: [],
  };

  const run = async (): Promise<number> => {
    const get = stripeGetter(d.fetch, settings.secretKey);
    await verifyTestAccounts(get, settings.accounts, {
      waitMs:
        d.accountWaitMs ??
        Number(env.GIVING_PROOF_ACCOUNT_WAIT_MINUTES?.trim() || 10) * 60_000,
      retryMs: d.accountRetryMs,
    });

    const own = parseStripeAnswer(
      KeyAccountAnswer,
      await get("/v1/account"),
      "GET /v1/account",
    ).id;

    const heard = d.cliAccount(settings.secretKey);

    if (heard !== own) {
      throw new Error(
        `the Stripe CLI on PATH answers for ${heard}, not for ${own}, the account of the key this run was given: put the Stripe CLI itself first on PATH, not a wrapper that changes its key, and run again`,
      );
    }

    const stack = d.readStack(env);
    const ambient = env.PAYLOAD_DATABASE_URI?.trim();

    if (ambient && ambient !== stack.dbUrl) {
      throw new Error(
        "PAYLOAD_DATABASE_URI names another database than the local stack's: unset it; at Level 2 every server uses the stack's database, the one the disposable check approved",
      );
    }

    d.requireDisposable({
      databaseUrl: stack.dbUrl,
      action: "write the giving proof's fixture",
      psqlBin: env.PSQL_BIN?.trim() || "psql",
    });
    const webhookSecret = d.signingSecret(settings.secretKey);
    const servers = serverEnvironment(settings, webhookSecret, env);
    secrets.push(webhookSecret, servers.PAYLOAD_SECRET ?? "");
    const interrupts = d.interrupts();
    state.interrupts = interrupts;

    const listener = startListener(
      d.spawn,
      settings.secretKey,
      redact,
      listenerLog,
      d.readyTimeoutMs,
    );

    state.listener = listener;

    const before = await Promise.race([
      listener.ready.then(() => null),
      interrupts.wait(),
    ]);

    if (before) {
      return 130;
    }

    await d.waitForQuiet(interrupts.wait(), quietMs);

    if (interrupts.signal()) {
      return 130;
    }

    const proof = startProof(
      d.spawn,
      { config: PROOF_CONFIG, grep: "@level2" },
      { ...servers, ...stackEnvironment(stack) },
      redact,
      proofLog,
      evidence,
      rawReport,
    );

    state.proof = proof;

    if (proof.pid !== undefined && proof.pid > 0) {
      sweep.track(proof.pid);
    }

    const outcome = await Promise.race([
      proof.done.then((exit) => ({ exit })),
      listener.exited.then((stopped) => ({ stopped })),
      interrupts.wait().then((signal) => ({ signal })),
    ]);

    if (!("exit" in outcome)) {
      await proof.stop(d.stopDeadlineMs);
    }

    if ("stopped" in outcome) {
      throw new Error(
        `the Stripe CLI listener stopped during the run (${outcome.stopped}): no event after that reached Core, so the run proves nothing`,
      );
    }

    if ("signal" in outcome) {
      return 130;
    }

    state.code = outcome.exit;

    const ran = caseResults(
      readProofFile(
        rawReport,
        PlaywrightReportFile,
        "Playwright's JSON report",
      ),
    );

    state.cases = ran.cases;
    const readback: Record<string, IntentReadback[]> = {};

    for (const [name, account] of Object.entries(settings.accounts)) {
      readback[name] = await paymentIntentsSince(get, account, since);
    }

    writeFileSync(
      path.join(evidence, "stripe-readback.json"),
      redact(JSON.stringify(readback, null, 2)),
    );

    const problems = [
      ...ran.problems,
      ...compareReadbacks(
        readDbReadback(evidence),
        readback,
        settings.accounts,
      ),
    ];

    writeFileSync(
      path.join(evidence, "readback-comparison.json"),
      redact(JSON.stringify({ problems }, null, 2)),
    );

    if (problems.length > 0) {
      state.failure = `the proof does not hold: ${problems.join("; ")}`;

      return state.code === 0 ? 1 : state.code;
    }

    return interrupts.signal() ? 130 : state.code;
  };

  let result: number | Error;

  try {
    result = await run();
  } catch (error) {
    result = error instanceof Error ? error : new Error(String(error));
    state.failure = result.message;
  }

  state.listener?.stop();
  await state.proof?.stop(d.stopDeadlineMs);
  const processesAlive = await sweep.stopAll();
  const portsAnswering: number[] = [];

  for (const port of PROOF_PORTS()) {
    if (await d.portAnswering(port)) {
      portsAnswering.push(port);
    }
  }

  const left = [
    ...portsAnswering.map((port) => `port ${port} still answers after the run`),
    ...(processesAlive.length > 0
      ? [`processes ${processesAlive.join(", ")} of the run are still alive`]
      : []),
  ];

  if (left.length > 0) {
    state.failure = [state.failure, ...left].filter(Boolean).join("; ");

    if (!(result instanceof Error)) {
      result = result === 0 ? 1 : result;
    }
  }

  state.interrupts?.release();
  state.listener?.flush();
  state.proof?.flush();

  if (state.failure) {
    process.stderr.write(`[giving-proof] ${redact(state.failure)}\n`);
  }

  writeFileSync(path.join(evidence, "stripe-listen.log"), listenerLog.join(""));
  writeFileSync(path.join(evidence, "playwright.log"), proofLog.join(""));

  if (existsSync(rawReport)) {
    writeFileSync(
      path.join(evidence, "playwright.json"),
      readFileSync(rawReport, "utf-8"),
    );
  }

  rmSync(rawDir, { recursive: true, force: true });
  writeFileSync(
    path.join(evidence, "manifest.json"),
    JSON.stringify(
      {
        startedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        playwrightExit: state.code,
        interrupted: state.interrupts?.signal() ?? null,
        failure: state.failure,
        cases: state.cases.length > 0 ? state.cases : caseResults(null).cases,
        teardown: { portsAnswering, processesAlive },
        accounts: settings.accounts,
        donorPort: GUEST_GIVING_PORTS.donor,
        adminPort: GUEST_GIVING_PORTS.admin,
        unfinished: UNFINISHED_CASES,
      },
      null,
      2,
    ),
  );
  redactEvidence(evidence, redact);

  if (result instanceof Error) {
    throw result;
  }

  return result;
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exit(await main());
  } catch (error) {
    process.stderr.write(
      `[giving-proof] ${redactor([process.env.STRIPE_SECRET_KEY ?? ""])(
        error instanceof Error ? error.message : String(error),
      )}\n`,
    );
    process.exit(1);
  }
}
