import { withRequestStore } from "../../../../packages/api/tests/unit/next-request-store";
import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { serverEnv } from "@asym/env";
import { createAuditLogger } from "@asym/lib/audit/logger";
import type { Database, JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  aroundEach,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { GET as getRecords } from "../../../../packages/api/src/admin/crm";
import { GET as getRecord } from "../../../../packages/api/src/admin/crm/detail";
import { GET as getNotes } from "../../../../packages/api/src/admin/crm/notes";
import { GET as getRelationships } from "../../../../packages/api/src/admin/crm/relationships";
import {
  GET_FILE as getFile,
  GET_OF_CASE as getFiles,
  POST_START as startFile,
  POST_TO_CASE as addFile,
} from "../../../../packages/api/src/admin/member-care/case-files";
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
import {
  GET as getCases,
  POST as postCase,
} from "../../../../packages/api/src/admin/member-care/sealed-cases";
import { GET as getMissionaries } from "../../../../packages/api/src/admin/missionary-directory";
import { GET as exportSupportReport } from "../../../../packages/api/src/admin/support-hub/report-export";
import { SUPPORT_REPORT_SLICES } from "../../../../packages/api/src/admin/support-hub/report-series";
import {
  GET as getWorkers,
  GET_RECORD as getWorker,
} from "../../../../packages/api/src/admin/workers/read";
import { createBearerSessionClient } from "../../../../packages/api/src/shared/request-session-client";
import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import { checkPrivateFile } from "../../../../packages/api/src/storage/media-store";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

vi.hoisted(() => {
  vi.stubEnv("UNSCANNED_FILE_UPLOADS_ENABLED", "true");
  const key = process.env.MEMBER_CARE_IT_ANON_KEY;

  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_URL",
    process.env.MEMBER_CARE_IT_SUPABASE_URL,
  );
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", key);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", key);
  vi.stubEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    process.env.MEMBER_CARE_IT_SERVICE_ROLE_KEY,
  );
});

const url = process.env.MEMBER_CARE_IT_SUPABASE_URL;
const REASON = "She called in tears and nobody on the team can be reached.";
const PURPOSE = "Lantern-purpose";
const NOTE = "Lantern-note";
const FILE_NAME = "Lantern-letter from Zoë.pdf";
const BYTES = new TextEncoder().encode("%PDF-1.7\nLantern-bytes\n%%EOF\n");
const EXPORT_ACTIONS = ["crm_export_created", "support_report_exported"];

const PLACES_OF_THE_SERVICE_KEY = [
  "/rest/v1/rpc/record_export_audit",
  "/rest/v1/rpc/record_checked_file",
  "/rest/v1/rpc/discard_file",
  "/storage/v1/",
];

const PEOPLE = {
  lead: ["member_care", false],
  counselor: ["member_care", false],
  outsider: ["member_care", false],
  administrator: ["development", true],
  finance: ["finance", false],
} as const;

const OUTSIDE = ["outsider", "administrator", "finance"] as const;

type Name = keyof typeof PEOPLE;

type Actor = { userId: string; token: string; assignment: string };

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string; assignmentId: string }> },
) => Promise<Response>;

type Ask = {
  id?: string;
  method?: string;
  search?: string;
  body?: JsonObject;
};

const items = (value: unknown) => readRows(Array.isArray(value) ? value : []);

const privileged = vi.fn(() => {
  throw new Error("Sealed care used the service key");
});

aroundEach(async (run) => {
  await withRequestStore(
    new NextRequest("http://localhost/api/admin/member-care"),
    () =>
      runWithOperationResources(
        { createAuditLogger, getAdminClient: privileged },
        run,
      ),
  );
});

beforeEach(() => {
  const key = process.env.MEMBER_CARE_IT_SERVICE_ROLE_KEY;
  const send = globalThis.fetch;

  const guarded: typeof fetch = async (input, init) => {
    const sent = new Request(input, init);

    const carriesServiceKey =
      sent.headers.get("apikey") === key ||
      sent.headers.get("authorization") === `Bearer ${key}`;

    const { pathname } = new URL(sent.url);

    if (
      carriesServiceKey &&
      !PLACES_OF_THE_SERVICE_KEY.some((place) => pathname.startsWith(place))
    ) {
      return privileged();
    }

    return await send(sent);
  };

  vi.stubGlobal("fetch", guarded);

  return () => {
    vi.unstubAllGlobals();
  };
});

