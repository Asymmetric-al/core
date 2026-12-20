import { z } from "zod";
import { spawnSync } from "node:child_process";
import { createCipheriv, createHash, randomBytes } from "node:crypto";

import { afterEach, assert, describe, expect, it } from "vitest";

import {
  decryptResendApiKey,
  encryptResendApiKey,
  isUnderCurrentResendKey,
} from "../../../../../packages/api/src/email/crypto";
import { reencryptStoredTenantEmailKeys } from "../../../../../packages/api/src/email/key-rotation";
import type { StoredTenantEmailKeys } from "../../../../../packages/api/src/email/key-rotation";
import { runReencryption } from "../../../../../scripts/email/reencrypt-tenant-email-keys";

type Config = { current: string; previous?: string };

function lastReport(lines: string[]) {
  const line = lines.at(-1);
  assert.isDefined(line);

  return z.record(z.string(), z.json()).parse(JSON.parse(line));
}

const newKey = () => randomBytes(32).toString("base64url");
const newApiKey = () => `re_${randomBytes(12).toString("hex")}`;

function hold(config: Config): () => void {
  const current = process.env.RESEND_ENCRYPTION_KEY;
  const previous = process.env.RESEND_ENCRYPTION_KEY_PREVIOUS;
  process.env.RESEND_ENCRYPTION_KEY = config.current;
  process.env.RESEND_ENCRYPTION_KEY_PREVIOUS = config.previous ?? "";

  return () => {
    if (current === undefined) {
      delete process.env.RESEND_ENCRYPTION_KEY;
    } else {
      process.env.RESEND_ENCRYPTION_KEY = current;
    }

    if (previous === undefined) {
      delete process.env.RESEND_ENCRYPTION_KEY_PREVIOUS;
    } else {
      process.env.RESEND_ENCRYPTION_KEY_PREVIOUS = previous;
    }
  };
}

function as<T>(config: Config, fn: () => T): T {
  const restore = hold(config);

  try {
    return fn();
  } finally {
    restore();
  }
}

async function asAsync<T>(config: Config, fn: () => Promise<T>): Promise<T> {
  const restore = hold(config);

  try {
    return await fn();
  } finally {
    restore();
  }
}

function v1Value(secret: string, plain: string): string {
  const key = createHash("sha256").update(secret).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);

  const payload = Buffer.concat([
    cipher.update(plain, "utf-8"),
    cipher.final(),
  ]);

  return [
    "v1",
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    payload.toString("base64url"),
  ].join(":");
}

class Table implements StoredTenantEmailKeys {
  readonly rows = new Map<string, string>();
  readonly saved = new Map<string, string>();
  saves = 0;
  beforeReplace: ((tenantId: string) => void) | null = null;
  afterReplace: (() => void) | null = null;

  save(config: Config, tenantId: string, plain = newApiKey()) {
    this.rows.set(
      tenantId,
      as(config, () => encryptResendApiKey(plain)),
    );
    this.saved.set(tenantId, plain);
    this.saves += 1;
  }

  saveOld(secret: string, tenantId: string) {
    const plain = newApiKey();
    this.rows.set(tenantId, v1Value(secret, plain));
    this.saved.set(tenantId, plain);
  }

  async list(afterTenantId: string | null, limit: number) {
    return [...this.rows.entries()]
      .filter(
        ([tenantId]) => afterTenantId === null || tenantId > afterTenantId,
      )
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(0, limit)
      .map(([tenantId, encryptedApiKey]) => ({ tenantId, encryptedApiKey }));
  }

  async replace(tenantId: string, expected: string, next: string) {
    this.beforeReplace?.(tenantId);
    const replaced = this.rows.get(tenantId) === expected;

    if (replaced) {
      this.rows.set(tenantId, next);
    }

    this.afterReplace?.();

    return replaced;
  }
}

function unreadable(table: Table, deployments: Config[]): string[] {
  const problems: string[] = [];

  for (const [tenantId, stored] of table.rows) {
    deployments.forEach((config, index) => {
      let read: string | null = null;

      try {
        read = as(config, () => decryptResendApiKey(stored));
      } catch {
        read = null;
      }

      if (read !== table.saved.get(tenantId)) {
        problems.push(`${tenantId} unreadable by deployment ${index}`);
      }
    });
  }

  return problems;
}

const TENANTS = ["tenant-a", "tenant-b", "tenant-c", "tenant-d", "tenant-e"];

