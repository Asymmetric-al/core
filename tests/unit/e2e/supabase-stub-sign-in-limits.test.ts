import { allowUnitLoopback } from "../../setup/unit-network.mjs";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const STUB = fileURLToPath(
  new URL("../../e2e/fixtures/supabase-stub.mjs", import.meta.url),
);

const SERVICE_KEY = "stub-service-role-key";
const QUARTER_HOUR_MS = 15 * 60_000;

const KEY = { account: "someone@example.test", address: "198.51.100.7" };

let stub: ChildProcess | undefined;
let base = "";

beforeAll(async () => {
  const child = spawn(process.execPath, [STUB], {
    env: { ...process.env, SUPABASE_STUB_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });

  stub = child;
  base = await new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      const address = /listening on (http:\S+)/.exec(String(chunk))?.[1];

      if (address !== undefined) {
        resolve(address);
      }
    });
    child.once("exit", (code) => reject(new Error(`stub exited ${code}`)));
  });
});

beforeEach(() => {
  allowUnitLoopback(base);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

afterAll(async () => {
  if (stub && stub.exitCode === null) {
    stub.kill("SIGTERM");
    await once(stub, "exit");
  }
});

async function limitsWith(serviceKey: string) {
  vi.stubEnv("SKIP_ENV_VALIDATION", "1");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", base);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", serviceKey);
  vi.resetModules();

  return await import("../../../packages/api/src/identity/sign-in-limits");
}

interface SignInLimitArguments {
  p_account?: string;
  p_address?: string;
  p_window?: string;
  p_outcome?: string;
}

async function call(
  name: string,
  body: SignInLimitArguments,
  bearer = SERVICE_KEY,
) {
  const response = await fetch(`${base}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });

  const text = await response.text();
  const reply: unknown = text === "" ? null : JSON.parse(text);

  return { status: response.status, body: reply };
}

describe("the Supabase stub answers Core's sign-in limits as the database does (FR-105)", () => {
  it("reserves an attempt in the current quarter hour, and settles it whatever the provider answered", async () => {
    const limits = await limitsWith(SERVICE_KEY);
    const before = Date.now();
    const reservation = await limits.takeSignInAttempt(KEY);
    const after = Date.now();

    assert.isNotNull(reservation);
    expect(reservation).toMatchObject(KEY);

    const window = Date.parse(reservation.window);
    expect(window % QUARTER_HOUR_MS).toBe(0);
    expect(window).toBeGreaterThan(before - QUARTER_HOUR_MS);
    expect(window).toBeLessThanOrEqual(after);

    for (const outcome of ["accepted", "refused", "provider_failed"] as const) {
      await expect(
        limits.settleSignInAttempt(reservation, outcome),
      ).resolves.toBeUndefined();
    }
  });

  it("clears an account's count after a recovery, and trims the ended windows", async () => {
    const limits = await limitsWith(SERVICE_KEY);

    await expect(
      limits.clearSignInAccount(KEY.account),
    ).resolves.toBeUndefined();
    await expect(limits.trimSignInWindows()).resolves.toBe(0);
    await expect(call("trim_sign_in_windows", {})).resolves.toEqual({
      status: 200,
      body: 0,
    });
  });

  it("answers only the service role, as the functions' grants do", async () => {
    const limits = await limitsWith("another-key");

    await expect(limits.takeSignInAttempt(KEY)).rejects.toThrow(
      limits.SignInLimitsUnavailableError,
    );

    for (const name of [
      "reserve_sign_in_attempt",
      "settle_sign_in_attempt",
      "clear_sign_in_account",
      "trim_sign_in_windows",
    ]) {
      await expect(
        call(
          name,
          { p_account: KEY.account, p_address: KEY.address },
          "stub-anon-key",
        ),
        name,
      ).resolves.toEqual({
        status: 401,
        body: {
          code: "42501",
          message: `permission denied for function ${name}`,
        },
      });
    }
  });

  it.each([
    ["reserve_sign_in_attempt", { p_account: " ", p_address: KEY.address }],
    ["reserve_sign_in_attempt", { p_account: KEY.account }],
    ["reserve_sign_in_attempt", { p_account: KEY.account, p_address: " " }],
    ["settle_sign_in_attempt", { p_account: KEY.account }],
    [
      "settle_sign_in_attempt",
      {
        p_account: KEY.account,
        p_address: KEY.address,
        p_window: "2026-12-22T00:00:00+00:00",
        p_outcome: "forgotten",
      },
    ],
    [
      "settle_sign_in_attempt",
      {
        p_account: KEY.account,
        p_address: KEY.address,
        p_outcome: "accepted",
      },
    ],
    ["clear_sign_in_account", { p_account: "" }],
  ])("refuses %s with %j, as the function does", async (name, body) => {
    await expect(call(name, body)).resolves.toMatchObject({
      status: 400,
      body: { code: "22023" },
    });
  });
});
