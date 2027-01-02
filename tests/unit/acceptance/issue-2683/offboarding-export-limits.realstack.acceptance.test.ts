import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import { z } from "zod";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";
import { readColumn } from "../../../fixtures/pg-results";
import { createCheckedFetch } from "../../packages/api/checked-fetch";
import { OffboardingWorld, offboardingEnv } from "./offboarding-export-harness";

const MIGRATION = "20270357366971_al2683_tenant_offboarding_export.sql";

const { checkedFetch, transportFailures } = createCheckedFetch();

const sealed = "CARE-SEALED";
const raw = "RAW-PROVIDER";

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const manifestSchema = z.looseObject({
  rowCount: z.number(),
  fileCount: z.number(),
  missingFileCount: z.number(),
  refusedFileCount: z.number(),
  notIncluded: z.array(z.string()),
  tables: z.array(
    z.object({
      name: z.string(),
      rows: z.number(),
      omittedColumns: z.array(z.string()),
    }),
  ),
  files: z.array(z.looseObject({ bucket: z.string(), key: z.string() })),
  refusedFiles: z.array(z.record(z.string(), z.string())),
});

const transactionBody = (file: string) => {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf-8");
  const body = /\nBEGIN;\n(?<body>[\s\S]*)\nCOMMIT;/.exec(sql)?.groups?.body;

  if (!body) {
    throw new Error(`${file} has no transaction of its own`);
  }

  return body;
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2683 WP10: what a closed organization's export never holds",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let world: OffboardingWorld;

    beforeAll(() => db.connect());
    beforeEach(async () => {
      for (const [name, value] of Object.entries(offboardingEnv)) {
        vi.stubEnv(name, value);
      }

      await db.query("begin");
      world = new OffboardingWorld(db);
      vi.stubGlobal("fetch", checkedFetch(world.fetch));
      await world.seed();
    });

    afterEach(async () => {
      await db.query("rollback");
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      const failures = transportFailures.splice(0);

      if (failures.length > 0) {
        throw new AggregateError(failures, "An export request failed");
      }
    });

    afterAll(() => db.end());

    async function plant(sql: string) {
      await db.query("set local session_replication_role = replica");
      await db.query(sql);
      await db.query("set local session_replication_role = origin");
    }

    async function exported(operator: string, idempotencyKey: string) {
      const { exportId } = await world.started(operator, { idempotencyKey });
      await world.runUntilDone(operator, exportId);

      const archive = world.storage.objects.get(
        `tenant-exports/${world.uuid("TA")}/${exportId}/archive.tar`,
      );

      if (!archive) {
        throw new Error("The export has no archive");
      }

      const size = Number.parseInt(archive.toString("latin1", 124, 135), 8);

      const manifest = manifestSchema.parse(
        JSON.parse(archive.toString("utf-8", 512, 512 + size)),
      );

      return { exportId, archive: archive.toString("latin1"), manifest };
    }

    const rowsOf = (manifest: z.infer<typeof manifestSchema>, name: string) =>
      manifest.tables.find((table) => table.name === name)?.rows;

    async function deadLetter(dispatchId: string, reason: string) {
      await db.query("select public.claim_workflow_dispatch_request($1)", [
        dispatchId,
      ]);

      const { rows } = await db.query(
        `select public.record_workflow_dispatch_failure($1, 1, 'failed', $2, false) ->> 'task_id' as task`,
        [dispatchId, reason],
      );

      const task = z.guid().parse(readColumn(rows[0], "task"));
      await plant(`
        insert into public.mission_control_attention_items (tenant_id, dedupe_key, issue_type, summary, task_id)
          values ('${world.uuid("TA")}', 'task-attention:${task}', 'workflow_dispatch_dead_letter', '${reason}', '${task}');
        insert into public.mission_control_task_comments (tenant_id, task_id, body)
          values ('${world.uuid("TA")}', '${task}', '${reason}');
        insert into public.mission_control_task_events (tenant_id, task_id, event_type)
          values ('${world.uuid("TA")}', '${task}', '${reason}');
        insert into public.mission_control_task_reminders (tenant_id, task_id, remind_at)
          values ('${world.uuid("TA")}', '${task}', now());`);

      return task;
    }

    async function plantDeadLetteredCareMail(id: Record<string, string>) {
      const ta = `'${world.uuid("TA")}'`;
      const q = (name: string) => `'${id[name]}'`;

      await plant(`
        insert into public.email_inbound_messages
          (id, tenant_id, resend_email_id, from_email, subject, body_retrieval_status, initial_dispatch_request_id)
          values (${q("sealedMail")}, ${ta}, 'sealed mail', 'care@example.test', '${sealed} subject', 'available', ${q("sealedDispatch")}),
                 (${q("unsortedMail")}, ${ta}, 'unsorted mail', 'care@example.test', '${sealed} subject', 'pending', ${q("unsortedDispatch")});
        insert into public.workflow_dispatch_requests
          (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
          values (${q("sealedDispatch")}, ${ta}, 'email', 'email/inbound-email.process.requested', 'email_inbound_message', ${q("sealedMail")}, 'sealed dispatch'),
                 (${q("unsortedDispatch")}, ${ta}, 'email', 'email/inbound-email.process.requested', 'email_inbound_message', ${q("unsortedMail")}, 'unsorted dispatch');
        insert into private.sealed_care_intake_messages
          (tenant_id, intake_id, message_no, kind, body_text, posted_at, arrived_after, inbound_email_id, original)
          values (${ta}, ${q("intake")}, 1, 'received', '${sealed}', now(), false, ${q("sealedMail")}, '{}');
        insert into public.mission_control_tasks (id, tenant_id, title, source_module, issue_type)
          values (${q("linkedTask")}, ${ta}, '${sealed} follow-up', 'manual', 'follow_up');
        insert into public.mission_control_task_links (tenant_id, task_id, record_type, record_id)
          values (${ta}, ${q("linkedTask")}, 'email_inbound_message', ${q("unsortedMail")});
        insert into public.mission_control_attention_items (tenant_id, dedupe_key, issue_type, summary, details)
          values (${ta}, 'mail without a task', 'other', 'Mail', jsonb_build_object('mail', ${q("sealedMail")})),
                 (${ta}, 'dispatch without a task', 'other', 'Dispatch ' || ${q("unsortedDispatch")}, '{}');
        insert into public.support_audit_log (tenant_id, verb, body, metadata)
          values (${ta}, 'inbound_route_resume_queued', 'Queued',
            jsonb_build_object('inboundEmailId', ${q("unsortedMail")}));
        insert into public.workflow_work_claims (tenant_id, subject_type, subject_id, claimed_by, expires_at)
          values (${ta}, 'inbound_email_body_retry', ${q("sealedMail")}, 'retry', now()),
                 (${ta}, 'email_inbound_message', ${q("unsortedMail")}, 'recovery', now());`);

      const sealedTask = await deadLetter(
        String(id.sealedDispatch),
        `${sealed} handler failed`,
      );

      const unsortedTask = await deadLetter(
        String(id.unsortedDispatch),
        `${sealed} handler failed`,
      );

      await db.query("select set_config('app.current_tenant_id', $1, true)", [
        world.uuid("TA"),
      ]);
      await db.query("select private.withdraw_sealed_mail($1, $2)", [
        world.uuid("TA"),
        id.intake,
      ]);

      const { rows } = await db.query(
        "select withdrawn_at is not null as withdrawn from public.email_inbound_messages where id = $1",
        [id.sealedMail],
      );

      expect(rows).toEqual([{ withdrawn: true }]);

      return { sealedTask, unsortedTask };
    }

    async function plantCare() {
      const ta = `'${world.uuid("TA")}'`;
      const carer = `'${world.uuid("UFC")}'`;

      const id = Object.fromEntries(
        [
          "worker",
          "note",
          "activity",
          "goal",
          "requirement",
          "picture",
          "unfinished",
          "linked",
          "task",
          "file",
          "case",
          "mail",
          "reply",
          "intake",
          "sealedMail",
          "unsortedMail",
          "sealedDispatch",
          "unsortedDispatch",
          "linkedTask",
        ].map((name) => [name, randomUUID()]),
      );

      const q = (name: string) => `'${id[name]}'`;
      const hash = (name: string) => digest(`${sealed} ${name}`);

      const asset = (name: string, status: string, purpose: string | null) =>
        `(${q(name)}, ${ta}, '${status}', 10, 'image/webp', 'image/webp', '${hash(name)}',
          '${world.uuid("TA")}/${hash(name)}', 10, 10, 10, ${purpose ? `'${purpose}'` : "null"},
          '{"w320": {"key": "${world.uuid("TA")}/${hash(name)}-w320", "sha256": "${hash(name)}"}}')`;

      await plant(`
        insert into public.member_care_private_notes (id, tenant_id, missionary_id, author_user_id, content)
          values (${q("note")}, ${ta}, ${q("worker")}, ${carer}, '${sealed} counsellor note');
        insert into public.member_care_activities (id, tenant_id, missionary_id, author_user_id, type, title, description)
          values (${q("activity")}, ${ta}, ${q("worker")}, ${carer}, 'crisis_intervention', '${sealed} title', '${sealed} activity');
        insert into public.member_care_goals (id, tenant_id, missionary_id, title)
          values (${q("goal")}, ${ta}, ${q("worker")}, '${sealed} goal');
        insert into public.member_care_requirements (id, tenant_id, missionary_id, activity_type, interval_days, notes)
          values (${q("requirement")}, ${ta}, ${q("worker")}, 'check_in', 7, '${sealed} requirement');
        insert into public.media_assets
          (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type, content_hash,
           master_key, byte_size, width, height, care_purpose, variants)
          values ${asset("picture", "ready", "care-note")}, ${asset("unfinished", "uploading", "care-thread")},
                 ${asset("linked", "ready", null)};
        insert into public.media_uses (tenant_id, asset_id, created_by, care_private_note_id, care_activity_id)
          values (${ta}, ${q("picture")}, ${carer}, ${q("note")}, null),
                 (${ta}, ${q("linked")}, ${carer}, null, ${q("activity")});
        insert into public.media_storage_generations (tenant_id, content_hash, master_key)
          values (${ta}, '${hash("picture")}', '${world.uuid("TA")}/${hash("picture")}');
        insert into public.media_purge_claims (run_id, claim_kind, tenant_id, asset_id, storage_keys)
          values (gen_random_uuid(), 'staging', ${ta}, ${q("picture")}, '["tmp/${id.picture}"]');
        insert into public.media_purge_claims (run_id, claim_kind, tenant_id, generation_id, storage_keys)
          select gen_random_uuid(), 'generation', ${ta}, id, '["${hash("picture")}"]'
            from public.media_storage_generations where content_hash = '${hash("picture")}';
        insert into private.stored_files
          (id, tenant_id, kind, bucket, status, file_name, content_type, byte_size, sha256, object_generation,
           retention_class, created_by, ready_at)
          values (${q("file")}, ${ta}, 'sealed_care_file', 'private-files', 'ready', '${sealed}.pdf',
            'application/pdf', 10, '${hash("file")}', 'g', 'sealed_care_case', ${carer}, now());
        insert into public.mission_control_tasks (id, tenant_id, title, source_module, issue_type)
          values (${q("task")}, ${ta}, '${sealed} task', 'member_care', 'member_care_overdue');
        insert into public.mission_control_attention_items (tenant_id, dedupe_key, issue_type, summary, task_id) values
          (${ta}, '${sealed} a', 'member_care_overdue', '${sealed} attention', null),
          (${ta}, '${sealed} b', 'other', '${sealed} attention', ${q("task")});
        insert into public.mission_control_task_comments (tenant_id, task_id, body) values (${ta}, ${q("task")}, '${sealed} comment');
        insert into public.mission_control_task_links (tenant_id, task_id, record_type, record_id)
          values (${ta}, ${q("task")}, 'missionary', ${q("worker")});
        insert into public.mission_control_task_events (tenant_id, task_id, event_type) values (${ta}, ${q("task")}, '${sealed} event');
        insert into public.mission_control_task_reminders (tenant_id, task_id, remind_at) values (${ta}, ${q("task")}, now());
        insert into public.email_inbound_messages
          (id, tenant_id, resend_email_id, from_email, support_message_id, body_retrieval_status, withdrawn_at)
          values (${q("mail")}, ${ta}, '${sealed} mail', 'unknown@example.invalid', 'withdrawn', 'available', now());
        insert into public.workflow_dispatch_requests
          (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
          values (${ta}, 'email', 'email/inbound-email.process.requested', 'email_inbound_message', ${q("mail")}, ${q("mail")});
        insert into public.email_send_logs
          (id, tenant_id, idempotency_key, correlation_id, status, error_code, resend_message_id, purpose, source_kind,
           source_id, recipient_kind, recipient_id, consent, request_digest)
          values (${q("reply")}, ${ta}, 'support-reply/${id.reply}', '${sealed}', 'not_sent', 'conversation_transferred',
            '${id.reply}', 'support_reply', 'support_reply', ${q("reply")}, 'conversation', ${q("reply")}, '{}', '${hash("reply")}');
        insert into public.email_events (tenant_id, resend_message_id, event_type, occurred_at, recipient_email)
          values (${ta}, '${id.reply}', 'email.delivered', now(), '${sealed}@example.test');`);

      for (const name of ["picture", "unfinished", "linked"]) {
        for (const variant of ["", "-w320"]) {
          await world.store(
            "cms-media",
            `${world.uuid("TA")}/${hash(name)}${variant}`,
            `${sealed} ${name}`,
          );
        }
      }

      await world.store(
        "cms-media",
        `${world.uuid("TA")}/${hash("orphan")}`,
        `${sealed} picture whose record is gone`,
      );
      await world.store(
        "document-uploads",
        `editor/${world.uuid("TA")}/${world.uuid("UFC")}/${randomUUID()}.png`,
        `${sealed} editor picture`,
      );
      await world.store(
        "private-files",
        `${world.uuid("TA")}/${id.file}`,
        `${sealed} case file`,
      );

      return {
        sealed,
        ...id,
        ...(await plantDeadLetteredCareMail(id)),
        ...Object.fromEntries(
          ["picture", "unfinished", "linked", "orphan"].map((name) => [
            `${name} digest`,
            hash(name),
          ]),
        ),
      };
    }

    it("holds no Member Care record, picture or trace, and its manifest is the same as without them except for the audit rows each export writes", async () => {
      await world.close("TA");
      const operator = await world.operator();
      const before = await exported(operator, "before");
      const traces = await plantCare();
      const { archive, manifest } = await exported(operator, "after");

      const leaked = Object.entries(traces)
        .filter(([, trace]) => archive.includes(trace))
        .map(([name]) => name);

      expect(leaked).toEqual([]);

      const asked = world.storage.reads.join("\n");

      for (const trace of [
        ...Object.values(traces),
        "document-uploads",
        "private-files",
      ]) {
        expect(asked, trace).not.toContain(trace);
      }

      const tablesExcludingExportOwnAuditLogs = (
        found: z.infer<typeof manifestSchema>,
      ) => found.tables.filter(({ name }) => name !== "public.audit_logs");

      const facts = ({ manifest: found }: typeof before) => ({
        files: found.files,
        fileCount: found.fileCount,
        missingFileCount: found.missingFileCount,
        refusedFiles: found.refusedFiles,
        refusedFileCount: found.refusedFileCount,
        notIncluded: found.notIncluded,
        tables: tablesExcludingExportOwnAuditLogs(found),
      });

      expect(facts({ exportId: "", archive, manifest })).toEqual(facts(before));
      expect(
        manifest.tables.filter(({ name }) => name.includes("care")),
      ).toEqual([]);
      expect(manifest.notIncluded).toContain(
        "Member Care records, pictures and files, which this export leaves out of every organization",
      );
    });

    it("plans no table named after Member Care, now or later", async () => {
      await db.query(
        "create table public.member_care_later (id uuid primary key, tenant_id uuid not null)",
      );

      const { rows } = await db.query(
        "select source_name from private.offboarding_sources() where source_name ~ 'care'",
      );

      expect(rows).toEqual([]);
    });

    it("leaves out each care column, and decides on a new one that looks like one", async () => {
      const { rows } = await db.query<{ column: string }>(
        `select s.source_name || '.' || a.attname as column
           from private.offboarding_sources() as s
           join pg_catalog.pg_attribute as a on a.attrelid = s.table_id and a.attnum > 0 and not a.attisdropped
          where a.attname ~ '(^|_)(care|counsel|counsellor|pastoral|health|manual_attention|last_check_in)(_|$)'
            and not (a.attname = any (private.offboarding_omitted_columns(s.source_name)))
          order by 1`,
      );

      expect(rows.map(({ column }) => column)).toEqual([
        "public.media_assets.care_purpose",
        "public.media_uses.care_activity_id",
        "public.media_uses.care_private_note_id",
      ]);
    });

    it("still holds the ordinary picture, task, mail and reply beside them", async () => {
      await world.close("TA");
      const ta = world.uuid("TA");

      const [picture, task, mail, reply] = Array.from({ length: 4 }, () =>
        randomUUID(),
      );

      const shared = digest("one picture, used twice");

      await plant(`
        insert into public.media_assets
          (id, tenant_id, status, declared_byte_size, declared_mime_type, mime_type, content_hash,
           master_key, byte_size, width, height, care_purpose)
          values ('${picture}', '${ta}', 'ready', 10, 'image/webp', 'image/webp', '${shared}', '${ta}/${shared}', 10, 10, 10, null),
                 (gen_random_uuid(), '${ta}', 'ready', 10, 'image/webp', 'image/webp', '${shared}', '${ta}/${shared}', 10, 10, 10, 'care-note');
        insert into public.media_storage_generations (tenant_id, content_hash, master_key) values ('${ta}', '${shared}', '${ta}/${shared}');
        insert into public.mission_control_tasks (id, tenant_id, title, source_module, issue_type)
          values ('${task}', '${ta}', 'Ordinary task', 'contributions', 'follow_up');
        insert into public.mission_control_task_comments (tenant_id, task_id, body) values ('${ta}', '${task}', 'Ordinary comment');
        insert into public.mission_control_attention_items (tenant_id, dedupe_key, issue_type, summary, task_id)
          values ('${ta}', 'ordinary', 'follow_up', 'Ordinary attention', '${task}'), ('${ta}', 'ordinary 2', 'follow_up', 'Ordinary', null);
        insert into public.email_inbound_messages (id, tenant_id, resend_email_id, from_email, body_retrieval_status)
          values ('${mail}', '${ta}', 'ordinary mail', 'giver@example.test', 'available');
        insert into public.support_messages (tenant_id, id, conversation_id, type, direction, author, body, outbound_send_log_id)
          values ('${ta}', 'ordinary-message', 'ordinary-conversation', 'email', 'outbound', '{}', '{}', '${reply}');
        insert into public.email_send_logs
          (id, tenant_id, idempotency_key, correlation_id, status, resend_message_id, purpose, source_kind,
           source_id, recipient_kind, recipient_id, consent, request_digest)
          values ('${reply}', '${ta}', 'support-reply/${reply}', 'c', 'sent', '${reply}', 'support_reply', 'support_reply',
            '${reply}', 'conversation', '${reply}', '{}', '${shared}');
        insert into public.email_events (tenant_id, resend_message_id, event_type, occurred_at)
          values ('${ta}', '${reply}', 'email.delivered', now());`);
      await world.store("cms-media", `${ta}/${shared}`, "Ordinary picture");

      const dispatch = randomUUID();
      await plant(`
        insert into public.workflow_dispatch_requests
          (id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
          values ('${dispatch}', '${ta}', 'email', 'email/inbound-email.process.requested', 'email_inbound_message', '${mail}', 'ordinary dispatch');
        insert into public.support_audit_log (tenant_id, verb, body, metadata)
          values ('${ta}', 'inbound_routing_failed', 'Failed', '{"inboundEmailId": "${mail}", "dispatchRequestId": "${dispatch}"}'),
                 ('${ta}', 'status_changed', 'Changed', '{}');
        insert into public.workflow_work_claims (tenant_id, subject_type, subject_id, claimed_by, expires_at)
          values ('${ta}', 'inbound_email_body_retry', '${mail}', 'retry', now()),
                 ('${ta}', 'donation', '${randomUUID()}', 'retry', now());
        insert into public.mission_control_attention_items (tenant_id, dedupe_key, issue_type, summary)
          values ('${ta}', 'ordinary 3', 'other', 'Mail ${mail}');`);
      const failedTask = await deadLetter(dispatch, "Ordinary failure");

      const { archive, manifest } = await exported(
        await world.operator(),
        "ordinary",
      );

      expect(archive).toContain("Ordinary picture");
      expect(
        manifest.files.filter(({ bucket }) => bucket === "cms-media"),
      ).toMatchObject([{ key: `${ta}/${shared}`, missing: false }]);

      expect(archive).toContain(failedTask);

      const kept = {
        media_assets: 1,
        media_storage_generations: 1,
        mission_control_tasks: 2,
        mission_control_task_comments: 2,
        mission_control_task_links: 1,
        mission_control_task_events: 1,
        mission_control_task_reminders: 1,
        mission_control_attention_items: 4,
        workflow_dispatch_requests: 1,
        workflow_work_claims: 2,
        support_audit_log: 2,
        email_inbound_messages: 1,
        email_send_logs: 1,
        email_events: 1,
      };

      expect(
        Object.fromEntries(
          Object.keys(kept).map((table) => [
            table,
            rowsOf(manifest, `public.${table}`),
          ]),
        ),
      ).toEqual(kept);
    });

    it("refuses a planted key that climbs to another organization, names it by digest and never asks for it", async () => {
      await world.close("TA");
      const home = `avatars/${world.uuid("TA")}/${world.uuid("UDEV")}`;
      const secret = `cms-media/${world.uuid("TB")}/secret.webp`;

      const planted = [
        `${home}/x/../../../../../${secret}`,
        `${home}/%2e%2e/secret`,
        `${home}/%252E%252e/secret`,
        `${home}/a%2fb`,
        `${home}/foo?bar=1`,
        `${home}/foo#frag`,
        `${home}/a\\b`,
        `${home}/a\tb`,
        `${home}/a\u0085b`,
        `${home}//a`,
        `${home}/./a`,
        `${home}/a/`,
      ];

      for (const key of planted) {
        await world.store("profiles", key, "Bravo's bytes");
      }

      await world.store("profiles", `${home}/fine name..png`, "Alpha's face");

      const ta = world.uuid("TA");
      const foreign = `${world.uuid("TB")}/${digest("foreign")}`;

      await plant(`insert into public.media_assets
        (tenant_id, status, declared_byte_size, declared_mime_type, mime_type, content_hash, master_key, byte_size, width, height)
        values ('${ta}', 'ready', 10, 'image/webp', 'image/webp', '${digest("foreign")}', '${foreign}', 10, 10, 10)`);
      world.storage.put({
        bucket: "cms-media",
        key: foreign,
        bytes: Buffer.from("Bravo's bytes"),
      });

      const operator = await world.operator();
      const { archive, manifest } = await exported(operator, "planted");

      expect(
        manifest.refusedFiles.toSorted((a, b) =>
          String(a.keySha256).localeCompare(String(b.keySha256)),
        ),
      ).toEqual(
        [
          ...planted.map((key) => ({
            bucket: "profiles",
            refused: "unsafe_key",
            keySha256: digest(key),
          })),
          {
            bucket: "cms-media",
            refused: "outside_organization",
            keySha256: digest(foreign),
          },
        ].toSorted((a, b) => a.keySha256.localeCompare(b.keySha256)),
      );
      expect(manifest).toMatchObject({
        fileCount: 29,
        missingFileCount: 1,
        refusedFileCount: 13,
      });
      await expect(world.list(operator)).resolves.toMatchObject([
        { status: "ready", fileCount: 29, refusedFileCount: 13 },
      ]);
      expect(archive).toContain("Alpha's face");
      expect(archive).not.toContain("Bravo");
      expect(world.storage.reads).toContain(`profiles/${home}/fine name..png`);

      for (const key of planted) {
        expect(world.storage.reads).not.toContain(`profiles/${key}`);
      }

      expect(world.storage.reads).not.toContain(`cms-media/${foreign}`);
    });

    it("leaves out what the payment and mail providers sent, whole or by column", async () => {
      await world.close("TA");
      const ta = world.uuid("TA");
      await plant(`
        insert into public.stripe_raw_events (tenant_id, stripe_event_id, event_type, payload_sha256, raw_payload)
          values ('${ta}', 'evt_${ta}', 'charge.succeeded', 'x', '{"a": "${raw}"}');
        insert into public.stripe_connect_events
          (tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at, payload_sha256, raw_payload)
          values ('${ta}', 'evt_${ta}', 'account.updated', false, 'acct_1', now(), '${digest(raw)}', '{"a": "${raw}"}');
        insert into public.email_events (tenant_id, resend_message_id, event_type, occurred_at, raw_event)
          values ('${ta}', 'm1', 'email.delivered', now(), '{"a": "${raw}"}');
        insert into public.email_inbound_messages (tenant_id, resend_email_id, from_email, body_retrieval_status, payload)
          values ('${ta}', 'm2', 'giver@example.test', 'available', '{"a": "${raw}"}');
        insert into public.pledge_charge_attempts (tenant_id, pledge_id, scheduled_for_date, gateway_response)
          values ('${ta}', gen_random_uuid(), now(), '{"client_secret": "${raw}"}');`);

      const { archive, manifest } = await exported(
        await world.operator(),
        "providers",
      );

      expect(archive).not.toContain(raw);
      expect(
        manifest.tables.filter(({ name }) => name.includes("stripe")),
      ).toEqual([]);
      expect(rowsOf(manifest, "public.email_events")).toBe(1);
      expect(rowsOf(manifest, "public.pledge_charge_attempts")).toBe(1);
      expect(manifest.notIncluded).toContain(
        "Raw webhook events of the payment provider",
      );
    });

    it("decides on each column that may hold a provider's raw request or answer", async () => {
      const { rows } = await db.query<{ column: string }>(
        `select s.source_name || '.' || a.attname as column
           from private.offboarding_sources() as s
           join pg_catalog.pg_attribute as a on a.attrelid = s.table_id and a.attnum > 0 and not a.attisdropped
          where a.atttypid in ('json'::regtype, 'jsonb'::regtype)
            and a.attname ~ '(raw|payload|gateway|provider|params|response|headers|webhook|snapshot$)'
            and s.source_name !~ '_(snapshots|audit_events|facts|lines|contacts|successors|batches)$'
            and not (a.attname = any (private.offboarding_omitted_columns(s.source_name)))
          order by 1`,
      );

      expect(rows.map(({ column }) => column).toSorted()).toEqual([
        "public.communication_events.consent_snapshot",
        "public.contribution_approval_notifications.payload",
        "public.contribution_correction_requests.payload",
        "public.contribution_corrections.provider_outcome",
        "public.contribution_notification_events.policy_snapshot",
        "public.contribution_operation_batch_items.payload",
        "public.contribution_refund_attempts.provider_outcome",
        "public.crm_command_logs.command_payload",
        "public.gift_receipt_records.snapshot",
        "public.imports_migration_remembered_mappings.headers",
        "public.notification_queue.payload",
        "public.recurring_line_terms.purpose_snapshot",
        "public.support_messages.email_headers",
        "public.tenant_email_settings.validation_snapshot",
      ]);
    });

    it("knows every public table that names no organization, so none is missed in silence", async () => {
      const { rows } = await db.query<{ name: string }>(
        `select c.relname as name from pg_catalog.pg_class as c
          where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relispartition
            and not exists (select 1 from pg_catalog.pg_attribute as a
              where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)`,
      );

      expect(rows.map(({ name }) => name).toSorted()).toEqual([
        "currency_metadata",
        "eve_action_policy_catalog",
        "eve_approval_policies",
        "eve_governance_state",
        "eve_model_budget_overrides",
        "eve_operational_budgets",
        "eve_retention_categories",
        "imports_migration_global_gate_evidence",
        "imports_migration_global_reversal_changes",
        "imports_migration_sweep_class_reports",
        "imports_migration_sweep_settings",
        "media_purge_runs",
        "tenants",
      ]);
    });

    it("refuses the download to a banned or deleted recipient whose session still lives, and allows it once the ban is over", async () => {
      await world.close("TA");
      const operator = await world.operator();
      const { exportId } = await exported(operator, "banned");

      const { rows } = await db.query<{ source: string }>(
        "select pg_get_functiondef('public.read_offboarding_export_for_download(uuid)'::regprocedure) as source",
      );

      const source = String(rows[0]?.source);
      expect(source).toContain("auth.users");
      await db.query(
        "create table private.acc2683_logins (id uuid primary key, banned_until timestamptz, deleted_at timestamptz)",
      );
      await db.query(source.replaceAll("auth.users", "private.acc2683_logins"));

      const download = async (bannedUntil: string, deletedAt = "null") => {
        await db.query(
          `insert into private.acc2683_logins values ($1, ${bannedUntil}, ${deletedAt})
             on conflict (id) do update
               set banned_until = excluded.banned_until, deleted_at = excluded.deleted_at`,
          [world.uuid("UADM")],
        );

        return await world.download(
          await world.signIn("UADM", { passwordAgeSeconds: 5 }),
          exportId,
        );
      };

      const reads = world.storage.reads.length;

      for (const [bannedUntil, deletedAt] of [
        ["now() + interval '1 day'", "null"],
        ["null", "now()"],
      ] as const) {
        const refused = await download(bannedUntil, deletedAt);
        expect(refused.status).toBe(401);
      }

      expect(world.storage.reads).toHaveLength(reads);
      await expect(world.list(operator)).resolves.toMatchObject([
        { downloadCount: 0 },
      ]);

      for (const over of ["now() - interval '1 minute'", "null"]) {
        const allowed = await download(over);
        expect(allowed.status).toBe(200);
        await allowed.arrayBuffer();
      }
    });

    it("rolls back to nothing and applies again, and refuses to roll back over an export on record", async () => {
      const objects = async () => {
        await db.query("set local search_path = ''");

        const { rows } = await db.query<{ name: string }>(
          `select p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' || coalesce(p.proacl::text, '') as name
             from pg_catalog.pg_proc as p where p.proname ~ 'offboarding|password_proof_is_recent'
           union all
           select c.oid::regclass::text || ' ' || c.relkind::text || ' ' || coalesce(c.relacl::text, '')
             from pg_catalog.pg_class as c where c.relname ~ 'offboarding'
           union all
           select conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid)
             from pg_catalog.pg_constraint where conrelid::regclass::text ~ 'offboarding'
           order by 1`,
        );

        return rows.map(({ name }) => name);
      };

      const down = transactionBody(`rollback_${MIGRATION}`);
      const before = await objects();
      expect(before.length).toBeGreaterThan(30);

      await db.query("savepoint applied");
      await db.query(down);
      await expect(objects()).resolves.toEqual([]);
      await db.query(transactionBody(MIGRATION));
      await expect(objects()).resolves.toEqual(before);
      await db.query("rollback to savepoint applied");

      await world.close("TA");
      await world.started(await world.operator());
      await db.query("savepoint exported");
      await expect(db.query(down)).rejects.toMatchObject({ code: "55000" });
      await db.query("rollback to savepoint exported");
      await expect(objects()).resolves.toEqual(before);
    });
  },
);
