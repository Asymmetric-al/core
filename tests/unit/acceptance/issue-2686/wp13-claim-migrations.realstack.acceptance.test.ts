import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { migrationBody } from "../issue-2674/harness";
import { migration } from "../issue-2678/harness";
import { ADMIN_URL, IN_MIGRATE_JOB, resetRole } from "./wp13-0-harness";
import { importedClaimFixtures, newEmail } from "./wp13-imported-claim-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () => {
  expect(ADMIN_URL).toBeTruthy();
});

describe.skipIf(!ADMIN_URL)(
  "AL-2671: changing the registration flow preserves unfinished signups and link purposes",
  () => {
    const {
      db,
      second,
      setup,
      teardown,
      world,
      login,
      withDonorHost,
      registrationLink,
      expectRollbackRefused,
      isolateLink,
    } = importedClaimFixtures();

    beforeAll(setup);

    afterAll(teardown);

    it.each(["registration", "invitation"])(
      "defers the upgrade for a live %s session retained by the earlier password form",
      async (kind) => {
        const { A } = await world();
        const email = newEmail("prior-form");
        const user = await login(email);
        const path = migration("al2671_registration_link_claims_record");
        const down = migrationBody(path.replace(/([^/]+)$/, "rollback_$1"));
        const up = migrationBody(path);

        await resetRole(db);
        await db.query("BEGIN");

        try {
          await isolateLink();
          await db.query(
            `UPDATE public.protected_action_links
                SET status = 'replaced', sealed_credential = NULL, seal_version = NULL
              WHERE status = 'redeemed' AND kind IN ('registration', 'invitation')`,
          );

          const { selector } = await registrationLink(
            A,
            user,
            email,
            "old.example.test",
          );

          await db.query(
            `UPDATE public.protected_action_links SET kind = $2, surface = $3, names_giving_history = false
              WHERE selector = $1`,
            [selector, kind, kind === "invitation" ? "staff" : "donor_account"],
          );
          await db.query(down);
          await db.query("SAVEPOINT before_upgrade");
          await expect(db.query(up)).rejects.toMatchObject({
            code: "23514",
            message:
              "An earlier signup is waiting for a password. Finish it before upgrading.",
          });
          await db.query("ROLLBACK TO SAVEPOINT before_upgrade");

          const retained = await db.query(
            `SELECT seal_version, status FROM public.protected_action_links WHERE selector = $1`,
            [selector],
          );

          expect(retained.rows).toEqual([
            { seal_version: 3, status: "redeemed" },
          ]);

          await db.query(
            kind === "registration"
              ? `UPDATE public.protected_action_links SET landing_expires_at = now() - interval '1 second'
                  WHERE selector = $1`
              : `UPDATE public.protected_action_links
                    SET status = 'landed', landed_at = now(), sealed_credential = NULL, seal_version = NULL
                  WHERE selector = $1`,
            [selector],
          );
          await db.query(up);

          const upgraded = await db.query(
            "SELECT names_giving_history FROM public.protected_action_links WHERE selector = $1",
            [selector],
          );

          expect(upgraded.rows).toEqual([{ names_giving_history: false }]);
        } finally {
          await db.query("ROLLBACK");
        }
      },
    );

    it("refuses to roll back when the only marked registration link has been replaced", async () => {
      const { A } = await world();
      const email = newEmail("link-purpose");
      const user = await login(email);

      await withDonorHost(async (host) => {
        const { selector } = await registrationLink(A, user, email, host);
        await db.query(
          `UPDATE public.protected_action_links
              SET status = 'replaced', sealed_credential = NULL, seal_version = NULL
            WHERE selector = $1`,
          [selector],
        );
        await expectRollbackRefused(
          "al2671_registration_link_claims_record",
          "Registration links",
          () => isolateLink(selector),
        );

        const { rows } = await db.query(
          "SELECT names_giving_history FROM public.protected_action_links WHERE selector = $1",
          [selector],
        );

        expect(rows).toEqual([{ names_giving_history: true }]);
      });
    });

    it("waits for the first marked link to commit before refusing rollback", async () => {
      const { A } = await world();
      const email = newEmail("writing-link");
      const user = await login(email);

      await withDonorHost(async (host) => {
        await expectRollbackRefused(
          "al2671_registration_link_claims_record",
          "Registration links",
          isolateLink,
          async () => {
            await registrationLink(A, user, email, host, second);
          },
        );

        const result = await db.query(
          "SELECT names_giving_history FROM public.protected_action_links WHERE recipient_user_id = $1",
          [user],
        );

        expect(result.rows).toEqual([{ names_giving_history: true }]);
      });
    });
  },
);
