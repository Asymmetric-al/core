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
  verifiedOperator,
} from "../issue-2681/eve-human-commands-harness";
import type { Answer, Caller } from "../issue-2681/eve-human-commands-harness";
import { readRow, readRowId } from "../../../fixtures/pg-results";

const NOTE =
  "SELECT public.create_crm_note($1::uuid, $2::uuid, 'Call', $3, 'standard', $4, $5, NULL, NULL) AS r";

const LOCATION =
  "SELECT public.upsert_admin_location($1::uuid, $2::uuid, $3, 1, 2, $4, $5, NULL, 'draft') AS r";

const AUDIT =
  "SELECT public.append_eve_audit_event_for_session($1::uuid, $2::jsonb) AS r";

const RUN =
  "SELECT public.record_eve_governance_decision_for_session($1::uuid, $2::jsonb) AS r";

const NOT_FOUND = { code: "22023", hint: "linked_record_not_found" };

const spellings = (id: string) => [
  id.toUpperCase(),
  `{${id}}`,
  id.replaceAll("-", ""),
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the linked-record database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671: a note, a map marker and an Eve audit row link only to the organization's own records (real stack, every test rolled back)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function insertedId(sql: string, params: unknown[]) {
      return readRowId((await db.query(sql, params)).rows[0]);
    }

    async function records(tenant: string) {
      await db.query(
        "INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) VALUES ($1, $1, 'Links', 'US', 'usd', 'Links')",
        [tenant],
      );

      const party = (name: string) =>
        insertedId(
          "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, $2) RETURNING id",
          [tenant, name],
        );

      const donor = (status: string) =>
        party(`Donor ${status}`).then((partyId) =>
          insertedId(
            "INSERT INTO public.donors (tenant_id, party_id, name, status) VALUES ($1, $2, $3, $4) RETURNING id",
            [tenant, partyId, `Donor ${status}`, status],
          ),
        );

      return {
        donor: await donor("active"),
        inactiveDonor: await donor("inactive"),
        worker: await insertedId(
          "INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id) VALUES ($1, $2, $1) RETURNING id",
          [tenant, await party("Worker")],
        ),
        fund: await insertedId(
          "INSERT INTO public.funds (tenant_id, legal_entity_id, name) VALUES ($1, $1, 'Wells') RETURNING id",
          [tenant],
        ),
      };
    }

    async function world() {
      const A = await eveOrg(db, "Links A");
      const B = await eveOrg(db, "Links B");

      return {
        A,
        B,
        staff: await caller(db, A, "admin"),
        own: await records(A),
        other: await records(B),
      };
    }

    const said = ({ ok, code, message, hint }: Answer) => ({
      ok,
      code,
      message,
      hint,
    });

    async function sameRefusal(
      ask: (id: string) => Promise<Answer>,
      ids: string[],
      refusal: { code: string; hint?: string },
    ) {
      const answers: ReturnType<typeof said>[] = [];

      for (const id of ids) {
        answers.push(said(await ask(id)));
      }

      expect(answers).toEqual(answers.map(() => answers[0]));
      expect(answers[0]).toMatchObject({ ok: false, ...refusal });
    }

    async function withAndWithoutRowSecurity(check: () => Promise<void>) {
      for (const attribute of ["NOBYPASSRLS", "BYPASSRLS"]) {
        await db.query(`ALTER ROLE tenant_guard ${attribute}`);
        await db.query("DISCARD PLANS");
        await check();
      }
    }

    async function accepted(answer: Promise<Answer>) {
      const { ok, message, rows } = await answer;
      expect(ok, message ?? "").toBe(true);

      return readRow(rows[0]?.r);
    }

    const note = (
      who: Caller,
      linkedId: string | null,
      linkedType: string | null,
      key: string = randomUUID(),
      body = "Body",
    ) => asCaller(db, who, NOTE, [who.tenant, key, body, linkedId, linkedType]);

    const marker = (
      who: Caller,
      type: string,
      linkedId: string | null,
      id: string | null = null,
      title = "Marker",
    ) => asCaller(db, who, LOCATION, [who.tenant, id, title, type, linkedId]);

    it("accepts a CRM note about the organization's own donor or worker, whatever the record's status", () =>
      inTx(db, async () => {
        const { staff, own } = await world();

        for (const [linkedId, type] of [
          [own.donor, "donor_profile"],
          [own.inactiveDonor, "donor_profile"],
          [own.donor, "organization"],
          [own.worker, "missionary_profile"],
          [own.donor, null],
          [own.worker, null],
          [null, "donor_profile"],
          [null, null],
        ] as const) {
          const reply = await accepted(note(staff, linkedId, type));
          expect(reply.note).toMatchObject({ linked_record_id: linkedId });
        }
      }));

    it("reads every spelling of an ID that Postgres reads, and refuses another organization's record and a broken ID in each", () =>
      inTx(db, async () => {
        const { staff, own, other } = await world();

        for (const id of spellings(own.donor)) {
          const reply = await accepted(note(staff, id, "donor_profile"));
          expect(reply.note).toMatchObject({ linked_record_id: id });
        }

        for (const id of spellings(own.worker)) {
          expect(
            (await accepted(marker(staff, "missionary", id))).linked_id,
          ).toBe(id);
        }

        await sameRefusal(
          (id) => note(staff, id, "donor_profile"),
          [...spellings(other.donor), `{${own.donor}`, `${own.donor}0`],
          NOT_FOUND,
        );
        await sameRefusal(
          (id) => marker(staff, "missionary", id),
          [...spellings(other.worker), `{${own.worker}`, `${own.worker}0`],
          NOT_FOUND,
        );
      }));

    it("gives one refusal for a CRM note about another organization's record, an unknown one, one of another kind and an ID that is no ID", () =>
      inTx(db, async () => {
        const { A, staff, own, other } = await world();

        await withAndWithoutRowSecurity(async () => {
          for (const [type, foreign, wrongKind] of [
            ["donor_profile", other.donor, own.worker],
            ["organization", other.donor, own.worker],
            ["missionary_profile", other.worker, own.donor],
            [null, other.donor, own.fund],
          ] as const) {
            await sameRefusal(
              (id) => note(staff, id, type),
              [foreign, randomUUID(), wrongKind, "donor-1"],
              NOT_FOUND,
            );
          }
        });

        expect(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.crm_notes WHERE tenant_id = $1",
              [A],
            )
          ).rows,
        ).toEqual([{ n: 0 }]);
      }));

    it("still answers a repeated submission of a note stored before its link was checked, and keeps that note readable", () =>
      inTx(db, async () => {
        const { A, staff, own, other } = await world();
        const key = randomUUID();

        const first = await accepted(
          note(staff, own.donor, "donor_profile", key),
        );

        const stored = readRowId(first.note);
        await db.query(
          "UPDATE public.crm_notes SET linked_record_id = $2 WHERE id = $1",
          [stored, other.donor],
        );

        await expect(
          accepted(note(staff, other.donor, "donor_profile", key)),
        ).resolves.toMatchObject({ duplicate: true, note: { id: stored } });
        expect(
          said(await note(staff, other.donor, "donor_profile", key, "Else")),
        ).toMatchObject({ ok: false, code: "23505" });
        expect(
          JSON.stringify(
            (
              await asCaller(
                db,
                staff,
                "SELECT public.crm_notes_page($1::uuid, NULL, 'createdAt', true, 0, 50) AS r",
                [A],
              )
            ).rows,
          ),
        ).toContain(stored);
      }));

    it("links a map marker only to the organization's own worker or project, on a new marker and on a changed one", () =>
      inTx(db, async () => {
        const { staff, own, other } = await world();

        await withAndWithoutRowSecurity(async () => {
          for (const [type, mine, foreign, wrongKind] of [
            ["missionary", own.worker, other.worker, own.fund],
            ["project", own.fund, other.fund, own.worker],
          ] as const) {
            const saved = await accepted(marker(staff, type, mine));
            expect(saved.linked_id).toBe(mine);
            const refused = [foreign, randomUUID(), wrongKind, "worker-1"];
            await sameRefusal(
              (id) => marker(staff, type, id),
              refused,
              NOT_FOUND,
            );
            await sameRefusal(
              (id) => marker(staff, type, id, readRowId(saved)),
              refused,
              NOT_FOUND,
            );
          }
        });

        for (const type of ["custom", "partner"]) {
          expect(
            (await accepted(marker(staff, type, other.worker))).linked_id,
          ).toBeNull();
        }
      }));

    it("keeps a marker with an old link readable and editable, and checks the link once it or the marker's kind changes", () =>
      inTx(db, async () => {
        const { A, staff, own, other } = await world();

        const id = await insertedId(
          "INSERT INTO public.locations (tenant_id, title, lat, lng, type, linked_id, status) VALUES ($1, 'Old', 1, 2, 'missionary', $2, 'draft') RETURNING id",
          [A, other.worker],
        );

        expect(
          (
            await asCaller(
              db,
              staff,
              "SELECT linked_id FROM public.locations WHERE id = $1",
              [id],
            )
          ).rows,
        ).toEqual([{ linked_id: other.worker }]);
        await expect(
          accepted(marker(staff, "missionary", other.worker, id, "Renamed")),
        ).resolves.toMatchObject({ title: "Renamed", linked_id: other.worker });
        await sameRefusal(
          (type) => marker(staff, type, other.worker, id),
          ["project"],
          NOT_FOUND,
        );
        expect(
          (await accepted(marker(staff, "missionary", own.worker, id)))
            .linked_id,
        ).toBe(own.worker);
      }));

    const decision = (id: string, reason: string) =>
      JSON.stringify({
        id,
        action: "links.checked",
        decision: "allowed",
        reason,
        status: "started",
      });

    async function runs() {
      const A = await eveOrg(db, "Runs A");
      const B = await eveOrg(db, "Runs B");
      const mine = await verifiedOperator(db, A);
      const theirs = await verifiedOperator(db, B);
      const [ownRun, otherRun] = [randomUUID(), randomUUID()];

      for (const [who, id] of [
        [mine, ownRun],
        [theirs, otherRun],
      ] as const) {
        const answer = await asCaller(db, who, RUN, [
          who.tenant,
          decision(id, "first"),
        ]);

        expect(answer.ok, answer.message ?? "").toBe(true);
      }

      return { A, B, mine, ownRun, otherRun };
    }

    it("records an Eve audit row only for the organization's own run", () =>
      inTx(db, async () => {
        const { A, mine, ownRun, otherRun } = await runs();

        const audit = (runId: string | null) =>
          asCaller(db, mine, AUDIT, [
            A,
            JSON.stringify({
              runId,
              action: "links.checked",
              policyId: "links",
              policyStatus: "ready",
              result: "succeeded",
              decisionSummary: "Checked",
            }),
          ]);

        expect((await accepted(audit(ownRun))).run_id).toBe(ownRun);
        expect((await accepted(audit(null))).run_id).toBeNull();
        await withAndWithoutRowSecurity(() =>
          sameRefusal(audit, [otherRun, randomUUID()], { code: "P0002" }),
        );
      }));

    it("changes only the organization's own Eve run, with row security and without it", () =>
      inTx(db, async () => {
        const { A, B, mine, ownRun, otherRun } = await runs();

        await withAndWithoutRowSecurity(async () => {
          const reason = randomUUID();
          expect(
            (await asCaller(db, mine, RUN, [A, decision(ownRun, reason)])).ok,
          ).toBe(true);
          expect(
            said(
              await asCaller(db, mine, RUN, [A, decision(otherRun, reason)]),
            ),
          ).toMatchObject({ ok: false, code: "42501" });
          expect(
            (
              await db.query(
                "SELECT id, tenant_id, decision_reason FROM public.eve_run_summaries WHERE id = ANY ($1::uuid[]) ORDER BY tenant_id = $2 DESC",
                [[ownRun, otherRun], A],
              )
            ).rows,
          ).toEqual([
            { id: ownRun, tenant_id: A, decision_reason: reason },
            { id: otherRun, tenant_id: B, decision_reason: "first" },
          ]);
        });
      }));
  },
);