const LOCAL_DATABASE = "http://127.0.0.1:54321";
const LOCAL_HOST_LINE = "Database host: 127.0.0.1";
const WRITE_LOCAL = ["--write", "--project-ref", "local"];
const PROJECT_REF = "abcdefghijklmnopqrst";
const OTHER_PROJECT_REF = "tsrqponmlkjihgfedcba";
const HOSTED_DATABASE = `https://${PROJECT_REF}.supabase.co`;
const HOSTED_HOST_LINE = `Database host: ${PROJECT_REF}.supabase.co`;

const NO_REF =
  "Re-encryption stopped before any read: --write needs --project-ref <ref>.";

const OTHER_HOST =
  "Re-encryption stopped before any read: the database host is not the one --project-ref names.";

const USAGE =
  "Re-encryption stopped before any read: run with no argument to scan, or with --write --project-ref <ref> to write.";

const NO_ADDRESS =
  "Re-encryption stopped before any read: NEXT_PUBLIC_SUPABASE_URL is missing or is not an address.";

function rollout(
  table: Table,
  deployments: Config[],
  to: Config,
  checks: string[][],
  stopAfter = deployments.length,
) {
  const saveFromEach = () =>
    deployments.forEach((config) => {
      const tenant = TENANTS[table.saves % TENANTS.length];
      assert.isDefined(tenant);
      table.save(config, tenant);
    });

  saveFromEach();
  checks.push(unreadable(table, deployments));

  for (let index = 0; index < stopAfter; index += 1) {
    deployments[index] = to;
    saveFromEach();
    checks.push(unreadable(table, deployments));
  }
}

async function reencryptUntilSettled(table: Table, config: Config) {
  const reports = [];

  for (let run = 0; run < 5; run += 1) {
    const report = await asAsync(config, () =>
      reencryptStoredTenantEmailKeys(table, { pageSize: 2, write: true }),
    );

    reports.push(report);

    if (report.changed === 0 && report.conflicted === 0) {
      break;
    }
  }

  return reports;
}

function documentedSteps() {
  const k1 = newKey();
  const k2 = newKey();

  return {
    before: { current: k1 },
    stage: { current: k1, previous: k2 },
    swap: { current: k2, previous: k1 },
    after: { current: k2 },
  };
}

