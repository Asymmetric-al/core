import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { isLoopbackDatabaseUrl } from "../../../../packages/env/src/database-url.mjs";
import { signedAddress } from "../../../../scripts/ops/stored-file-copy/signed-address.mts";
import {
  createS3Store,
  loopbackEndpoint,
} from "../../../../scripts/ops/stored-file-copy/store.mts";
import { endClean } from "../issue-2681/wp8a-p2r1a-harness";
import { rowsOf, skippableGift } from "../issue-2685/al813-skip-harness";
import type { Gift } from "../issue-2685/al813-skip-harness";
import { donorStops } from "../issue-2685/monthly-requests-harness";

const DATABASE = process.env.STORED_FILES_IT_DATABASE_URL ?? "";

const settings = {
  endpoint: process.env.STORED_FILES_IT_S3_URL ?? "",
  region: process.env.STORED_FILES_IT_S3_REGION ?? "",
  accessKeyId: process.env.STORED_FILES_IT_S3_KEY_ID ?? "",
  secretAccessKey: process.env.STORED_FILES_IT_S3_KEY ?? "",
};

const READY = Boolean(DATABASE && Object.values(settings).every(Boolean));
const ROOT = path.resolve(import.meta.dirname, "../../../..");
const BUCKET = `al2683-journal-${randomUUID()}`;
const LONG = 60_000;

test.runIf(process.env.GITHUB_JOB === "local-supabase" && !READY)(
  "requires the local stack's values (fails, never skips)",
  () => expect(READY).toBe(true),
);

describe.skipIf(!READY)(
  "AL-2683: the outside journal in a real S3 store",
  { timeout: LONG },
  () => {
    const db = new Client({ connectionString: DATABASE });
    const store = createS3Store({ ...settings, bucket: BUCKET });
    let gift: Gift;
    let ownsBucket = false;

    async function bucket(method: "PUT" | "DELETE") {
      const answer = await fetch(
        signedAddress(settings, { method, path: BUCKET }),
        { method, redirect: "error" },
      );

      expect(answer.ok, await answer.text()).toBe(true);
    }

    async function requireDisposable() {
      const marker = await db.query<{ kind: string }>(
        "SELECT kind FROM platform.environment",
      );

      assert.deepEqual(marker.rows, [{ kind: "disposable" }]);
    }

    async function forget() {
      await requireDisposable();
      await db.query(
        "TRUNCATE private.outside_journal_kinds, private.outside_journal_records, private.outside_journal_sources, private.outside_journal_proofs",
      );
    }

    async function journal(command: string, ...options: string[]) {
      const child = spawn(
        "bun",
        [
          "run",
          "--silent",
          "outside-journal",
          command,
          ...(command === "expect-restore"
            ? []
            : ["--database-url-env", "STORED_FILES_IT_DATABASE_URL"]),
          "--store-endpoint",
          settings.endpoint,
          "--store-region",
          settings.region,
          "--store-bucket",
          BUCKET,
          "--store-key-id-env",
          "STORED_FILES_IT_S3_KEY_ID",
          "--store-key-env",
          "STORED_FILES_IT_S3_KEY",
          ...options,
        ],
        { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] },
      );

      let output = "";
      child.stdout.on("data", (part) => {
        output += String(part);
      });
      child.stderr.on("data", (part) => {
        output += String(part);
      });
      await once(child, "close");

      return `${child.exitCode}: ${output}`;
    }

    async function committed<T>(work: () => Promise<T>) {
      await db.query("BEGIN");
      const result = await work();
      await db.query("COMMIT");

      return result;
    }

    beforeAll(async () => {
      assert.ok(isLoopbackDatabaseUrl(DATABASE));
      loopbackEndpoint("STORED_FILES_IT_S3_URL", settings.endpoint);
      await db.connect();

      try {
        await requireDisposable();
        await bucket("PUT");
        ownsBucket = true;
      } catch (error) {
        await db.end();
        throw error;
      }

      await forget();
      gift = await committed(() => skippableGift(db));
    }, LONG);

    async function cleanDatabase() {
      try {
        await db.query("ROLLBACK");
        await forget();
      } catch (error) {
        await db.end();
        throw error;
      }

      await endClean(db);
    }

    afterAll(async () => {
      if (!ownsBucket) {
        return;
      }

      try {
        for (const key of (await store.list("")).keys()) {
          await store.remove(key);
        }

        await bucket("DELETE");
      } finally {
        await cleanDatabase();
      }
    }, LONG);

    it("keeps a donor's stop outside, and gives it back to a database that forgot it", async () => {
      await expect(journal("start")).resolves.toContain(
        "The outside journal is on since",
      );
      await committed(() => donorStops(db, gift));
      await rowsOf(
        db,
        "UPDATE private.outside_journal_records SET recorded_at = recorded_at - interval '40 days'",
      );
      const written = await journal("write");
      expect(written).toContain("Written: 1");
      const receipt = /^Receipt: (\S+)$/m.exec(written)?.[1] ?? "";
      await expect(journal("expect-restore")).resolves.toContain(
        "Generation: 2",
      );
      await expect(journal("write")).resolves.toMatch(
        /^1: .*has not applied generation 2/,
      );

      await committed(async () => {
        await rowsOf(
          db,
          "DELETE FROM private.outside_journal_records WHERE subject_id = $1",
          [gift.group],
        );
        await rowsOf(
          db,
          "DELETE FROM public.recurring_provider_ops WHERE group_id = $1",
          [gift.group],
        );
        await rowsOf(
          db,
          `UPDATE public.recurring_groups
              SET commitment_status = 'active', cancel_at = NULL, cancel_kind = NULL, cancel_user_id = NULL
            WHERE id = $1`,
          [gift.group],
        );
      });

      await expect(journal("replay")).resolves.toContain(
        "Would apply again: 1",
      );
      await expect(
        journal("replay", "--apply", "--receipt", receipt),
      ).resolves.toContain("Complete for generation 2.");
      await expect(
        rowsOf(
          db,
          `SELECT g.commitment_status, g.cancel_kind, o.status
             FROM public.recurring_groups AS g
             JOIN public.recurring_provider_ops AS o ON o.group_id = g.id
            WHERE g.id = $1`,
          [gift.group],
        ),
      ).resolves.toEqual([
        {
          commitment_status: "stop_pending",
          cancel_kind: "donor",
          status: "queued",
        },
      ]);

      await expect(journal("write", "--keep-days", "30")).resolves.toContain(
        "Removed after 30 days: 1",
      );
      await expect(store.list("records/")).resolves.toEqual(new Map());
    });
  },
);
