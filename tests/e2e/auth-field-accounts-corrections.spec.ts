import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";

import {
  accessible,
  press,
  withPracticeOpening,
} from "./helpers/field-accounts-start";
import { withOwner } from "./helpers/request-scope-reads";

const CORRECTIONS = "/api/admin/field-accounts/opening-corrections";

test("Finance checks a late gift by keyboard and recovers a lost correction receipt", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(900_000);
  test.skip(
    test.info().project.name !== "auth-mail-admin",
    "Requires a real Mission Control session.",
  );

  await withPracticeOpening(
    page,
    baseURL,
    async ({ start, env, tenant, legalEntityId, donorId, fundId, label }) => {
      const earlier = page.getByRole("region", { name: "Earlier gifts" });
      await expect(earlier).toHaveCount(0);
      await press(page, start);
      await expect(
        page
          .getByRole("status")
          .filter({ hasText: "USD Field Accounts started at zero" }),
      ).toBeFocused();

      const gift = randomUUID();
      await withOwner(env, async (db) => {
        await db.query("BEGIN");
        await db.query(
          `INSERT INTO public.posted_gifts
           (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
            amount, currency, gift_date, receipt_eligibility, posted_by_mode)
         VALUES ($1::uuid, $2, 'manual:' || $1::uuid::text, 'manual', $3, $4,
                 7319, 'usd', '2026-02-25', 'eligible', 'human')`,
          [gift, tenant, donorId, legalEntityId],
        );
        await db.query(
          `INSERT INTO public.posted_gift_lines
           (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount)
         VALUES ($1, $2, $3, 'usd', 1, $4, 7319)`,
          [tenant, gift, legalEntityId, fundId],
        );
        await db.query("COMMIT");
      });

      await press(
        page,
        page.getByRole("button", { name: "Refresh", exact: true }),
      );
      await expect(earlier).toContainText(label);
      await expect(earlier).toContainText("$73.19");
      await expect(earlier).not.toContainText(gift);
      await accessible(page);

      let submitted = 0;
      let acceptedStatus = 0;
      await page.route(
        (url) => url.pathname === CORRECTIONS,
        async (route) => {
          if (route.request().method() !== "POST") {
            await route.continue();

            return;
          }

          submitted += 1;

          if (submitted === 1) {
            const accepted = await route.fetch();
            acceptedStatus = accepted.status();
            await route.abort("connectionclosed");

            return;
          }

          await route.continue();
        },
      );

      await press(
        page,
        earlier.getByRole("button", { name: "Record correction" }),
      );

      const notice = earlier.getByRole("status");
      await expect(notice).toContainText("couldn’t confirm");
      expect(acceptedStatus).toBe(200);
      await expect(notice).toBeFocused();
      await accessible(page);
      await press(
        page,
        earlier.getByRole("button", { name: "Try the same correction" }),
      );
      await expect(notice).toContainText("Correction recorded");
      await expect(notice).toBeFocused();
      await expect(earlier).toContainText("No earlier gifts need review.");
      await expect(earlier).not.toContainText(label);
      expect(submitted).toBe(2);
      await accessible(page);

      await withOwner(env, async (db) => {
        const { rows } = await db.query(
          `SELECT e.amount_minor::text AS amount, c.version::int AS version
           FROM private.field_account_opening_successors AS c
           JOIN private.field_account_opening_corrections AS x USING (tenant_id, command_id)
           JOIN private.field_account_entries AS e USING (tenant_id, occurrence_id)
          WHERE c.tenant_id = $1 AND c.posted_gift_id = $2 AND e.field_account_id IS NOT NULL`,
          [tenant, gift],
        );

        expect(rows).toEqual([{ amount: "7319", version: 1 }]);
      });
    },
  );
});
