import {
  EXPORT_ACTIONS,
  items,
  signedInCare,
  url,
} from "./sealed-care.postgrest-fixture";
import type { Ask, Handler, Name } from "./sealed-care.postgrest-fixture";
import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { GET as getRecords } from "../../../../packages/api/src/admin/crm";
import { GET as getRecord } from "../../../../packages/api/src/admin/crm/detail";
import { GET as getNotes } from "../../../../packages/api/src/admin/crm/notes";
import { GET as getRelationships } from "../../../../packages/api/src/admin/crm/relationships";
import { GET as exportCrmReport } from "../../../../packages/api/src/admin/crm/reports/export";
import { GET as getDashboard } from "../../../../packages/api/src/admin/member-care/dashboard";
import { GET as getDirectory } from "../../../../packages/api/src/admin/member-care/directory";
import { GET as getDetail } from "../../../../packages/api/src/admin/member-care/directory-detail";
import {
  DELETE as endEmergency,
  GET_REVIEWS as getReviews,
  POST as startEmergency,
  POST_REVIEW as postReview,
} from "../../../../packages/api/src/admin/member-care/emergency-access";
import {
  GET as getCase,
  GET_LOG as getLog,
  GET_PEOPLE as getPeople,
  PATCH as patchCase,
  POST_ENTRY as postEntry,
  POST_TAKE_OVER as postTakeOver,
  PUT_PERSON as putPerson,
} from "../../../../packages/api/src/admin/member-care/sealed-case";
import { GET as getCases } from "../../../../packages/api/src/admin/member-care/sealed-cases";
import { GET as getMissionaries } from "../../../../packages/api/src/admin/missionary-directory";
import { GET as exportSupportReport } from "../../../../packages/api/src/admin/support-hub/report-export";
import { SUPPORT_REPORT_SLICES } from "../../../../packages/api/src/admin/support-hub/report-series";
import {
  GET as getWorkers,
  GET_RECORD as getWorker,
} from "../../../../packages/api/src/admin/workers/read";
import { readRow, readRowId, readRows } from "../../../fixtures/pg-results";

const REASON = "She called in tears and nobody on the team can be reached.";
const NOTE = "Lantern-note";
const OUTSIDE = ["outsider", "administrator", "finance"] as const;