describe("issue 2760: tenant email keys read with a current and a previous key", () => {
  afterEach(() => {
    delete process.env.RESEND_ENCRYPTION_KEY;
    delete process.env.RESEND_ENCRYPTION_KEY_PREVIOUS;
  });

  it("writes the v2 format with a key ID and never the key, and reads it back", () => {
    const key = newKey();
    const plain = newApiKey();
    const stored = as({ current: key }, () => encryptResendApiKey(plain));
    const parts = stored.split(":");
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe("v2");
    expect(parts[1]).toMatch(/^[A-Za-z0-9_-]{8,}$/);
    expect(stored).not.toContain(key);
    expect(stored).not.toContain(plain);
    expect(as({ current: key }, () => decryptResendApiKey(stored))).toBe(plain);
    expect(as({ current: key }, () => isUnderCurrentResendKey(stored))).toBe(
      true,
    );
  });

  it("writes with the current key only, and reads a value of the other key it holds", () => {
    const steps = documentedSteps();
    const plain = newApiKey();
    const underK1 = as(steps.before, () => encryptResendApiKey(plain));
    const underK2 = as(steps.swap, () => encryptResendApiKey(plain));
    expect(
      as(steps.stage, () => encryptResendApiKey(plain)).split(":")[1],
    ).toBe(underK1.split(":")[1]);
    expect(underK2.split(":")[1]).not.toBe(underK1.split(":")[1]);
    expect(as(steps.swap, () => decryptResendApiKey(underK1))).toBe(plain);
    expect(as(steps.stage, () => decryptResendApiKey(underK2))).toBe(plain);
    expect(as(steps.swap, () => isUnderCurrentResendKey(underK1))).toBe(false);
    expect(as(steps.stage, () => isUnderCurrentResendKey(underK2))).toBe(false);
    expect(() => as(steps.before, () => decryptResendApiKey(underK2))).toThrow(
      "Stored tenant API key was encrypted with a key this deployment does not hold.",
    );
  });

  it("refuses a value of a key the deployment does not hold, naming no key", () => {
    const steps = documentedSteps();
    const stranger = newKey();

    const stored = as({ current: stranger }, () =>
      encryptResendApiKey(newApiKey()),
    );

    let message = "";

    try {
      as(steps.swap, () => decryptResendApiKey(stored));
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toMatch(/does not hold/);

    for (const secret of [stranger, steps.swap.current, steps.swap.previous]) {
      expect(message).not.toContain(secret);
    }
  });

  it("rotates the key with tenant saves before, during and after each step, and no stored key is ever unreadable by a deployment holding the documented configuration", async () => {
    const steps = documentedSteps();
    const table = new Table();
    table.saveOld(steps.before.current, "tenant-old");
    const deployments: Config[] = [steps.before, steps.before, steps.before];
    const checks: string[][] = [];

    rollout(table, deployments, steps.stage, checks);
    rollout(table, deployments, steps.swap, checks);

    table.afterReplace = () => {
      checks.push(unreadable(table, deployments));
    };

    table.beforeReplace = (tenantId) => {
      table.beforeReplace = null;
      const second = deployments[1];
      assert.isDefined(second);
      table.save(second, tenantId);
    };

    const reports = await reencryptUntilSettled(table, steps.swap);
    table.afterReplace = null;
    const report1 = reports[0];
    assert.isDefined(report1);
    expect(report1.conflicted).toBe(1);
    expect(reports.at(-1)).toMatchObject({
      changed: 0,
      conflicted: 0,
      unreadable: 0,
    });
    expect(
      [...table.rows.values()].every((stored) =>
        as(steps.after, () => isUnderCurrentResendKey(stored)),
      ),
    ).toBe(true);

    rollout(table, deployments, steps.after, checks);

    expect(checks.length).toBeGreaterThan(13);
    expect(checks.flat()).toEqual([]);
  });

  it("without the stage step, a deployment not yet redeployed cannot read a key saved by one already redeployed", () => {
    const steps = documentedSteps();
    const table = new Table();
    const deployments: Config[] = [steps.before, steps.before, steps.before];
    const checks: string[][] = [];

    rollout(table, deployments, steps.swap, checks);

    expect(checks.flat().length).toBeGreaterThan(0);
  });

  it.each([
    ["stage", 1],
    ["swap", 2],
    ["re-encryption", 3],
    ["removal", 4],
  ] as const)(
    "rolls back after the %s step, part-way through, and loses no save",
    async (_name, step) => {
      const steps = documentedSteps();
      const table = new Table();
      table.saveOld(steps.before.current, "tenant-old");
      const deployments: Config[] = [steps.before, steps.before, steps.before];
      const checks: string[][] = [];
      const forward = [steps.stage, steps.swap, null, steps.after];

      for (let index = 0; index < step; index += 1) {
        const target = forward[index];
        const partial = index === step - 1 ? 2 : deployments.length;

        if (target) {
          rollout(table, deployments, target, checks, partial);
        } else {
          await reencryptUntilSettled(table, steps.swap);
        }
      }

      if (step >= 4) {
        rollout(table, deployments, steps.swap, checks);
      }

      if (step >= 2) {
        rollout(table, deployments, steps.stage, checks);
      }

      table.afterReplace = () => {
        checks.push(unreadable(table, deployments));
      };

      await reencryptUntilSettled(table, steps.stage);
      table.afterReplace = null;
      rollout(table, deployments, steps.before, checks);

      expect(checks.flat()).toEqual([]);

      for (const [tenantId, plain] of table.saved) {
        const encrypted = table.rows.get(tenantId);
        assert.isDefined(encrypted);
        expect(
          as(steps.before, () => decryptResendApiKey(encrypted)),
          tenantId,
        ).toBe(plain);
      }
    },
  );

  it("refuses as a format error a value whose IV is not 12 bytes or whose tag is not 16 bytes, and still reads a value the base build wrote", () => {
    const key = newKey();
    const plain = newApiKey();
    const fromBase = v1Value(key, plain);
    const current = as({ current: key }, () => encryptResendApiKey(plain));

    const cut = (value: string, index: number, bytes: number) => {
      const parts = value.split(":");
      const part = parts[index];
      assert.isDefined(part);
      parts[index] = Buffer.from(part, "base64url")
        .subarray(0, bytes)
        .toString("base64url");

      return parts.join(":");
    };

    expect(as({ current: key }, () => decryptResendApiKey(fromBase))).toBe(
      plain,
    );
    expect(as({ current: key }, () => decryptResendApiKey(current))).toBe(
      plain,
    );

    for (const [label, value] of [
      ["v2, 12-byte tag", cut(current, 3, 12)],
      ["v2, 4-byte tag", cut(current, 3, 4)],
      ["v1, 12-byte tag", cut(fromBase, 2, 12)],
      ["v1, 4-byte tag", cut(fromBase, 2, 4)],
      ["v2, 8-byte IV", cut(current, 2, 8)],
      ["v1, 8-byte IV", cut(fromBase, 1, 8)],
    ] as const) {
      let refusal: unknown;

      try {
        as({ current: key }, () => decryptResendApiKey(value));
      } catch (error) {
        refusal = error;
      }

      expect({ label, refusal }).toMatchObject({
        label,
        refusal: {
          status: 500,
          message: "Stored tenant API key format is invalid.",
        },
      });
    }
  });

  it("rejects non-base64url characters in each stored field before decrypting", () => {
    const config = { current: newKey() };
    const plain = newApiKey();
    const legacy = v1Value(config.current, plain);
    const current = as(config, () => encryptResendApiKey(plain));

    for (const value of [legacy, current]) {
      const fields = value.split(":");

      for (let index = 1; index < fields.length; index++) {
        const malformed = [...fields];
        malformed[index] += "!";
        expect(() =>
          as(config, () => decryptResendApiKey(malformed.join(":"))),
        ).toThrow("Stored tenant API key format is invalid.");
      }
    }
  });

  it("still decrypts a value stored before the change (v1), under every configuration that holds the original key", () => {
    const steps = documentedSteps();
    const stored = v1Value(steps.before.current, "re_from_before");

    for (const config of [steps.before, steps.stage, steps.swap]) {
      expect(as(config, () => decryptResendApiKey(stored))).toBe(
        "re_from_before",
      );
      expect(as(config, () => isUnderCurrentResendKey(stored))).toBe(false);
    }

    expect(() => as(steps.after, () => decryptResendApiKey(stored))).toThrow(
      "Stored tenant API key decryption failed.",
    );
  });

  it("the re-encryption is idempotent and reports how many rows it changed, skipped, lost to a race or could not read", async () => {
    const steps = documentedSteps();
    const table = new Table();
    table.saveOld(steps.before.current, "tenant-a");
    table.save(steps.before, "tenant-b");
    table.save(steps.swap, "tenant-c");
    table.save({ current: newKey() }, "tenant-d");
    const strangerRow = table.rows.get("tenant-d");

    const first = await asAsync(steps.swap, () =>
      reencryptStoredTenantEmailKeys(table, { write: true }),
    );

    expect(first).toEqual({
      changed: 2,
      skipped: 1,
      conflicted: 0,
      unreadable: 1,
    });

    const second = await asAsync(steps.swap, () =>
      reencryptStoredTenantEmailKeys(table, { write: true }),
    );

    expect(second).toEqual({
      changed: 0,
      skipped: 3,
      conflicted: 0,
      unreadable: 1,
    });
    expect(table.rows.get("tenant-d")).toBe(strangerRow);

    for (const tenantId of ["tenant-a", "tenant-b", "tenant-c"]) {
      const encrypted = table.rows.get(tenantId);
      assert.isDefined(encrypted);
      expect(as(steps.after, () => decryptResendApiKey(encrypted))).toBe(
        table.saved.get(tenantId),
      );
    }
  });

  it("stops before the first store read when the current encryption key is missing", async () => {
    const lines: string[] = [];
    let reads = 0;
    let writes = 0;

    const store: StoredTenantEmailKeys = {
      list: async () => {
        reads++;

        return [];
      },
      replace: async () => {
        writes++;

        return true;
      },
    };

    const code = await asAsync({ current: "" }, () =>
      runReencryption({
        argv: WRITE_LOCAL,
        databaseUrl: LOCAL_DATABASE,
        reencrypt: (options) => reencryptStoredTenantEmailKeys(store, options),
        write: (line) => {
          lines.push(line);
        },
      }),
    );

    expect({ code, reads, writes, lines }).toEqual({
      code: 1,
      reads: 0,
      writes: 0,
      lines: [
        LOCAL_HOST_LINE,
        "Re-encryption stopped before any read: RESEND_ENCRYPTION_KEY is missing.",
      ],
    });
  });

  it("exits unsuccessfully on a conflicted write until the remaining organization rotates", async () => {
    const steps = documentedSteps();
    const table = new Table();
    table.save(steps.before, "tenant-a");
    table.beforeReplace = (id) => {
      table.beforeReplace = null;
      table.save(steps.before, id);
    };

    const lines: string[] = [];

    const run = () =>
      asAsync(steps.swap, () =>
        runReencryption({
          argv: WRITE_LOCAL,
          databaseUrl: LOCAL_DATABASE,
          reencrypt: (options) =>
            reencryptStoredTenantEmailKeys(table, options),
          write: (line) => {
            lines.push(line);
          },
        }),
      );

    await expect(run()).resolves.toBe(1);
    expect(lastReport(lines)).toMatchObject({
      conflicted: 1,
      changed: 0,
    });
    await expect(run()).resolves.toBe(0);
    expect(lastReport(lines)).toMatchObject({
      conflicted: 0,
      changed: 1,
    });
    await expect(run()).resolves.toBe(0);
    expect(lastReport(lines)).toMatchObject({
      conflicted: 0,
      changed: 0,
      unreadable: 0,
    });
  });

  it("a damaged row that names the current key counts as unreadable, fails the script and is not rewritten", async () => {
    const steps = documentedSteps();
    const table = new Table();
    table.save(steps.swap, "tenant-a");
    const encrypted = table.rows.get("tenant-a");
    assert.isDefined(encrypted);
    const parts = encrypted.split(":");
    const part1 = parts[4];
    assert.isDefined(part1);
    const payload = Buffer.from(part1, "base64url");
    payload.writeUInt8(payload.readUInt8(0) ^ 0xff, 0);
    parts[4] = payload.toString("base64url");
    const damaged = parts.join(":");
    table.rows.set("tenant-a", damaged);
    expect(as(steps.swap, () => isUnderCurrentResendKey(damaged))).toBe(true);

    const lines: string[] = [];

    const exitCode = await asAsync(steps.swap, () =>
      runReencryption({
        argv: WRITE_LOCAL,
        databaseUrl: LOCAL_DATABASE,
        reencrypt: (options) => reencryptStoredTenantEmailKeys(table, options),
        write: (line) => {
          lines.push(line);
        },
      }),
    );

    expect(exitCode).toBe(1);
    expect(lastReport(lines)).toMatchObject({
      changed: 0,
      skipped: 0,
      conflicted: 0,
      unreadable: 1,
    });
    expect(table.rows.get("tenant-a")).toBe(damaged);
  });

  it("without --write the script scans: it never calls replace, writes nothing, says it scanned, and prints the counts the writing run then prints", async () => {
    const steps = documentedSteps();
    const table = new Table();
    table.saveOld(steps.before.current, "tenant-a");
    table.save(steps.before, "tenant-b");
    table.save(steps.swap, "tenant-c");
    const before = new Map(table.rows);
    let replaceCalls = 0;
    table.beforeReplace = () => {
      replaceCalls += 1;
    };

    const lines: string[] = [];

    const run = (argv: string[]) =>
      asAsync(steps.swap, () =>
        runReencryption({
          argv,
          databaseUrl: LOCAL_DATABASE,
          reencrypt: (options: { write: boolean }) =>
            reencryptStoredTenantEmailKeys(table, options),
          write: (line) => {
            lines.push(line);
          },
        }),
      );

    await expect(run([])).resolves.toBe(0);
    expect(replaceCalls).toBe(0);
    expect(table.rows).toEqual(before);
    const scanned = lastReport(lines);

    await expect(run(WRITE_LOCAL)).resolves.toBe(0);
    const wrote = lastReport(lines);

    expect(scanned).toEqual({
      mode: "scan",
      changed: 2,
      skipped: 1,
      conflicted: 0,
      unreadable: 0,
    });
    expect(wrote).toEqual({ ...scanned, mode: "write" });
    expect(replaceCalls).toBe(2);
    expect(table.rows.get("tenant-c")).toBe(before.get("tenant-c"));
    expect(table.rows.get("tenant-a")).not.toBe(before.get("tenant-a"));
  });

  it("when a read or write fails, the script prints a fixed sentence with the error's code or status and never its message", async () => {
    const steps = documentedSteps();
    const table = new Table();
    table.save(steps.swap, "tenant-a");
    const stored = table.rows.get("tenant-a");
    assert.isDefined(stored);
    const lines: string[] = [];

    const failWith = (error: unknown) =>
      runReencryption({
        argv: WRITE_LOCAL,
        databaseUrl: LOCAL_DATABASE,
        reencrypt: async () => {
          throw error;
        },
        write: (line) => {
          lines.push(line);
        },
      });

    await expect(
      failWith(
        Object.assign(
          new Error(
            `canceling statement due to statement timeout: resend_api_key_encrypted=eq.${stored}`,
          ),
          { code: "57014" },
        ),
      ),
    ).resolves.toBe(1);
    await expect(
      failWith(
        Object.assign(new Error(`write refused for ${stored}`), {
          status: 503,
        }),
      ),
    ).resolves.toBe(1);
    await expect(failWith(`thrown ${stored}`)).resolves.toBe(1);

    expect(lines).toEqual([
      LOCAL_HOST_LINE,
      "Re-encryption stopped: a read or write failed (code 57014).",
      LOCAL_HOST_LINE,
      "Re-encryption stopped: a read or write failed (status 503).",
      LOCAL_HOST_LINE,
      "Re-encryption stopped: a read or write failed (no code).",
    ]);
    expect(lines.join(" ")).not.toContain(stored);
  });

  it("the script prints the counts and no key, and fails while a row cannot be read", async () => {
    const steps = documentedSteps();
    const table = new Table();
    table.save(steps.before, "tenant-a");
    const lines: string[] = [];

    const exitCode = await asAsync(steps.swap, () =>
      runReencryption({
        argv: WRITE_LOCAL,
        databaseUrl: LOCAL_DATABASE,
        reencrypt: (options) => reencryptStoredTenantEmailKeys(table, options),
        write: (line) => {
          lines.push(line);
        },
      }),
    );

    expect(exitCode).toBe(0);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(LOCAL_HOST_LINE);
    const line1 = lines[1];
    assert.isDefined(line1);
    expect(JSON.parse(line1)).toEqual({
      mode: "write",
      changed: 1,
      skipped: 0,
      conflicted: 0,
      unreadable: 0,
    });

    const saved = table.saved.get("tenant-a");
    assert.isDefined(saved);

    for (const secret of [steps.swap.current, steps.swap.previous, saved]) {
      expect(lines.join("\n")).not.toContain(secret);
    }

    table.save({ current: newKey() }, "tenant-b");

    const failed = await asAsync(steps.swap, () =>
      runReencryption({
        argv: WRITE_LOCAL,
        databaseUrl: LOCAL_DATABASE,
        reencrypt: (options) => reencryptStoredTenantEmailKeys(table, options),
        write: (line) => {
          lines.push(line);
        },
      }),
    );

    expect(failed).toBe(1);
    expect(lastReport(lines)).toMatchObject({ unreadable: 1 });
  });

  function targetedRuns() {
    const steps = documentedSteps();
    const table = new Table();
    table.saveOld(steps.before.current, "tenant-a");
    const before = new Map(table.rows);
    const lines: string[] = [];
    let reads = 0;

    const run = (argv: string[], databaseUrl: string | undefined) =>
      asAsync(steps.swap, () =>
        runReencryption({
          argv,
          databaseUrl,
          reencrypt: (options) => {
            reads += 1;

            return reencryptStoredTenantEmailKeys(table, options);
          },
          write: (line) => {
            lines.push(line);
          },
        }),
      );

    return { table, before, lines, run, reads: () => reads };
  }

  it("prints the database host on every run, and --write with no --project-ref or with another project's reads and writes nothing and exits 1", async () => {
    const { table, before, lines, run, reads } = targetedRuns();

    await expect(run(["--write"], HOSTED_DATABASE)).resolves.toBe(1);
    await expect(
      run(["--write", "--project-ref", OTHER_PROJECT_REF], HOSTED_DATABASE),
    ).resolves.toBe(1);
    await expect(
      run(["--write", "--project-ref", "local"], HOSTED_DATABASE),
    ).resolves.toBe(1);
    await expect(
      run(["--write", "--project-ref", PROJECT_REF], LOCAL_DATABASE),
    ).resolves.toBe(1);
    await expect(
      run(["--project-ref", OTHER_PROJECT_REF], HOSTED_DATABASE),
    ).resolves.toBe(1);

    expect(reads()).toBe(0);
    expect(table.rows).toEqual(before);
    expect(lines).toEqual([
      HOSTED_HOST_LINE,
      NO_REF,
      HOSTED_HOST_LINE,
      OTHER_HOST,
      HOSTED_HOST_LINE,
      OTHER_HOST,
      LOCAL_HOST_LINE,
      OTHER_HOST,
      HOSTED_HOST_LINE,
      OTHER_HOST,
    ]);
  });

  it("refuses a hosted database over plain HTTP before scanning or writing", async () => {
    const { table, before, lines, run, reads } = targetedRuns();
    const address = HOSTED_DATABASE.replace("https:", "http:");

    for (const args of [[], ["--write", "--project-ref", PROJECT_REF]]) {
      await expect(run(args, address)).resolves.toBe(1);
    }

    expect(reads()).toBe(0);
    expect(table.rows).toEqual(before);

    const refusal =
      "Re-encryption stopped before any read: a non-loopback database requires HTTPS.";

    expect(lines).toEqual([
      HOSTED_HOST_LINE,
      refusal,
      HOSTED_HOST_LINE,
      refusal,
    ]);
  });

  it("with --project-ref naming the host's project, or local for a loopback host, --write writes, and a scan needs no reference", async () => {
    const { table, before, lines, run, reads } = targetedRuns();

    await expect(run([], HOSTED_DATABASE)).resolves.toBe(0);
    expect(table.rows).toEqual(before);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(HOSTED_HOST_LINE);
    const line2 = lines[1];
    assert.isDefined(line2);
    expect(JSON.parse(line2)).toMatchObject({ mode: "scan", changed: 1 });

    await expect(
      run(["--write", "--project-ref", PROJECT_REF], HOSTED_DATABASE),
    ).resolves.toBe(0);
    expect(lines[2]).toBe(HOSTED_HOST_LINE);
    const line3 = lines[3];
    assert.isDefined(line3);
    expect(JSON.parse(line3)).toMatchObject({ mode: "write", changed: 1 });
    expect(table.rows.get("tenant-a")).not.toBe(before.get("tenant-a"));

    for (const address of [
      "http://localhost:54321",
      LOCAL_DATABASE,
      "http://[::1]:54321",
    ]) {
      await expect(run(WRITE_LOCAL, address)).resolves.toBe(0);
    }

    expect(
      lines.slice(4).filter((line) => line.startsWith("Database host: ")),
    ).toEqual([
      "Database host: localhost",
      LOCAL_HOST_LINE,
      "Database host: [::1]",
    ]);
    expect(reads()).toBe(5);
  });

  it.each([
    { args: ["--unrecognized"], url: undefined, reason: USAGE },
    { args: [], url: "invalid-fixture-address", reason: NO_ADDRESS },
  ])(
    "the CLI validates before loading the database store: $reason",
    ({ args, url, reason }) => {
      const run = spawnSync(
        "bun",
        [
          "--no-env-file",
          "scripts/email/reencrypt-tenant-email-keys.ts",
          ...args,
        ],
        {
          encoding: "utf-8",
          env: {
            PATH: process.env.PATH,
            NODE_ENV: "production",
            NEXT_PUBLIC_SUPABASE_URL: url,
          },
        },
      );

      expect(run.error).toBeUndefined();
      expect(run.status).toBe(1);
      expect(run.stdout.trim()).toBe(reason);
      expect(run.stderr).toBe("");
    },
  );

  it("stops before reading when the arguments are not understood or the database address is missing or not an address, and prints neither", async () => {
    const { table, before, lines, run, reads } = targetedRuns();

    await expect(run(["--wrte"], HOSTED_DATABASE)).resolves.toBe(1);
    await expect(
      run(["--write", "--project-ref"], HOSTED_DATABASE),
    ).resolves.toBe(1);
    await expect(
      run(["--project-ref", "Not.A.Ref"], HOSTED_DATABASE),
    ).resolves.toBe(1);
    await expect(run(["--write", "--write"], HOSTED_DATABASE)).resolves.toBe(1);
    await expect(run([], undefined)).resolves.toBe(1);
    await expect(run([], "")).resolves.toBe(1);
    await expect(run(WRITE_LOCAL, "not an address")).resolves.toBe(1);

    expect(reads()).toBe(0);
    expect(table.rows).toEqual(before);
    expect(lines).toEqual([
      USAGE,
      USAGE,
      USAGE,
      USAGE,
      NO_ADDRESS,
      NO_ADDRESS,
      NO_ADDRESS,
    ]);
  });
});
