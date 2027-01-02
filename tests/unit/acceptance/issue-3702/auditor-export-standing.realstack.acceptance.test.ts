import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readBack,
  wholeOf,
} from "../../packages/api/accounting/auditor-export-reader";
import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { readInteger, readRow } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  act,
  month,
  softClose,
  tenantAdmin,
} from "./accounting-periods-harness";
import { YEAR, askExport, closedYear } from "./auditor-export-harness";
import type { Org } from "./chart-of-accounts-harness";
import { closed, fillSlots } from "./hard-close-harness";

const LOCAL_FILE = "PK\u0003\u0004";

const LAST_MONTH = month(-3);

const startsAFile = (chunk: Uint8Array | undefined) =>
  chunk !== undefined &&
  Buffer.from(chunk).subarray(0, 4).toString("latin1") === LOCAL_FILE;

const nameIn = (chunk: Uint8Array) =>
  Buffer.from(chunk).subarray(30).toString();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the auditor's file is only whole while the close and the right stand",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await fillSlots(db, ["close_bank_accounts"]);
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const events = [
      {
        what: "the year was reopened",
        says: "year_not_closed",
        happens: async (org: Org) => {
          await expect(
            act(db, org, "reopen_to_soft_closed", LAST_MONTH),
          ).resolves.toMatchObject({ outcome: "applied" });
        },
      },
      {
        what: "the year was closed again",
        says: "export_changed",
        happens: async (org: Org) => {
          await act(db, org, "reopen_to_soft_closed", LAST_MONTH);
          await closed(db, org, LAST_MONTH);
        },
      },
      {
        what: "the person lost the right",
        says: "not_permitted_or_not_found",
        happens: async (org: Org) => {
          await role(db, null);
          await db.query(
            "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
            [org.finance.assignment],
          );
        },
      },
    ];

    const places = [
      { where: "before the first file", placeIn: () => 0 },
      {
        where: "before a file that is in memory",
        placeIn: (chunks: readonly Uint8Array[]) =>
          chunks.findIndex(
            (chunk) => startsAFile(chunk) && nameIn(chunk) === "periods.csv",
          ),
      },
      {
        where: "right before the end",
        placeIn: (chunks: readonly Uint8Array[]) => chunks.length - 1,
      },
    ];

    async function chunksOf(bytes: AsyncIterable<Uint8Array>) {
      const chunks: Uint8Array[] = [];

      for await (const chunk of bytes) {
        chunks.push(chunk);
      }

      return chunks;
    }

    const cases = events.flatMap((event) =>
      places.map((place) => ({ ...event, ...place })),
    );

    it.each(cases)(
      "breaks off when $what $where",
      ({ says, happens, placeIn }) =>
        inTx(db, async () => {
          const { org } = await closedYear(db);
          const file = await askExport(db, org, YEAR);

          if (file.outcome !== "made") {
            throw new Error("Expected a file");
          }

          const whole = await chunksOf(file.bytes());
          const place = placeIn(whole);
          expect(place).toBeGreaterThanOrEqual(0);
          expect(readBack(Buffer.concat(whole)).sha256).toBe(file.sha256);

          const bytes = file.bytes();
          const sent: Uint8Array[] = [];

          const take = async () => {
            const { done, value } = await bytes.next();

            if (done === true) {
              throw new Error("Expected the file to break off");
            }

            sent.push(value);
          };

          while (sent.length < place) {
            await take();
          }

          await happens(org);

          const rest = async () => {
            for (;;) {
              await take();
            }
          };

          await expect(rest()).rejects.toThrow(says);

          const after = sent.slice(place);
          expect(after.every((chunk) => startsAFile(chunk))).toBe(true);
          expect(after.length).toBeLessThanOrEqual(1);
          expect(() => readBack(Buffer.concat(sent))).toThrow("BadZipFile");
        }),
    );

    it("asks once before each file and once before the end", () =>
      inTx(db, async () => {
        const { org } = await closedYear(db);
        const asked: unknown[] = [];

        const file = await askExport(db, org, YEAR, {
          before: async ({ p_part: part }) => {
            asked.push(part);
            await Promise.resolve();
          },
        });

        if (file.outcome !== "made") {
          throw new Error("Expected a file");
        }

        expect(asked).not.toContain("standing");
        const { manifest } = readBack(await wholeOf(file.bytes()));

        expect(asked.filter((part) => part === "standing")).toHaveLength(
          manifest.files.length + 2,
        );
        expect(asked.at(-1)).toBe("standing");
      }));

    it("breaks off when the person loses the right while the end waits for a close of the next year", async () => {
      const committed = await copyOfDatabase();

      const [reader, closer, admin] = [0, 1, 2].map(
        () => new Client({ connectionString: committed.url }),
      );

      if (!(reader && closer && admin)) {
        throw new Error("Expected three connections");
      }

      try {
        await Promise.all([reader, closer, admin].map((one) => one.connect()));
        await reader.query("BEGIN");
        await fillSlots(reader, ["close_bank_accounts"]);
        const { org } = await closedYear(reader);
        const other = await tenantAdmin(reader, org);
        await role(reader, null);
        await reader.query("COMMIT");

        const { rows } = await reader.query("SELECT pg_backend_pid() AS pid");
        const pid = readInteger(readRow(rows[0]).pid);

        await reader.query("BEGIN");
        const file = await askExport(reader, org, YEAR);

        if (file.outcome !== "made") {
          throw new Error("Expected a file");
        }

        const whole = await chunksOf(file.bytes());
        const bytes = file.bytes();
        const sent: Uint8Array[] = [];

        while (sent.length < whole.length - 1) {
          const { value } = await bytes.next();
          sent.push(value ?? new Uint8Array());
        }

        expect(Buffer.concat(sent)).toStrictEqual(
          Buffer.concat(whole.slice(0, -1)),
        );
        await reader.query("COMMIT");
        await reader.query("BEGIN");
        await closer.query("BEGIN");
        await softClose(closer, { ...org, finance: other }, month(-2));

        const theEnd = async () => {
          try {
            await bytes.next();

            return "sent";
          } catch (error) {
            return String(error);
          }
        };

        const end = theEnd();
        await expect(blockedBy(admin, pid)).resolves.toBe(true);
        await admin.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [org.finance.assignment],
        );

        await admin.query("BEGIN");
        await admin.query("SET LOCAL statement_timeout = '5s'");
        await expect(askExport(admin, org, YEAR)).resolves.toMatchObject({
          outcome: "not_permitted_or_not_found",
        });
        await admin.query("ROLLBACK");

        await closer.query("COMMIT");
        await expect(end).resolves.toContain("not_permitted_or_not_found");
      } finally {
        await Promise.all([reader, closer, admin].map((one) => one.end()));
        await committed.drop();
      }
    }, 120_000);

    it("goes on when only the next year changes", () =>
      inTx(db, async () => {
        const { org } = await closedYear(db);
        const file = await askExport(db, org, YEAR);

        if (file.outcome !== "made") {
          throw new Error("Expected a file");
        }

        await softClose(db, org, month(-2));
        const zip = await wholeOf(file.bytes());
        expect(readBack(zip).sha256).toBe(file.sha256);
      }));
  },
);