describe.skipIf(!url && process.env.MEMBER_CARE_IT_REQUIRED !== "1")(
  "AL-2899: what a colleague outside a sealed case reads through the routes (PostgREST)",
  () => {
    const {
      actor,
      ask,
      clear,
      clearCases,
      db,
      ok,
      openCaseWithCounselor,
      plain,
      privileged,
      sharedRows,
      tenant,
      worker,
    } = signedInCare((path) => path === "/rest/v1/rpc/record_export_audit");

    async function signInFreshly(name: Name) {
      await db.query(
        `insert into private.staff_sessions (session_id, last_seen_at)
         select id, clock_timestamp() from auth.sessions where user_id = $1
         on conflict (session_id) do update set last_seen_at = excluded.last_seen_at`,
        [actor(name).userId],
      );
      await db.query(
        `insert into private.staff_session_proofs (session_id, tenant_id, proved_at, method)
         select id, $2, clock_timestamp(), 'password' from auth.sessions where user_id = $1`,
        [actor(name).userId, tenant],
      );
    }

    async function forgetFreshSignIn(name: Name) {
      await db.query(
        `delete from private.staff_session_proofs
          where session_id in (select id from auth.sessions where user_id = $1)`,
        [actor(name).userId],
      );
    }

    async function exportAudits(name: Name) {
      const { rows } = await db.query(
        `select action, resource_type, resource_id, details
           from public.audit_logs
          where tenant_id = $1 and user_id = $2 and action = any($3)
          order by created_at, id`,
        [tenant, actor(name).userId, EXPORT_ACTIONS],
      );

      return readRows(rows);
    }

    async function everythingExportedBy(name: Name) {
      const audited = (await exportAudits(name)).length;
      const files: [string, Awaited<ReturnType<typeof ask>>][] = [];
      await signInFreshly(name);

      try {
        for (const slice of ["missionaries", "donors", "funds"]) {
          files.push([
            `CRM export of ${slice}`,
            await ask(name, exportCrmReport, { search: `?slice=${slice}` }),
          ]);
        }

        for (const slice of SUPPORT_REPORT_SLICES) {
          for (const format of ["csv", "json"]) {
            files.push([
              `Support export of ${slice} as ${format}`,
              await ask(name, exportSupportReport, {
                search: `?slice=${slice}&format=${format}&from=2026-11-01T00:00:00Z&to=2100-01-01T00:00:00Z`,
              }),
            ]);
          }
        }
      } finally {
        await forgetFreshSignIn(name);
      }

      for (const [file, { status, answer }] of files) {
        expect(status, `${name}: ${file}`).toBe(200);

        if (file.endsWith("as json")) {
          const counted = items(answer.buckets).filter(
            ({ value, secondary }) => Number(value) + Number(secondary) > 0,
          );

          expect(counted, `${name}: ${file} is empty`).not.toHaveLength(0);
        }
      }

      const written = (await exportAudits(name)).slice(audited);
      expect(written).toHaveLength(files.length);

      return [...files, ["audit rows of the exports", written] as const];
    }

    async function everythingSeenBy(name: Name) {
      return new Map<string, object>([
        ["dashboard", await ask(name, getDashboard)],
        ["directory", await ask(name, getDirectory)],
        ["worker", await ask(name, getDetail)],
        ["other worker", await ask(name, getDetail, { id: plain })],
        ["sealed cases", await ask(name, getCases)],
        ["other sealed cases", await ask(name, getCases, { id: plain })],
        ["reviews", await ask(name, getReviews)],
        ["relationships", await ask(name, getRelationships)],
        ["CRM records", await ask(name, getRecords)],
        [
          "CRM search for the case",
          await ask(name, getRecords, { search: "?q=Lantern" }),
        ],
        [
          "CRM search for the worker",
          await ask(name, getRecords, { search: "?q=Wyn" }),
        ],
        ["CRM record", await ask(name, getRecord)],
        ["CRM notes", await ask(name, getNotes)],
        ["missionaries", await ask(name, getMissionaries)],
        ["workers", await ask(name, getWorkers)],
        ["worker record", await ask(name, getWorker)],
        ...(await everythingExportedBy(name)),
      ]);
    }

    async function seedSupport() {
      const seeds = [
        `insert into public.support_inboxes (tenant_id, id, name, inbound_address, from_address, from_name)
         values ($1, 'inbox', 'Help', 'help@example.test', 'help@example.test', 'Help')`,
        `insert into public.support_agents (tenant_id, id, name, email)
         values ($1, 'agent', 'Avery Agent', 'avery@example.test')`,
        `insert into public.support_teams (tenant_id, id, name, slug, initials)
         values ($1, 'team', 'Donor help', 'donor-help', 'DH')`,
        `insert into public.support_labels (tenant_id, id, name, slug)
         values ($1, 'label', 'Receipts', 'receipts')`,
        `insert into public.support_conversations
           (tenant_id, id, inbox_id, subject, status, external_contact_email, assignee_agent_id, team_id,
            created_at, first_message_at, last_message_at, last_customer_message_at, last_message_direction,
            first_responded_at, resolved_at, snoozed_until)
         select $1, status, 'inbox', 'Receipt', status, 'dana@example.test', 'agent', 'team',
                sent, sent, sent, '2099-01-01', direction, answered, resolved, snoozed
           from (values
             ('open', timestamptz '2026-11-20 10:00Z', 'inbound', null::timestamptz, null::timestamptz, null::timestamptz),
             ('snoozed', '2026-11-21 10:00Z', 'outbound', '2026-11-21 11:00Z', null, '2099-01-01'),
             ('resolved', '2026-11-22 10:00Z', 'outbound', '2026-11-22 11:00Z', '2026-11-22 12:00Z', null)
           ) as seed(status, sent, direction, answered, resolved, snoozed)`,
        `insert into public.support_conversation_labels (tenant_id, conversation_id, label_id)
         values ($1, 'open', 'label')`,
        `insert into public.support_messages
           (tenant_id, id, conversation_id, type, direction, delivery_state, author, body, posted_at)
         values ($1, 'asked', 'resolved', 'email', 'inbound', 'delivered', '{"id": "donor"}', '{"text": "Hi"}', '2026-11-22 10:00Z'),
                ($1, 'answered', 'resolved', 'email', 'outbound', 'sent', '{"id": "agent"}', '{"text": "Hi"}', '2026-11-22 11:00Z')`,
      ];

      for (const seed of seeds) {
        await db.query(seed, [tenant]);
      }
    }

    beforeAll(async () => {
      const donor = randomUUID();
      await seedSupport();

      await db.query(
        `insert into public.member_care_activities (tenant_id, missionary_id, type, description, author_user_id, occurred_at)
         values ($1, $2, 'check_in', 'Called', $3, '2026-11-15T10:00:00Z')`,
        [tenant, worker, actor("lead").userId],
      );
      await db.query(
        `insert into public.donors (id, name, tenant_id, party_id)
         values ($1, 'Dana Donor', $2, public.donor_party_for_insert($2, null, 'Dana Donor', null))`,
        [donor, tenant],
      );
      await db.query(
        `insert into public.donations (tenant_id, donor_id, missionary_id, amount, status, gift_date)
         values ($1, $2, $3, 7319, 'completed', '2026-11-16')`,
        [tenant, donor, worker],
      );
    }, 60_000);

    afterEach(() => clearCases());

    afterAll(async () => {
      for (const table of [
        "public.member_care_activities",
        "public.communication_events",
        "public.support_inboxes",
        "public.support_agents",
        "public.support_teams",
        "public.support_labels",
        "public.donations",
        "public.donors",
      ]) {
        await clear(table);
      }
    }, 60_000);

    it("answers every care, worker, CRM, search and export read the same before and after a case, adds no row to the shared logs, and shows only its participants the case", async () => {
      const before = new Map<Name, Map<string, object>>();

      for (const name of OUTSIDE) {
        before.set(name, await everythingSeenBy(name));
      }

      const seen = (name: Name) =>
        Object.fromEntries<object>(before.get(name) ?? []);

      expect(seen("outsider")).toMatchObject({
        dashboard: { status: 200, answer: { personnelTotal: 2 } },
        directory: { status: 200 },
        worker: { status: 200 },
        "sealed cases": { answer: { cases: [], emergency: null } },
        reviews: { answer: { reviews: [] } },
      });
      expect(seen("administrator")).toMatchObject({
        dashboard: { status: 403 },
        "sealed cases": { status: 403 },
        reviews: { status: 403 },
        "CRM records": { status: 200 },
        relationships: { status: 200 },
        workers: { status: 200 },
        "worker record": { status: 200 },
      });
      expect(seen("finance")).toMatchObject({
        dashboard: { status: 403 },
        "sealed cases": { status: 403 },
        reviews: { status: 403 },
      });

      for (const name of OUTSIDE) {
        const { answer } = readRow(seen(name)["CRM export of missionaries"]);
        expect(readRow(answer).file).toMatch(/"Wyn Worker","7319"/);
      }

      const leadBefore = await ask("lead", getDashboard);
      const shared = await sharedRows(OUTSIDE);

      const caseId = await openCaseWithCounselor();
      await ok("counselor", postEntry, {
        id: caseId,
        method: "POST",
        body: { content: NOTE, requestId: randomUUID() },
      });

      const read = await ok("lead", getCase, { id: caseId });
      expect(items(read.entries).map((entry) => entry.content)).toEqual([NOTE]);
      expect(items(read.people)).toHaveLength(2);

      const log = await ok("lead", getLog, { id: caseId });
      expect(items(log.items).map((item) => item.action)).toEqual([
        "case_opened",
        "entry_added",
        "participant_added",
        "case_started",
      ]);

      const candidates = await ok("lead", getPeople, { id: caseId });
      expect(items(candidates.people).map((one) => one.user_id)).toEqual([
        actor("outsider").userId,
      ]);

      for (const name of OUTSIDE) {
        const after = await everythingSeenBy(name);
        expect(after).toEqual(before.get(name));
        expect(JSON.stringify([...after])).not.toMatch(/Lantern/);
      }

      await expect(ask("lead", getDashboard)).resolves.toEqual(leadBefore);
      await expect(sharedRows(OUTSIDE)).resolves.toEqual(shared);
      expect(privileged).not.toHaveBeenCalled();
    }, 120_000);

    it("answers a case id like an id that belongs to nothing, on every case route", async () => {
      const caseId = await openCaseWithCounselor();

      const calls: [Handler, Ask, number][] = [
        [getCase, {}, 404],
        [getCase, { search: "?before=2" }, 404],
        [getLog, {}, 404],
        [getPeople, {}, 404],
        [patchCase, { method: "PATCH", body: { closed: true } }, 404],
        [
          postEntry,
          {
            method: "POST",
            body: { content: "Hello", requestId: randomUUID() },
          },
          404,
        ],
        [
          putPerson,
          {
            method: "PUT",
            body: { userId: actor("outsider").userId, careRole: "lead" },
          },
          404,
        ],
        [postTakeOver, { method: "POST" }, 404],
        [postReview, { method: "POST", body: { note: "Read it" } }, 404],
        [endEmergency, { method: "DELETE" }, 200],
      ];

      for (const [handler, options, status] of calls) {
        const sealed = await ask("outsider", handler, {
          ...options,
          id: caseId,
        });

        const unknown = await ask("outsider", handler, {
          ...options,
          id: randomUUID(),
        });

        expect(sealed).toEqual(unknown);
        expect(sealed.status).toBe(status);
      }
    }, 60_000);

    it("opens the case in an emergency only after a fresh sign-in, tells its people, and leaves the shared numbers and audit log alone", async () => {
      const caseId = await openCaseWithCounselor();

      const start = {
        method: "POST",
        body: { reason: REASON, requestId: randomUUID() },
      };

      const dashboard = await ask("outsider", getDashboard);
      const shared = await sharedRows();

      await expect(
        ask("outsider", startEmergency, start),
      ).resolves.toMatchObject({
        status: 403,
        answer: { code: "FRESH_PROOF_REQUIRED" },
      });

      await signInFreshly("outsider");

      const started = await ok("outsider", startEmergency, start);
      expect(started.opened).toBe(1);

      const list = await ok("outsider", getCases);
      expect(readRowId(items(list.cases)[0])).toBe(caseId);
      const opened = await ok("outsider", getCase, { id: caseId });
      expect(opened.standing).toBe("emergency");
      await expect(
        ask("outsider", postEntry, {
          id: caseId,
          method: "POST",
          body: { content: "Hello", requestId: randomUUID() },
        }),
      ).resolves.toMatchObject({
        status: 403,
        answer: { code: "SEALED_CARE_READ_ONLY" },
      });

      for (const name of ["lead", "counselor"] as const) {
        const { reviews } = await ok(name, getReviews);
        expect(items(reviews)).toMatchObject([
          { reason: REASON, case_id: caseId },
        ]);
      }

      const seenByLead = await ok("lead", getCase, { id: caseId });
      expect(items(seenByLead.emergency_people)).toMatchObject([
        { is_you: false },
      ]);
      await expect(
        ask("outsider", postTakeOver, { id: caseId, method: "POST" }),
      ).resolves.toMatchObject({
        status: 409,
        answer: { code: "SEALED_CARE_HAS_LEAD" },
      });
      await expect(ok("outsider", getReviews)).resolves.toEqual({
        reviews: [],
      });
      await ok("outsider", endEmergency, {
        id: readRowId(started),
        method: "DELETE",
      });
      await expect(
        ask("outsider", getCase, { id: caseId }),
      ).resolves.toMatchObject({ status: 404 });

      const { reviews } = await ok("counselor", getReviews);
      await ok("counselor", postReview, {
        id: readRowId(items(reviews)[0]),
        method: "POST",
        body: { note: "Asked and thanked them", sawTakeOver: false },
      });
      await expect(ok("lead", getReviews)).resolves.toEqual({ reviews: [] });
      await ok("lead", patchCase, {
        id: caseId,
        method: "PATCH",
        body: { closed: true },
      });
      await expect(
        ask("lead", postEntry, {
          id: caseId,
          method: "POST",
          body: { content: "Hello", requestId: randomUUID() },
        }),
      ).resolves.toMatchObject({
        status: 409,
        answer: { code: "SEALED_CARE_CLOSED" },
      });
      await expect(ask("outsider", getDashboard)).resolves.toEqual(dashboard);
      await expect(sharedRows()).resolves.toEqual(shared);
      expect(privileged).not.toHaveBeenCalled();
    }, 60_000);
  },
);
