import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  graphOfRelease,
  noonOf,
  refundGraph,
  withItsDigests,
  reworded,
} from "../issue-1091/refunds-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { addFund } from "./chart-of-accounts-harness";
import { RECEIVABLE, disputeTold } from "./dispute-books-harness";
import type { DisputeStatus } from "./dispute-books-harness";
import {
  AFTER,
  BEFORE,
  GIVEN_ON,
  STILL_BEFORE,
  askedFor,
  booksOpenedWith,
  disputeHeld,
  disputeId,
  heardOf,
  releasedInTheFirstOpenMonth,
  stepHeardAfterTheApproval,
} from "./disputes-at-the-opening-harness";
import { commitOf } from "./missionary-gifts-harness";
import { givingKit } from "./openings-harness";

const INCOMPLETE = "accounting_effect_incomplete";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: what the database proves of a dispute that the opening holds",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const openingOf = async (org: Books) => {
      await role(db, null);

      const { rows } = await db.query(
        `SELECT p.content_sha256 AS digest
           FROM private.accounting_native_preparations AS p
           JOIN private.accounting_native_decisions AS d
             ON d.tenant_id = p.tenant_id AND d.legal_entity_id = p.legal_entity_id
            AND d.preparation = p.preparation AND d.outcome = 'approved'
          WHERE p.tenant_id = $1`,
        [org.tenant],
      );

      return readText(readRow(rows[0]).digest);
    };

    async function endedIn(status: DisputeStatus) {
      const id = disputeId();

      const { org, stage, funds } = await booksOpenedWith(db, async (books) => {
        const second = await addFund(db, books);

        const { stage: paid, gift } = await givingKit(db).posted(
          books,
          noonOf(GIVEN_ON),
          [
            { amount: 7000, fund: books.fund },
            { amount: 3000, fund: second },
          ],
        );

        await heardOf(db, books, paid.pi, id, [
          ["needs_response", 10_000, BEFORE],
        ]);

        return {
          lines: await askedFor(db, books, { gift_id: gift }),
          stage: paid,
          funds: [books.fund, second] as const,
        };
      });

      await disputeTold(
        db,
        org,
        { stage },
        { status, cents: 10_000, on: AFTER, id },
      );

      return { org, funds };
    }

    const swapped = ([one, other]: readonly [string, string]): [
      string,
      string,
    ][] => [
      [one, "swapped"],
      [other, one],
      ["swapped", other],
    ];

    it.each(["lost", "won", "prevented"] as const)(
      "takes the same rows again of one that ended as %s",
      (status) =>
        inTx(db, async () => {
          const { org } = await endedIn(status);
          const graph = await refundGraph(db, org);
          await expect(commitOf(db, withItsDigests(graph))).resolves.toBe(
            "committed",
          );
        }),
    );

    it.each(["lost", "won"] as const)(
      "refuses one that ended as %s and names another opening, or none",
      (status) =>
        inTx(db, async () => {
          const { org } = await endedIn(status);
          const digest = await openingOf(org);
          const graph = await refundGraph(db, org);
          await db.query("SAVEPOINT ready");
          await expect(
            commitOf(db, reworded(graph, [digest, "0".repeat(64)])),
          ).resolves.toBe(INCOMPLETE);
          await db.query("ROLLBACK TO SAVEPOINT ready");
          await expect(
            commitOf(
              db,
              reworded(graph, [
                String.raw`\"opening_sha256\": \"${digest}\", `,
                "",
              ]),
            ),
          ).resolves.toBe(INCOMPLETE);
        }),
    );

    it("refuses a loss that takes the money from clearing and leaves the receivable", () =>
      inTx(db, async () => {
        const { org } = await endedIn("lost");
        const graph = await refundGraph(db, org);
        await expect(
          commitOf(db, reworded(graph, [RECEIVABLE, "processor_clearing"])),
        ).resolves.not.toBe("committed");
      }));

    it.each(["lost", "won"] as const)(
      "refuses one that ended as %s and clears another Fund than the opening holds",
      (status) =>
        inTx(db, async () => {
          const { org, funds } = await endedIn(status);
          const graph = await refundGraph(db, org);

          await expect(
            commitOf(db, reworded(graph, ...swapped(funds))),
          ).resolves.toBe(INCOMPLETE);
        }),
    );

    it("refuses a step that was in the opening already", () =>
      inTx(db, async () => {
        const { org, gift, id } = await disputeHeld(db);
        await disputeTold(db, org, gift, {
          status: "lost",
          cents: 10_000,
          on: STILL_BEFORE,
          id,
        });
        await stepHeardAfterTheApproval(db, org, id);

        const graph = await graphOfRelease(
          db,
          org,
          async () => await releasedInTheFirstOpenMonth(db, org),
        );

        await db.query("SAVEPOINT heard_after");
        await expect(commitOf(db, withItsDigests(graph))).resolves.toBe(
          "committed",
        );
        await db.query("ROLLBACK TO SAVEPOINT heard_after");
        await stepHeardAfterTheApproval(db, org, id, "-1 hour");
        await expect(commitOf(db, withItsDigests(graph))).resolves.toBe(
          INCOMPLETE,
        );
      }));
  },
);