describe.skipIf(!url && process.env.MEMBER_CARE_IT_REQUIRED !== "1")(
  "AL-2899: what a colleague outside a sealed case reads through the routes (PostgREST)",
  () => {
    const tenant = randomUUID();
    const worker = randomUUID();
    const plain = randomUUID();
    const donor = randomUUID();
    const actors = new Map<Name, Actor>();
    const key = process.env.MEMBER_CARE_IT_ANON_KEY ?? "";
    const serviceKey = process.env.MEMBER_CARE_IT_SERVICE_ROLE_KEY ?? "";

    const db = new Client({
      connectionString: process.env.MEMBER_CARE_IT_ADMIN_DATABASE_URL,
    });

    const service = {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
    };

    function actor(name: Name) {
      const found = actors.get(name);
      assert.isDefined(found);

      return found;
    }

    async function createActor(name: Name) {
      assert.isDefined(url);
      const email = `al2899-${name}-${randomUUID().slice(0, 8)}@example.test`;
      const password = `Al2899-${randomUUID()}`;

      const created = await fetch(`${url}/auth/v1/admin/users`, {
        method: "POST",
        headers: service,
        body: JSON.stringify({
          email,
          password,
          email_confirm: true,
          user_metadata: { first_name: name, last_name: "Fixture" },
        }),
      });

      const userId = readRowId(await created.json());
      const assignment = randomUUID();
      const [role, admin] = PEOPLE[name];
      await db.query("delete from authz.memberships where user_id = $1", [
        userId,
      ]);
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
         values ($1, $2, $3, 'staff', $4, $5)`,
        [assignment, userId, tenant, role, admin],
      );

      const client = createClient<Database>(url, key, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

      const { data } = await client.auth.signInWithPassword({
        email,
        password,
      });

      assert.isNotNull(data.session);
      actors.set(name, {
        userId,
        assignment,
        token: data.session.access_token,
      });
    }

    async function respond(name: Name, handler: Handler, options: Ask = {}) {
      const caller = actor(name);
      const { id = worker, method = "GET", search = "", body } = options;

      return await handler(
        new NextRequest(new URL(`/api/admin/x${search}`, url), {
          method,
          headers: {
            authorization: `Bearer ${caller.token}`,
            "x-asym-role-class": "staff",
            "sec-fetch-site": "same-origin",
            "x-asym-tenant": tenant,
            "x-asym-assignment": caller.assignment,
            ...(body && { "content-type": "application/json" }),
          },
          ...(body && { body: JSON.stringify(body) }),
        }),
        { params: Promise.resolve({ id, assignmentId: id }) },
      );
    }

    async function ask(name: Name, handler: Handler, options: Ask = {}) {
      const response = await respond(name, handler, options);

      const received: unknown = response.headers
        .get("content-type")
        ?.startsWith("text/csv")
        ? { file: await response.text() }
        : await response.json();

      const answer = Array.isArray(received)
        ? { rows: received }
        : readRow(received);

      return {
        status: response.status,
        headers: Object.fromEntries(
          [...response.headers].flatMap(([header, value]) =>
            header === "x-request-id"
              ? []
              : [[header, value.replace(/-\d{4}-\d{2}-\d{2}\./, "-today.")]],
          ),
        ),
        answer: Object.fromEntries(
          Object.entries(answer).filter(
            ([field]) => field !== "requestId" && field !== "generatedAt",
          ),
        ),
      };
    }

    async function ok(name: Name, handler: Handler, options: Ask = {}) {
      const result = await ask(name, handler, options);
      expect(result.status, JSON.stringify(result.answer)).toBeLessThan(300);

      return result.answer;
    }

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

    async function sharedRows(exporters: readonly Name[] = []) {
      const { rows } = await db.query(
        `select (select count(*) from public.audit_logs
                  where tenant_id = $1 and not (user_id = any($2) and action = any($3)))::int as audit,
                (select count(*) from public.crm_command_logs where tenant_id = $1)::int as commands,
                (select count(*) from public.notification_queue where tenant_id = $1)::int as queue`,
        [tenant, exporters.map((name) => actor(name).userId), EXPORT_ACTIONS],
      );

      return readRows(rows);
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
      await db.connect();
      await db.query(
        "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2899', 'acc2899-' || $1::uuid::text)",
        [tenant],
      );
      await db.query(
        `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         values ($1, $1, 'Entity', 'US', 'usd', 'Entity')`,
        [tenant],
      );

      for (const [id, name] of [
        [worker, "Wyn Worker"],
        [plain, "Pat Plain"],
      ]) {
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
          [id, tenant, name],
        );
        await db.query(
          `insert into public.missionaries (id, tenant_id, legal_entity_id, party_id, health_status)
           values ($1, $2, $2, $1, 'healthy')`,
          [id, tenant],
        );
      }

      for (const name of [
        "lead",
        "counselor",
        "outsider",
        "administrator",
        "finance",
      ] as const) {
        await createActor(name);
      }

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

    async function openCaseWithCounselor() {
      const caseId = readRowId(
        await ok("lead", postCase, {
          method: "POST",
          body: { purpose: PURPOSE, requestId: randomUUID() },
        }),
      );

      await ok("lead", putPerson, {
        id: caseId,
        method: "PUT",
        body: { userId: actor("counselor").userId, careRole: "counselor" },
      });

      return caseId;
    }

    const clear = (table: string) =>
      db.query(`delete from ${table} where tenant_id = $1`, [tenant]);

    afterEach(async () => {
      for (const table of [
        "private.sealed_care_log",
        "private.sealed_care_files",
        "private.sealed_care_emergency_reviews",
        "private.sealed_care_emergencies",
        "private.sealed_care_entries",
        "private.sealed_care_participants",
        "private.sealed_care_cases",
      ]) {
        await clear(table);
      }
    });

    afterAll(async () => {
      vi.unstubAllEnvs();

      const stored = await db.query(
        "select name from storage.objects where bucket_id = 'private-files' and name like $1::text || '/%'",
        [tenant],
      );

      for (const row of readRows(stored.rows)) {
        await fetch(
          `${url}/storage/v1/object/private-files/${readText(row.name)}`,
          {
            method: "DELETE",
            headers: { Authorization: `Bearer ${serviceKey}` },
          },
        );
      }

      await db.query("begin");

      try {
        await db.query(
          "alter table private.stored_files disable trigger stored_file_is_kept",
        );
        await clear("private.stored_files");
        await db.query(
          "alter table private.stored_files enable always trigger stored_file_is_kept",
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");

        throw error;
      }

      for (const table of [
        "private.file_removals",
        "private.staff_session_proofs",
        "public.member_care_activities",
        "public.communication_events",
        "public.support_inboxes",
        "public.support_agents",
        "public.support_teams",
        "public.support_labels",
        "public.donations",
        "public.donors",
        "public.giving_target_entity_locks",
        "public.ministry_profile_revisions",
        "public.missionaries",
        "public.parties",
        "authz.memberships",
      ]) {
        await clear(table);
      }

      for (const { userId } of actors.values()) {
        const removed = await fetch(`${url}/auth/v1/admin/users/${userId}`, {
          method: "DELETE",
          headers: service,
        });

        if (!removed.ok) {
          throw new Error(`Couldn’t remove a fixture login: ${removed.status}`);
        }
      }

      await db.query(
        "update public.tenants set status = 'closed' where id = $1",
        [tenant],
      );
      await db.end();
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

    it("carries a file from one participant to another through Core, and answers everybody else as for no file", async () => {
      const caseId = await openCaseWithCounselor();
      const shared = await sharedRows();

      async function upload(name: Name, bytes = BYTES) {
        const { fileId, uploadUrl } = await ok(name, startFile, {
          method: "POST",
          body: { contentType: "application/pdf", byteSize: bytes.byteLength },
        });

        const sent = await fetch(readText(uploadUrl), {
          method: "PUT",
          headers: { "content-type": "application/pdf" },
          body: bytes,
        });

        expect(sent.status).toBe(200);

        return readText(fileId);
      }

      const add = (fileId: string) => ({
        id: caseId,
        method: "POST",
        body: { fileId, fileName: FILE_NAME },
      });

      const fileId = await upload("lead");
      await expect(
        ask("counselor", addFile, add(fileId)),
      ).resolves.toMatchObject({ status: 404 });

      for (let times = 0; times < 2; times += 1) {
        await expect(ask("lead", addFile, add(fileId))).resolves.toMatchObject({
          status: 201,
          answer: { file_id: fileId },
        });
      }

      const list = await ok("counselor", getFiles, { id: caseId });
      expect(list.filesCanBeAdded).toBe(true);
      expect(items(list.items)).toMatchObject([
        {
          id: fileId,
          file_name: FILE_NAME,
          byte_size: BYTES.byteLength,
          added_by_name: "lead Fixture",
        },
      ]);

      const unchecked = await upload("lead");

      const closed = vi
        .spyOn(serverEnv, "UNSCANNED_FILE_UPLOADS_ENABLED", "get")
        .mockReturnValue(false);

      try {
        await expect(
          ok("counselor", getFiles, { id: caseId }),
        ).resolves.toEqual({ ...list, filesCanBeAdded: false });

        for (const response of [
          await ask("lead", startFile, {
            method: "POST",
            body: {
              contentType: "application/pdf",
              byteSize: BYTES.byteLength,
            },
          }),
          await ask("lead", addFile, add(unchecked)),
        ]) {
          expect(response.status).toBe(409);
          expect(response.answer.code).toBe("file_uploads_closed");
        }

        await expect(ask("lead", addFile, add(fileId))).resolves.toMatchObject({
          status: 201,
          answer: { file_id: fileId },
        });
        await expect(
          ask("lead", addFile, {
            ...add(fileId),
            body: { fileId, fileName: "Another letter.pdf" },
          }),
        ).resolves.toMatchObject({
          status: 409,
          answer: { code: "SEALED_CARE_REQUEST_REUSED" },
        });
        const outside = await ask("outsider", addFile, add(fileId));
        expect(outside.status).toBe(404);
        expect(outside).toEqual(
          await ask("outsider", addFile, { ...add(fileId), id: randomUUID() }),
        );
        const kept = await respond("counselor", getFile, { id: fileId });
        expect(new Uint8Array(await kept.arrayBuffer())).toEqual(BYTES);
      } finally {
        closed.mockRestore();
      }

      const opened = await respond("counselor", getFile, { id: fileId });
      expect(new Uint8Array(await opened.arrayBuffer())).toEqual(BYTES);
      expect(opened.headers.get("cache-control")).toBe("private, no-store");
      expect(opened.headers.get("content-type")).toBe("application/pdf");
      expect(opened.headers.get("content-disposition")).toContain(
        "filename*=UTF-8''Lantern-letter%20from%20Zo%C3%AB.pdf",
      );

      const log = await ok("lead", getLog, { id: caseId });
      expect(items(log.items).slice(0, 3)).toMatchObject([
        { action: "file_opened", file_name: FILE_NAME },
        { action: "file_opened", file_name: FILE_NAME },
        { action: "file_added", file_name: FILE_NAME },
      ]);

      const own = await upload("outsider");

      for (const [handler, there, nowhere] of [
        [getFile, { id: fileId }, { id: randomUUID() }],
        [getFiles, { id: caseId }, { id: randomUUID() }],
        [addFile, add(own), { ...add(own), id: randomUUID() }],
      ] as const) {
        const sealed = await ask("outsider", handler, there);
        expect(sealed.status).toBe(404);
        await expect(ask("outsider", handler, nowhere)).resolves.toEqual(
          sealed,
        );
        await expect(
          ask("administrator", handler, there),
        ).resolves.toMatchObject({ status: 403 });
      }

      const disguised = await upload(
        "lead",
        new TextEncoder().encode("<html>not a letter</html>"),
      );

      await expect(ask("lead", addFile, add(disguised))).resolves.toMatchObject(
        {
          status: 422,
        },
      );
      const after = await ok("lead", getFiles, { id: caseId });
      expect(items(after.items)).toHaveLength(1);
      const checked = await upload("lead");
      const lead = actor("lead");

      const session = createBearerSessionClient(
        new NextRequest(new URL("/api/admin/x", url), {
          headers: { authorization: `Bearer ${lead.token}` },
        }),
        { tenantId: tenant, assignmentId: lead.assignment },
      );

      assert.isNotNull(session);
      await checkPrivateFile(session, "sealed_care_file", checked);

      const paused = vi
        .spyOn(serverEnv, "UNSCANNED_FILE_UPLOADS_ENABLED", "get")
        .mockReturnValue(false);

      try {
        await expect(ask("lead", addFile, add(checked))).resolves.toMatchObject(
          {
            status: 201,
            answer: { file_id: checked },
          },
        );
        const saved = await ok("counselor", getFiles, { id: caseId });
        expect(items(saved.items).map((item) => item.id)).toEqual([
          checked,
          fileId,
        ]);
      } finally {
        paused.mockRestore();
      }

      await expect(sharedRows()).resolves.toEqual(shared);
      expect(privileged).not.toHaveBeenCalled();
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
