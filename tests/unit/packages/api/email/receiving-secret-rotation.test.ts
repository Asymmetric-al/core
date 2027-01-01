import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { promisify } from "node:util";
import type { CustomPromisify } from "node:util";

import { assert, afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  decryptResendApiKey,
  encryptResendApiKey,
} from "../../../../../packages/api/src/email/crypto";
import type { SealedMail } from "../../../../../packages/api/src/email/crypto";
import {
  reencryptStoredReceivingSecrets,
  reencryptStoredSecrets,
} from "../../../../../packages/api/src/email/key-rotation";
import type {
  StoredReceivingSecret,
  StoredReceivingSecrets,
  StoredTenantEmailKeys,
} from "../../../../../packages/api/src/email/key-rotation";
import {
  openReceivingSecret,
  sealReceivingSecret,
} from "../../../../../packages/api/src/email/receiving/sealing";
import type { ReceivingSecretPlace } from "../../../../../packages/api/src/email/receiving/sealing";
import { storedReceivingSecretsOf } from "../../../../../packages/api/src/email/receiving/stored-secrets";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readRow, readText } from "../../../../fixtures/pg-results";
import { allowUnitLoopback } from "../../../../setup/unit-network.mjs";

import type { Json } from "@asym/database/types";

const execute: CustomPromisify<typeof execFile.__promisify__> = execFile;
const runProgram = promisify(execute);

const OLD = "the-old-encryption-key-of-this-test";
const NEW = "the-new-encryption-key-of-this-test";
const GONE = "an-encryption-key-that-nobody-holds";

const someText: unknown = expect.any(String);

function holdKeys(current: string, previous = "") {
  vi.stubEnv("RESEND_ENCRYPTION_KEY", current);
  vi.stubEnv("RESEND_ENCRYPTION_KEY_PREVIOUS", previous);
}

function secretOf(
  plain: string,
  purpose: ReceivingSecretPlace["purpose"] = "receiving_key",
): StoredReceivingSecret {
  const place = {
    tenantId: randomUUID(),
    environment: "production",
    purpose,
    id: randomUUID(),
  };

  return { ...place, ...sealReceivingSecret(plain, place) };
}

class HeldSecrets implements StoredReceivingSecrets {
  readonly rows: Map<string, StoredReceivingSecret>;
  readonly changedMeanwhile = new Set<string>();

  constructor(...secrets: StoredReceivingSecret[]) {
    this.rows = new Map(secrets.map((secret) => [secret.id, secret]));
  }

  async list(afterId: string | null, limit: number) {
    return [...this.rows.values()]
      .filter(({ id }) => afterId === null || id > afterId)
      .sort((one, other) => one.id.localeCompare(other.id))
      .slice(0, limit);
  }

  async replace({ id, sealed }: StoredReceivingSecret, next: SealedMail) {
    const row = this.rows.get(id);

    if (row?.sealed !== sealed || this.changedMeanwhile.delete(id)) {
      return false;
    }

    this.rows.set(id, { ...row, ...next });

    return true;
  }

  plainOf({ id }: StoredReceivingSecret) {
    const row = this.rows.get(id);
    assert.isDefined(row);

    return openReceivingSecret(row, row);
  }
}

