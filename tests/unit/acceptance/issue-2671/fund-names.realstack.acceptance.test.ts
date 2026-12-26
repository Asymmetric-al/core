import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  caller,
  eveOrg,
  inTx,
} from "../issue-2681/eve-human-commands-harness";
import type { Answer, Caller } from "../issue-2681/eve-human-commands-harness";
import { readRow, readRowId } from "../../../fixtures/pg-results";

const NAME_REFUSAL = {
  ok: false,
  code: "23514",
  message: "This fund name cannot be used. Choose one without a person's name.",
};

const NOTE_REFUSAL = {
  ok: false,
  code: "23514",
  message:
    "This public note cannot be used. Write one without a person's name.",
};

type Rule = {
  level?: string;
  alias?: string;
  doNotPublish?: boolean;
  legalName?: string;
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the fund-name database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: an organization fund's name and public note do not carry a withheld worker name (real stack, every test rolled back)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    const insertedId = async (sql: string, params: unknown[]) =>
      readRowId((await db.query(sql, params)).rows[0]);

    async function organization(label: string) {
      const tenant = await eveOrg(db, label);
      await db.query(
        "INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) VALUES ($1, $1, 'Funds', 'US', 'usd', 'Funds')",
        [tenant],
      );

      return { tenant, staff: await caller(db, tenant, "admin") };
    }

    async function worker(tenant: string, name: string, rule: Rule = {}) {
      const level = rule.level ?? "restricted";
      const alias = level === "restricted" ? "Birch Grove" : null;

      const party = await insertedId(
        "INSERT INTO public.parties (tenant_id, display_name, security_level, public_alias, do_not_publish) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [tenant, name, level, rule.alias ?? alias, rule.doNotPublish ?? false],
      );

      if (rule.legalName) {
        await db.query(
          "INSERT INTO private.party_restricted (tenant_id, party_id, legal_name) VALUES ($1, $2, $3)",
          [tenant, party, rule.legalName],
        );
      }

      return await insertedId(
        "INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id) VALUES ($1, $2, $1) RETURNING id",
        [tenant, party],
      );
    }

    const create = (
      who: Caller,
      name: string,
      note: string | null = null,
      visibility = "listed",
    ) =>
      asCaller(
        db,
        who,
        "SELECT public.create_organization_fund($1::uuid, NULL, $2, 'unrestricted', $3, $4) AS r",
        [who.tenant, name, visibility, note],
      );

    const update = (
      who: Caller,
      fund: string,
      name: string | null,
      note: string | null = null,
    ) =>
      asCaller(
        db,
        who,
        "SELECT public.update_organization_fund($1::uuid, $2::uuid, $3, $4, NULL, false) AS r",
        [who.tenant, fund, name, note],
      );

    const show = (who: Caller, fund: string, visibility: string) =>
      asCaller(
        db,
        who,
        "SELECT public.set_organization_fund_visibility($1::uuid, $2::uuid, $3, 'Season ended') AS r",
        [who.tenant, fund, visibility],
      );

    const list = (who: Caller) =>
      asCaller(db, who, "SELECT * FROM public.fund_names_to_review()");

    const said = ({ ok, code, message }: Answer) => ({ ok, code, message });

    async function saved(answer: Promise<Answer>) {
      const { ok, message, rows } = await answer;
      expect(ok, message ?? "").toBe(true);

      return readRow(rows[0]?.r);
    }

    const storedFund = (tenant: string, name: string, note: string | null) =>
      insertedId(
        "INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, public_visibility, public_note, is_active) VALUES ($1, $1, $2, 'organization', 'hidden', $3, true) RETURNING id",
        [tenant, name, note],
      );

    it("refuses a new fund whose name or public note contains a withheld name, however it is written", () =>
      inTx(db, async () => {
        const { tenant, staff } = await organization("Fund names A");
        await worker(tenant, "Rówan Realname", { alias: "Cedar Tree" });
        await worker(tenant, "Heron Highname", {
          level: "high_risk",
          alias: "Still Water",
        });
        await worker(tenant, "Maple Leaf", {
          level: "standard",
          alias: "Quiet Alias",
          doNotPublish: true,
          legalName: "Maple Q. Legalname",
        });

        for (const name of [
          "Rowan Realname support",
          "Wells with ROWAN-REALNAME",
          "Heron Highname support",
          "Maple Leaf",
          "Maple Q Legalname outreach",
          "Quiet Alias travel",
        ]) {
          expect(said(await create(staff, name)), name).toEqual(NAME_REFUSAL);
          expect(said(await create(staff, "Wells", `For ${name}.`))).toEqual(
            NOTE_REFUSAL,
          );
        }

        for (const name of [
          "Cedar Tree support",
          "Realname Wells",
          "Rowan Realnames",
          "Maple syrup",
        ]) {
          expect((await saved(create(staff, name, name))).name).toBe(name);
        }
      }));

    it("checks no name that may be shown, no name of another organization and no name of a worker's own fund", () =>
      inTx(db, async () => {
        const { tenant, staff } = await organization("Fund names B");
        const other = await organization("Fund names C");
        await worker(tenant, "Open Worker", { level: "standard" });
        await worker(tenant, "Careful Worker", { level: "sensitive" });
        await worker(other.tenant, "Rowan Realname");
        await worker(other.tenant, "Rowan Second", {
          alias: "Quiet Harbour",
          doNotPublish: true,
        });
        await worker(tenant, "Hope");
        await worker(tenant, "Radio Voice", { alias: "Radio Voice" });
        const hidden = await worker(tenant, "Hidden Person");
        await db.query(
          "INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id) VALUES ($1, $1, 'General Support', $2)",
          [tenant, hidden],
        );

        for (const name of [
          "Open Worker support",
          "Careful Worker support",
          "Rowan Realname support",
          "Quiet Harbour support",
          "Hope wells",
          "Radio Voice support",
          "General Support Fund",
        ]) {
          expect((await saved(create(staff, name))).name).toBe(name);
        }

        expect((await list(staff)).rows).toEqual([]);
      }));

    it("checks an older fund only when the text changes or the fund becomes public", () =>
      inTx(db, async () => {
        const { tenant, staff } = await organization("Fund names D");
        const fund = await storedFund(tenant, "Rowan Realname support", null);

        const noted = await storedFund(
          tenant,
          "Clean water",
          "With Rowan Realname",
        );

        await worker(tenant, "Rowan Realname");
        await expect(
          saved(update(staff, noted, "Clean wells")),
        ).resolves.toMatchObject({
          name: "Clean wells",
          public_note: "With Rowan Realname",
        });
        expect(said(await show(staff, noted, "listed"))).toEqual(NOTE_REFUSAL);

        await expect(
          saved(update(staff, fund, "Rowan Realname support", "Clean water")),
        ).resolves.toMatchObject({
          name: "Rowan Realname support",
          public_note: "Clean water",
        });
        expect(
          said(await update(staff, fund, "Rowan Realname project")),
        ).toEqual(NAME_REFUSAL);
        expect(
          said(await update(staff, fund, null, "With Rowan Realname")),
        ).toEqual(NOTE_REFUSAL);

        for (const visibility of ["listed", "direct_link_only"]) {
          expect(said(await show(staff, fund, visibility))).toEqual(
            NAME_REFUSAL,
          );
        }

        await saved(show(staff, fund, "hidden"));
        await saved(update(staff, fund, "Cedar support"));
        await saved(show(staff, fund, "listed"));
        await db.query(
          "UPDATE public.funds SET name = 'Rowan Realname support' WHERE id = $1",
          [fund],
        );
        await saved(show(staff, fund, "listed"));
        expect(said(await show(staff, fund, "direct_link_only"))).toEqual(
          NAME_REFUSAL,
        );
        await saved(show(staff, fund, "hidden"));
      }));

    it("lists the existing organization funds with such a text to a holder of the safety capability, and to no one else", () =>
      inTx(db, async () => {
        const { tenant, staff } = await organization("Fund names E");
        const other = await organization("Fund names F");
        const rowan = await worker(tenant, "Rowan Realname");
        const maple = await worker(tenant, "Maple Leaf");
        const inName = await storedFund(tenant, "Rowan Realname wells", null);

        const inBoth = await storedFund(
          tenant,
          "Rowan Realname and Maple Leaf",
          "Thank you, Maple Leaf!",
        );

        const inNote = await storedFund(tenant, "Wells", "With Maple Leaf");
        await storedFund(tenant, "Cedar", null);
        await storedFund(other.tenant, "Rowan Realname wells", null);
        await db.query(
          "INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id) VALUES ($1, $1, 'Rowan Realname', $2)",
          [tenant, rowan],
        );
        await db.query(
          "UPDATE public.funds SET is_active = false WHERE id = $1",
          [inNote],
        );

        const { ok, message, rows } = await list(staff);
        expect(ok, message ?? "").toBe(true);
        expect(rows).toHaveLength(3);
        expect(rows).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              fund_id: inName,
              fund_name: "Rowan Realname wells",
              public_visibility: "hidden",
              is_active: true,
              in_name: true,
              in_public_note: false,
              assignment_ids: [rowan],
            }),
            expect.objectContaining({
              fund_id: inBoth,
              in_name: true,
              in_public_note: true,
              assignment_ids: [rowan, maple].sort(),
            }),
            expect.objectContaining({
              fund_id: inNote,
              is_active: false,
              in_name: false,
              in_public_note: true,
              assignment_ids: [maple],
            }),
          ]),
        );
        expect((await list(other.staff)).rows).toEqual([]);

        for (const kind of ["staff", "donor", "missionary"] as const) {
          expect(
            said(await list(await caller(db, tenant, kind))),
          ).toMatchObject({ ok: false, code: "42501" });
        }
      }));

    it("answers a command only about the organization the command runs for", () =>
      inTx(db, async () => {
        const { tenant } = await organization("Fund names H");
        const other = await organization("Fund names I");
        await worker(tenant, "Rowan Realname");
        await db.query("SET LOCAL ROLE tenant_guard");
        await db.query(
          "SELECT set_config('app.current_tenant_id', $1::text, true)",
          [other.tenant],
        );
        await expect(
          db.query(
            "SELECT private.refuse_worker_name_in_fund($1::uuid, 'Rowan Realname', NULL)",
            [tenant],
          ),
        ).rejects.toMatchObject({ code: "42501" });
      }));

    it("changes no stored name: the refusals leave the fund and its history as they were", () =>
      inTx(db, async () => {
        const { tenant, staff } = await organization("Fund names G");
        const fund = await storedFund(tenant, "Wells", null);
        await worker(tenant, "Rowan Realname");

        const state = async () =>
          (
            await db.query<{ funds: unknown; audits: number; logs: number }>(
              "SELECT (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.id) FROM public.funds AS f WHERE f.tenant_id = $1) AS funds, (SELECT count(*)::int FROM public.audit_logs AS a WHERE a.tenant_id = $1) AS audits, (SELECT count(*)::int FROM public.crm_command_logs AS l WHERE l.tenant_id = $1) AS logs",
              [tenant],
            )
          ).rows;

        const before = await state();
        await create(staff, `Rowan Realname ${randomUUID()}`);
        await update(staff, fund, "Rowan Realname");
        await expect(state()).resolves.toEqual(before);
      }));
  },
);