describe("AL-1806: receiving keys and signing secrets under a new encryption key", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("writes each one under the new key, for the place it had", async () => {
    holdKeys(OLD);
    const key = secretOf("re_receiving_fixture");
    const signing = secretOf("whsec_fixture", "signing_secret");
    const secrets = new HeldSecrets(key, signing);

    holdKeys(NEW, OLD);

    await expect(
      reencryptStoredReceivingSecrets(secrets, { write: true }),
    ).resolves.toEqual({
      changed: 2,
      skipped: 0,
      conflicted: 0,
      unreadable: 0,
    });

    holdKeys(NEW);
    expect(secrets.plainOf(key)).toBe("re_receiving_fixture");
    expect(secrets.plainOf(signing)).toBe("whsec_fixture");
    expect(secrets.rows.get(signing.id)).toEqual({
      ...signing,
      sealed: someText,
      keyId: someText,
    });
  });

  it("only counts them unless it is told to write", async () => {
    holdKeys(OLD);
    const secrets = new HeldSecrets(secretOf("re_one"), secretOf("re_two"));
    const before = new Map(secrets.rows);
    const replace = vi.spyOn(secrets, "replace");
    holdKeys(NEW, OLD);

    await expect(
      reencryptStoredReceivingSecrets(secrets, { write: false }),
    ).resolves.toMatchObject({ changed: 2, conflicted: 0 });
    expect(replace).not.toHaveBeenCalled();
    expect(secrets.rows).toEqual(before);
  });

  it("leaves alone what is already done and what it cannot open", async () => {
    holdKeys(GONE);
    const lost = secretOf("re_lost");
    holdKeys(NEW, OLD);

    const secrets = new HeldSecrets(
      lost,
      secretOf("re_done"),
      { ...secretOf("re_from_elsewhere"), tenantId: randomUUID() },
      { ...secretOf("re_cut"), sealed: "v2:cut" },
    );

    const before = new Map(secrets.rows);

    await expect(
      reencryptStoredReceivingSecrets(secrets, { write: true }),
    ).resolves.toEqual({
      changed: 0,
      skipped: 1,
      conflicted: 0,
      unreadable: 3,
    });
    expect(secrets.rows).toEqual(before);
  });

  it("says when one changed in the meantime, and writes it the next time", async () => {
    holdKeys(OLD);
    const key = secretOf("re_receiving_fixture");
    const secrets = new HeldSecrets(key);
    secrets.changedMeanwhile.add(key.id);
    holdKeys(NEW, OLD);

    await expect(
      reencryptStoredReceivingSecrets(secrets, { write: true }),
    ).resolves.toMatchObject({ changed: 0, conflicted: 1 });
    await expect(
      reencryptStoredReceivingSecrets(secrets, { write: true }),
    ).resolves.toMatchObject({ changed: 1, conflicted: 0 });
  });

  it("goes through all of them, however many there are", async () => {
    holdKeys(OLD);

    const secrets = new HeldSecrets(
      ...Array.from({ length: 250 }, (_, index) => secretOf(`re_${index}`)),
    );

    holdKeys(NEW, OLD);

    await expect(
      reencryptStoredReceivingSecrets(secrets, { write: true }),
    ).resolves.toMatchObject({ changed: 250 });
  });

  it("reads nothing before it has the new key", async () => {
    holdKeys("", OLD);
    const load = vi.fn(async () => new HeldSecrets());

    await expect(
      reencryptStoredReceivingSecrets(load, { write: true }),
    ).rejects.toMatchObject({ code: "MISSING_ROTATION_KEY" });
    expect(load).not.toHaveBeenCalled();
  });

  it("counts the keys for sending and the secrets for receiving together", async () => {
    holdKeys(OLD);
    const contestedKey = encryptResendApiKey("re_contested");
    const emailKeys = [encryptResendApiKey("re_old"), contestedKey];

    const old = [
      secretOf("re_old_1"),
      secretOf("re_old_2"),
      secretOf("re_contested_1"),
      secretOf("re_contested_2"),
    ];

    holdKeys(GONE);
    emailKeys.push(encryptResendApiKey("re_lost"));
    const lost = [secretOf("re_lost_1"), secretOf("re_lost_2")];
    holdKeys(NEW, OLD);
    emailKeys.push(encryptResendApiKey("re_done"));

    const storedReceivingSecrets = new HeldSecrets(
      ...old,
      ...lost,
      secretOf("re_done_1"),
      secretOf("re_done_2"),
    );

    for (const { id } of old.slice(2)) {
      storedReceivingSecrets.changedMeanwhile.add(id);
    }

    const storedTenantEmailKeys: StoredTenantEmailKeys = {
      list: async () =>
        emailKeys.map((encryptedApiKey, index) => ({
          tenantId: `tenant-${index}`,
          encryptedApiKey,
        })),
      replace: async (_tenantId, expected) => expected !== contestedKey,
    };

    await expect(
      reencryptStoredSecrets(
        async () => ({ storedTenantEmailKeys, storedReceivingSecrets }),
        { write: true },
      ),
    ).resolves.toEqual({
      changed: 3,
      skipped: 3,
      conflicted: 3,
      unreadable: 3,
    });
  });

  it("asks the database for what follows, and replaces only the text it read", async () => {
    holdKeys(OLD);
    const held = secretOf("re_receiving_fixture");
    const calls: unknown[] = [];

    const secrets = storedReceivingSecretsOf(() =>
      createFakeSupabaseClient(async (input, init) => {
        const { pathname } = postgrestRequestUrl(input);
        const sent = await parsePostgrestJsonBody(init, z.unknown());
        calls.push([pathname.split("/").at(-1), sent]);

        const { tenantId, keyId, ...secret } = held;

        return Response.json(
          pathname.endsWith("sealed")
            ? [{ ...secret, tenant_id: tenantId, key_id: keyId }]
            : true,
        );
      }),
    );

    await expect(secrets.list(held.id, 7)).resolves.toEqual([held]);
    await expect(
      secrets.replace(held, { sealed: "the next text", keyId: "the-next-key" }),
    ).resolves.toBe(true);
    expect(calls).toEqual([
      ["mail_receiving_sealed", { p_after: held.id, p_limit: 7 }],
      [
        "mail_receiving_reseal",
        {
          p_tenant_id: held.tenantId,
          p_id: held.id,
          p_expected: held.sealed,
          p_sealed: "the next text",
          p_key_id: "the-next-key",
        },
      ],
    ]);
  });

  it("passes on the code of a database error, and no word of what is stored", async () => {
    const secrets = storedReceivingSecretsOf(() =>
      createFakeSupabaseClient(async () =>
        Response.json(
          { code: "57014", message: "canceled: v2:stored:text" },
          { status: 500 },
        ),
      ),
    );

    const refused = await secrets
      .list(null, 100)
      .then((held) => ({ held }))
      .catch((error: unknown) => ({ error }));

    assert("error" in refused);
    expect(refused.error).toMatchObject({ code: "57014" });
    expect(String(refused.error)).not.toContain("v2:stored:text");
  });

  it("is done by the script, for everything the database holds", async () => {
    holdKeys(OLD);
    const tenant = randomUUID();
    let emailKey = encryptResendApiKey("re_sending_fixture");
    let signing = secretOf("whsec_fixture", "signing_secret");

    const answerTo = (call: string, sent: ReturnType<typeof readRow>): Json => {
      switch (call) {
        case "GET /rest/v1/tenant_email_settings": {
          return [{ tenant_id: tenant, resend_api_key_encrypted: emailKey }];
        }

        case "PATCH /rest/v1/tenant_email_settings": {
          emailKey = readText(sent.resend_api_key_encrypted);

          return [{ tenant_id: tenant }];
        }

        case "POST /rest/v1/rpc/mail_receiving_sealed": {
          const { tenantId, keyId, ...secret } = signing;

          return [{ ...secret, tenant_id: tenantId, key_id: keyId }];
        }

        case "POST /rest/v1/rpc/mail_receiving_reseal": {
          if (sent.p_expected !== signing.sealed) {
            return false;
          }

          signing = {
            ...signing,
            sealed: readText(sent.p_sealed),
            keyId: readText(sent.p_key_id),
          };

          return true;
        }

        default: {
          throw new Error(`Unexpected request ${call}`);
        }
      }
    };

    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];

      request.on("data", (chunk: Buffer) => {
        chunks.push(chunk);
      });

      request.on("end", () => {
        const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
        const sent = Buffer.concat(chunks).toString() || "{}";

        const answer = answerTo(
          `${request.method} ${pathname}`,
          readRow(JSON.parse(sent)),
        );

        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(answer));
      });
    });

    server.listen(0, "127.0.0.1");
    await once(server, "listening");

    try {
      const address = server.address();
      assert(address instanceof Object);
      const origin = `http://127.0.0.1:${address.port}`;
      allowUnitLoopback(origin);

      const { stdout, stderr } = await runProgram(
        "bun",
        [
          "--no-env-file",
          "scripts/email/reencrypt-tenant-email-keys.ts",
          "--write",
          "--project-ref",
          "local",
        ],
        {
          env: {
            PATH: process.env.PATH,
            NODE_ENV: "production",
            NEXT_PUBLIC_SUPABASE_URL: origin,
            NEXT_PUBLIC_SUPABASE_ANON_KEY: "offline-public",
            SUPABASE_SERVICE_ROLE_KEY: "offline-admin",
            RESEND_ENCRYPTION_KEY: NEW,
            RESEND_ENCRYPTION_KEY_PREVIOUS: OLD,
          },
        },
      );

      expect(stderr).toBe("");
      expect(stdout.trim().split("\n")).toEqual([
        "Database host: 127.0.0.1",
        '{"mode":"write","changed":2,"skipped":0,"conflicted":0,"unreadable":0}',
      ]);
    } finally {
      server.close();
    }

    holdKeys(NEW);
    expect(decryptResendApiKey(emailKey)).toBe("re_sending_fixture");
    expect(openReceivingSecret(signing, signing)).toBe("whsec_fixture");
  });
});
