import { randomUUID } from "node:crypto";

import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

import {
  anon,
  AssetAnswer,
  AutomationRuleAnswer,
  AutomationsAnswer,
  CommentAnswer,
  CommentsAnswer,
  database,
  EmailTemplateAnswer,
  EmailTemplateVersionsAnswer,
  LocationAnswer,
  LocationsAnswer,
  required,
  service,
  SummariesAnswer,
  suspendedHandlersFixture,
  url,
} from "./wp4b-wave3-suspended-handlers.postgrest-fixture";
import type { Org } from "./wp4b-wave3-suspended-handlers.postgrest-fixture";
import { GET as listComments } from "../../../../packages/api/src/admin/comments";
import {
  DELETE as deleteComment,
  PATCH as editComment,
} from "../../../../packages/api/src/admin/comments/comment";
import {
  DELETE as deleteLocation,
  GET as listLocations,
  POST as saveLocation,
} from "../../../../packages/api/src/admin/locations";
import {
  GET as readAutomations,
  POST as saveAutomation,
} from "../../../../packages/api/src/admin/mission-control-automations/route";
import { compileSimpleAutomation } from "../../../../packages/api/src/admin/mission-control-automations/schemas";
import {
  GET as readPolicy,
  PUT as savePolicy,
} from "../../../../packages/api/src/admin/workflows/notification-policy";
import { GET as readSummaries } from "../../../../packages/api/src/admin/workflows/summaries";
import { POST as uploadAsset } from "../../../../packages/api/src/email/assets";
import {
  DELETE as disconnect,
  GET as readConnection,
  POST as connect,
} from "../../../../packages/api/src/email/connect";
import {
  resendConnectionStateAnswerSchema,
  resendDisconnectAnswerSchema,
  resendTestSendAnswerSchema,
} from "../../../../packages/api/src/email/resend-answers";
import {
  emailTemplateSavedAnswerSchema,
  emailTemplatesAnswerSchema,
} from "../../../../packages/api/src/email/template-answers";
import {
  POST as draftTestSend,
  POST_STORED_TEMPLATE as storedTestSend,
} from "../../../../packages/api/src/email/template-test-send";
import {
  DELETE_TEMPLATE as deleteTemplate,
  GET as listTemplates,
  GET_TEMPLATE as readTemplate,
  GET_VERSIONS as listVersions,
  PATCH_TEMPLATE as updateTemplate,
  POST as createTemplate,
  POST_DUPLICATE as duplicateTemplate,
  POST_RESTORE as restoreTemplate,
} from "../../../../packages/api/src/email/templates";
import { POST as testSend } from "../../../../packages/api/src/email/test-send";
import {
  DELETE_TEMPLATE as archivePdf,
  GET as listPdf,
  GET_TEMPLATE as readPdf,
  POST as createPdf,
  PUT_TEMPLATE as updatePdf,
} from "../../../../packages/api/src/pdf-templates";
import {
  pdfTemplateAnswerSchema,
  pdfTemplatesAnswerSchema,
} from "../../../../packages/api/src/pdf-templates/answers";
import { readRowId } from "../../../fixtures/pg-results";
import { proveOnlyProviderSession } from "../shared/provider-session";

vi.hoisted(() => {
  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_URL",
    process.env.WP3_TENANT_IT_URL ?? "http://127.0.0.1:1",
  );
  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_ANON_KEY",
    process.env.WP3_TENANT_IT_ANON_KEY,
  );
  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    process.env.WP3_TENANT_IT_ANON_KEY,
  );
  vi.stubEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    process.env.WP3_TENANT_IT_SERVICE_KEY ?? "no-key",
  );
});

const FROM = "team@example.test";
const RESEND_KEY = "re_wave3_suspended_fixture";

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "plan :970, AL-2677 WP4b PR 9: each moved Wave 3 handler, on its real database, answers its own organization's active staff and refuses the same person once the organization is suspended, writing and sending nothing",
  () => {
    const {
      db,
      resendCalls,
      sent,
      org,
      suspend,
      call,
      route,
      ok,
      refused,
      tenantState,
      storedAssets,
    } = suspendedHandlersFixture();

    async function connected(o: Org) {
      return await ok(
        "connect POST",
        connect(
          call(o.admin, "POST", "/api/email/connect", {
            apiKey: RESEND_KEY,
            defaultFromEmail: FROM,
            defaultFromName: "Team",
          }),
        ),
      );
    }

    it("admin/comments/comment.ts: the comment edit and thread delete answer active staff, and refuse the same staff once suspended, leaving the comment and its audit trail as they were", async () => {
      const o = await org("comment");
      const post = randomUUID();
      await db.query(
        `INSERT INTO public.posts (id, tenant_id, content, status, visibility)
         VALUES ($1, $2, 'Wave3 post', 'published', 'public')`,
        [post, o.tenant],
      );

      const comments = (
        await db.query(
          `INSERT INTO public.post_comments (post_id, user_id, content)
           VALUES ($1, $2, 'kept before'), ($1, $2, 'removed before') RETURNING id`,
          [post, o.staff.user],
        )
      ).rows;

      const kept = readRowId(comments[0]);
      const removed = readRowId(comments[1]);

      const edited = CommentAnswer.parse(
        await ok(
          "PATCH",
          editComment(
            call(o.staff, "PATCH", `/api/admin/comments/${kept}`, {
              content: "edited",
            }),
            route({ commentId: kept }),
          ),
        ),
      );

      expect(edited.comment).toMatchObject({ id: kept, content: "edited" });
      await expect(
        ok(
          "DELETE",
          deleteComment(
            call(o.staff, "DELETE", `/api/admin/comments/${removed}`),
            route({ commentId: removed }),
          ),
        ),
      ).resolves.toEqual({ success: true });
      expect(
        (
          await db.query(
            "SELECT id, content FROM public.post_comments WHERE post_id = $1",
            [post],
          )
        ).rows,
      ).toEqual([{ id: kept, content: "edited" }]);
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "PATCH",
        editComment(
          call(o.staff, "PATCH", `/api/admin/comments/${kept}`, {
            content: "after",
          }),
          route({ commentId: kept }),
        ),
        "edited",
      );
      await refused(
        "DELETE",
        deleteComment(
          call(o.staff, "DELETE", `/api/admin/comments/${kept}`),
          route({ commentId: kept }),
        ),
      );
      await expect(tenantState(o.tenant)).resolves.toEqual(before);
    });

    it("admin/comments/index.ts: the comment list answers active staff with the comment and its author, and refuses the same staff once suspended", async () => {
      const o = await org("comment list");
      const post = randomUUID();
      await db.query(
        `INSERT INTO public.posts (id, tenant_id, content, status, visibility)
         VALUES ($1, $2, 'Wave3 post', 'published', 'public')`,
        [post, o.tenant],
      );

      const comment = readRowId(
        (
          await db.query(
            `INSERT INTO public.post_comments (post_id, user_id, content)
           VALUES ($1, $2, 'listed comment') RETURNING id`,
            [post, o.staff.user],
          )
        ).rows[0],
      );

      const path = `/api/admin/comments?postId=${post}`;

      const listed = CommentsAnswer.parse(
        await ok("GET", listComments(call(o.staff, "GET", path))),
      );

      const author: unknown = expect.objectContaining({ id: o.staff.user });

      expect(listed.total).toBe(1);
      expect(listed.comments).toEqual([
        expect.objectContaining({
          id: comment,
          author,
        }),
      ]);
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "GET",
        listComments(call(o.staff, "GET", path)),
        comment,
        "listed comment",
      );
      await expect(tenantState(o.tenant)).resolves.toEqual(before);
    });

    it("pages through comments with the same timestamp once each, in descending id order", async () => {
      const o = await org("comment pages");
      const post = randomUUID();

      const ids = [randomUUID(), randomUUID(), randomUUID()]
        .toSorted()
        .reverse();

      await db.query(
        `INSERT INTO public.posts (id, tenant_id, content, status, visibility)
         VALUES ($1, $2, 'Comment pages', 'published', 'public')`,
        [post, o.tenant],
      );
      await db.query(
        `INSERT INTO public.post_comments (id, post_id, user_id, content, created_at)
         SELECT id, $1, $2, 'Same timestamp', '2026-12-20T10:00:00.123456Z'
           FROM unnest($3::uuid[]) AS c(id)`,
        [post, o.staff.user, ids],
      );

      const path = "/api/admin/comments?limit=2";

      const page = async (pagePath: string) =>
        CommentsAnswer.parse(
          await ok("GET", listComments(call(o.staff, "GET", pagePath))),
        );

      const first = await page(path);

      expect(first.comments.map(({ id }) => id)).toEqual(ids.slice(0, 2));
      expect(first.total).toBeNull();
      expect(first.nextCursor).toEqual(expect.any(String));

      const second = await page(`${path}&after=${first.nextCursor}`);

      expect(second.comments.map(({ id }) => id)).toEqual(ids.slice(2));
      expect(second.total).toBeNull();
      expect(second.nextCursor).toBeNull();
    });

    it("admin/locations/index.ts: the list, upsert and delete answer active staff, and refuse the same staff once suspended, leaving the locations as they were", async () => {
      const o = await org("locations");
      await db.query(
        "INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) VALUES ($1, $1, 'Wave3 LE', 'US', 'usd', 'Wave3 LE')",
        [o.tenant],
      );

      const party = readRowId(
        (
          await db.query(
            "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Wave3 picker worker') RETURNING id",
            [o.tenant],
          )
        ).rows[0],
      );

      const worker = readRowId(
        (
          await db.query(
            "INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id) VALUES ($1, $2, $1) RETURNING id",
            [o.tenant, party],
          )
        ).rows[0],
      );

      const location = (title: string, id?: string) => ({
        ...(id && { id }),
        title,
        lat: 1,
        lng: 2,
        type: "custom",
        status: "draft",
      });

      const base = LocationAnswer.parse(
        await ok(
          "POST",
          saveLocation(
            call(o.staff, "POST", "/api/admin/locations", location("Base")),
          ),
        ),
      ).location.id;

      const spare = LocationAnswer.parse(
        await ok(
          "POST",
          saveLocation(
            call(o.staff, "POST", "/api/admin/locations", location("Spare")),
          ),
        ),
      ).location.id;

      await expect(
        ok(
          "DELETE",
          deleteLocation(
            call(o.staff, "DELETE", "/api/admin/locations", { id: spare }),
          ),
        ),
      ).resolves.toEqual({ success: true });
      await ok(
        "POST rename",
        saveLocation(
          call(
            o.staff,
            "POST",
            "/api/admin/locations",
            location("Renamed", base),
          ),
        ),
      );

      const listed = LocationsAnswer.parse(
        await ok(
          "GET",
          listLocations(call(o.staff, "GET", "/api/admin/locations")),
        ),
      );

      expect(listed.locations.map(({ id, title }) => ({ id, title }))).toEqual([
        { id: base, title: "Renamed" },
      ]);
      expect(listed.linkedEntities.missionaries).toEqual([
        expect.objectContaining({ id: worker }),
      ]);
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "GET",
        listLocations(call(o.staff, "GET", "/api/admin/locations")),
        base,
        "Renamed",
      );
      await refused(
        "POST new",
        saveLocation(
          call(o.staff, "POST", "/api/admin/locations", location("New")),
        ),
      );
      await refused(
        "POST rename",
        saveLocation(
          call(o.staff, "POST", "/api/admin/locations", location("Late", base)),
        ),
      );
      await refused(
        "DELETE",
        deleteLocation(
          call(o.staff, "DELETE", "/api/admin/locations", { id: base }),
        ),
      );
      await expect(tenantState(o.tenant)).resolves.toEqual(before);
    });

    it("admin/mission-control-automations/route.ts: the dashboard and the rule save answer the active administrator, and refuse the same administrator once suspended, leaving the rules as they were", async () => {
      const o = await org("automations");

      const rule = (name: string) =>
        compileSimpleAutomation({
          name,
          when: "receipt_failed",
          // oxlint-disable-next-line unicorn/no-thenable -- AL-2728: The automation schema requires a non-callable then field naming the action for a failed receipt.
          then: "create_task",
        });

      const saved = AutomationRuleAnswer.parse(
        await ok(
          "POST",
          saveAutomation(
            call(o.admin, "POST", "/api/admin/mission-control-automations", {
              rule: rule("Wave3 rule"),
            }),
          ),
          201,
        ),
      );

      const id = saved.automationRule.id;

      const dashboard = AutomationsAnswer.parse(
        await ok(
          "GET",
          readAutomations(
            call(o.admin, "GET", "/api/admin/mission-control-automations"),
          ),
        ),
      );

      expect(dashboard.automationRules).toEqual([
        expect.objectContaining({ id, name: "Wave3 rule" }),
      ]);
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "GET",
        readAutomations(
          call(o.admin, "GET", "/api/admin/mission-control-automations"),
        ),
        id,
        "Wave3 rule",
      );
      await refused(
        "POST",
        saveAutomation(
          call(o.admin, "POST", "/api/admin/mission-control-automations", {
            rule: rule("Second"),
          }),
        ),
      );
      await expect(tenantState(o.tenant)).resolves.toEqual(before);
    });

    it("admin/workflows/notification-policy.ts: the policy read and save answer the active administrator, and refuse the same administrator once suspended, leaving the policy as it was", async () => {
      const o = await org("policy");
      await expect(
        ok(
          "PUT",
          savePolicy(
            call(o.admin, "PUT", "/api/admin/workflows/notification-policy", {
              urgentOnRetry: ["giving"],
            }),
          ),
        ),
      ).resolves.toEqual({
        saved: true,
        overrides: { urgentOnRetry: ["giving"] },
      });
      await expect(
        ok(
          "GET",
          readPolicy(
            call(o.admin, "GET", "/api/admin/workflows/notification-policy"),
          ),
        ),
      ).resolves.toEqual({ overrides: { urgentOnRetry: ["giving"] } });
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "GET",
        readPolicy(
          call(o.admin, "GET", "/api/admin/workflows/notification-policy"),
        ),
        "giving",
      );
      await refused(
        "PUT",
        savePolicy(
          call(o.admin, "PUT", "/api/admin/workflows/notification-policy", {
            urgentOnRetry: [],
          }),
        ),
      );
      await expect(tenantState(o.tenant)).resolves.toEqual(before);
    });

    it("admin/workflows/summaries.ts: the run summaries answer active staff and administrator, and refuse both once suspended", async () => {
      const o = await org("summaries");
      await db.query(
        `INSERT INTO public.workflow_dispatch_requests
           (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
         VALUES ($1, 'giving', 'giving/test', 'fixture', 'wave3-suspended', $2)`,
        [o.tenant, `wave3-${randomUUID()}`],
      );

      for (const who of [o.staff, o.admin]) {
        const listed = SummariesAnswer.parse(
          await ok(
            "GET",
            readSummaries(call(who, "GET", "/api/admin/workflows/summaries")),
          ),
        );

        expect(listed.summaries).toEqual([
          expect.objectContaining({ subjectId: "wave3-suspended" }),
        ]);
      }

      const before = await tenantState(o.tenant);

      await suspend(o.tenant);

      for (const who of [o.staff, o.admin]) {
        await refused(
          "GET",
          readSummaries(call(who, "GET", "/api/admin/workflows/summaries")),
          "wave3-suspended",
        );
      }

      await expect(tenantState(o.tenant)).resolves.toEqual(before);
    });

    it("email/assets.ts: the upload stores the active administrator's image, and once suspended the same upload is refused and stores nothing", async () => {
      const o = await org("assets");

      const png = await sharp({
        create: {
          width: 8,
          height: 8,
          channels: 3,
          background: "#336699",
        },
      })
        .png()
        .toBuffer();

      const form = () => {
        const data = new FormData();
        data.set(
          "file",
          new File([new Uint8Array(png)], "logo.png", { type: "image/png" }),
        );
        data.set("templateId", "welcome");

        return data;
      };

      const uploaded = AssetAnswer.parse(
        await ok(
          "POST",
          uploadAsset(call(o.admin, "POST", "/api/email/assets", form())),
          201,
        ),
      );

      const path = uploaded.asset.path;
      expect(path.startsWith(`email-assets/${o.tenant}/welcome/`)).toBe(true);
      const stored = await storedAssets(o.tenant);
      expect(stored.map((row) => row.name)).toEqual([path]);
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "POST",
        uploadAsset(call(o.admin, "POST", "/api/email/assets", form())),
      );
      await expect(storedAssets(o.tenant)).resolves.toEqual(stored);
      await expect(tenantState(o.tenant)).resolves.toEqual(before);
    });

    it("email/connect.ts (settings-store): the settings read, connect and disconnect answer the active administrator, and refuse the same administrator once suspended, leaving the settings as they were and asking Resend nothing", async () => {
      const o = await org("settings");
      await connected(o);
      expect(
        resendConnectionStateAnswerSchema.parse(
          await ok(
            "GET",
            readConnection(call(o.admin, "GET", "/api/email/connect")),
          ),
        ),
      ).toMatchObject({ connected: true, defaultFromEmail: FROM });

      const reviewed = () =>
        disconnect(
          call(o.admin, "DELETE", "/api/email/connect", {
            revision: 0,
            movedDomains: [],
            waitingMessages: 0,
            lookupSince: null,
          }),
        );

      await expect(
        ok("DELETE without a fresh password", reviewed(), 403),
      ).resolves.toMatchObject({ code: "FRESH_PROOF_REQUIRED" });
      await proveOnlyProviderSession(db, o.admin.user, o.tenant);
      expect(
        resendDisconnectAnswerSchema.parse(await ok("DELETE", reviewed())),
      ).toMatchObject({ success: true, connected: false, persisted: true });
      expect(
        resendConnectionStateAnswerSchema.parse(
          await ok(
            "GET after disconnect",
            readConnection(call(o.admin, "GET", "/api/email/connect")),
          ),
        ),
      ).toMatchObject({ connected: false });
      await connected(o);
      const before = await tenantState(o.tenant);
      const asked = resendCalls.length;

      await suspend(o.tenant);
      await refused(
        "GET",
        readConnection(call(o.admin, "GET", "/api/email/connect")),
        FROM,
      );
      await refused(
        "POST",
        connect(
          call(o.admin, "POST", "/api/email/connect", {
            apiKey: RESEND_KEY,
            defaultFromEmail: "late@example.test",
            defaultFromName: "Late",
          }),
        ),
      );
      await refused("DELETE", reviewed());
      expect(resendCalls).toHaveLength(asked);
      await expect(tenantState(o.tenant)).resolves.toEqual(before);
    });

    it("email/templates.ts (template-store): reads, create, update, delete, duplicate and restore answer the active administrator, and refuse the same administrator once suspended, leaving the templates as they were", async () => {
      const o = await org("templates");

      const created = emailTemplateSavedAnswerSchema.parse(
        await ok(
          "POST",
          createTemplate(
            call(o.admin, "POST", "/api/email/templates", {
              name: "Welcome",
              builder: "react_email",
              designJson: {},
              defaultSubject: "First subject",
            }),
          ),
          201,
        ),
      );

      const id = created.template.id;
      const at = (path = "") => `/api/email/templates/${id}${path}`;
      await ok(
        "PATCH",
        updateTemplate(
          call(o.admin, "PATCH", at(), {
            name: "Renamed",
            defaultSubject: "Second subject",
          }),
          route({ templateId: id }),
        ),
      );

      const restored = emailTemplateSavedAnswerSchema.parse(
        await ok(
          "POST restore",
          restoreTemplate(
            call(o.admin, "POST", at("/versions/1/restore")),
            route({ templateId: id, version: "1" }),
          ),
        ),
      );

      expect(restored.template).toMatchObject({
        id,
        name: "Renamed",
        default_subject: "First subject",
        version: 3,
      });

      const copy = emailTemplateSavedAnswerSchema.parse(
        await ok(
          "POST duplicate",
          duplicateTemplate(
            call(o.admin, "POST", at("/duplicate")),
            route({ templateId: id }),
          ),
          201,
        ),
      ).template.id;

      await ok(
        "DELETE",
        deleteTemplate(
          call(o.admin, "DELETE", `/api/email/templates/${copy}`),
          route({ templateId: copy }),
        ),
        204,
      );
      expect(
        emailTemplatesAnswerSchema
          .parse(
            await ok(
              "GET",
              listTemplates(call(o.admin, "GET", "/api/email/templates")),
            ),
          )
          .templates.map((template) => template.id),
      ).toEqual([id]);
      expect(
        EmailTemplateAnswer.parse(
          await ok(
            "GET template",
            readTemplate(call(o.admin, "GET", at()), route({ templateId: id })),
          ),
        ),
      ).toMatchObject({
        template: { id, name: "Renamed", default_subject: "First subject" },
      });

      const { versions } = EmailTemplateVersionsAnswer.parse(
        await ok(
          "GET versions",
          listVersions(
            call(o.admin, "GET", at("/versions")),
            route({ templateId: id }),
          ),
        ),
      );

      expect(versions.length).toBeGreaterThan(1);
      expect(versions.map((version) => version.subject)).toEqual(
        expect.arrayContaining(["First subject", "Second subject"]),
      );
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "GET",
        listTemplates(call(o.admin, "GET", "/api/email/templates")),
        id,
      );
      await refused(
        "GET template",
        readTemplate(call(o.admin, "GET", at()), route({ templateId: id })),
        "First subject",
      );
      await refused(
        "GET versions",
        listVersions(
          call(o.admin, "GET", at("/versions")),
          route({ templateId: id }),
        ),
        "First subject",
        "Second subject",
      );
      await refused(
        "POST",
        createTemplate(
          call(o.admin, "POST", "/api/email/templates", {
            name: "Late",
            designJson: {},
          }),
        ),
      );
      await refused(
        "PATCH",
        updateTemplate(
          call(o.admin, "PATCH", at(), { name: "Late" }),
          route({ templateId: id }),
        ),
      );
      await refused(
        "DELETE",
        deleteTemplate(
          call(o.admin, "DELETE", at()),
          route({ templateId: id }),
        ),
      );
      await refused(
        "POST duplicate",
        duplicateTemplate(
          call(o.admin, "POST", at("/duplicate")),
          route({ templateId: id }),
        ),
      );
      await refused(
        "POST restore",
        restoreTemplate(
          call(o.admin, "POST", at("/versions/1/restore")),
          route({ templateId: id, version: "1" }),
        ),
      );
      await expect(tenantState(o.tenant)).resolves.toEqual(before);
    });

    it("email/test-send.ts: the test send reaches Resend for the active administrator, and once suspended the same send is refused and nothing is sent", async () => {
      const o = await org("test send");
      await connected(o);
      const first = sent();
      expect(
        resendTestSendAnswerSchema.parse(
          await ok(
            "POST",
            testSend(
              call(o.admin, "POST", "/api/email/test-send", {
                toEmail: "inbox@example.test",
              }),
            ),
          ),
        ),
      ).toMatchObject({ success: true });
      expect(sent()).toBe(first + 1);
      const before = await tenantState(o.tenant);
      const asked = resendCalls.length;

      await suspend(o.tenant);
      await refused(
        "POST",
        testSend(
          call(o.admin, "POST", "/api/email/test-send", {
            toEmail: "inbox@example.test",
          }),
        ),
      );
      expect(resendCalls.slice(asked), "Resend calls after suspension").toEqual(
        [],
      );
      await expect(tenantState(o.tenant)).resolves.toEqual(before);
    });

    it("email/template-test-send.ts: the draft and stored-template test sends reach Resend for the active administrator, and once suspended both are refused and nothing is sent", async () => {
      const o = await org("template test send");
      await connected(o);

      const stored = emailTemplateSavedAnswerSchema.parse(
        await ok(
          "POST template",
          createTemplate(
            call(o.admin, "POST", "/api/email/templates", {
              name: "Stored",
              category: "transactional",
              builder: "react_email",
              designJson: {},
              htmlContent: "<p>Stored</p>",
              textContent: "Stored",
              defaultSubject: "Stored subject",
            }),
          ),
          201,
        ),
      ).template.id;

      const draft = {
        toEmail: "inbox@example.test",
        subject: "Draft subject",
        html: "<p>Draft</p>",
        text: "Draft",
      };

      const first = sent();
      expect(
        resendTestSendAnswerSchema.parse(
          await ok(
            "POST draft",
            draftTestSend(
              call(o.admin, "POST", "/api/email/templates/test-send", draft),
            ),
          ),
        ),
      ).toMatchObject({ success: true });
      expect(
        resendTestSendAnswerSchema.parse(
          await ok(
            "POST stored",
            storedTestSend(
              call(
                o.admin,
                "POST",
                `/api/email/templates/${stored}/test-send`,
                {
                  toEmail: "inbox@example.test",
                },
              ),
              route({ templateId: stored }),
            ),
          ),
        ),
      ).toMatchObject({ success: true });
      expect(sent()).toBe(first + 2);
      const before = await tenantState(o.tenant);
      const asked = resendCalls.length;

      await suspend(o.tenant);
      await refused(
        "POST draft",
        draftTestSend(
          call(o.admin, "POST", "/api/email/templates/test-send", draft),
        ),
      );
      await refused(
        "POST stored",
        storedTestSend(
          call(o.admin, "POST", `/api/email/templates/${stored}/test-send`, {
            toEmail: "inbox@example.test",
          }),
          route({ templateId: stored }),
        ),
      );
      expect(resendCalls.slice(asked), "Resend calls after suspension").toEqual(
        [],
      );
      await expect(tenantState(o.tenant)).resolves.toEqual(before);
    });

    it("pdf-templates/index.ts (store): reads, create, update and archive answer the active administrator, and refuse the same administrator once suspended, leaving the templates as they were", async () => {
      const o = await org("pdf");

      const create = async (name: string) =>
        pdfTemplateAnswerSchema.parse(
          await ok(
            `POST ${name}`,
            createPdf(
              call(o.admin, "POST", "/api/pdf-templates", { name, design: {} }),
            ),
            201,
          ),
        ).template.id;

      const id = await create("Receipt");
      const spare = await create("Spare");
      await ok(
        "DELETE",
        archivePdf(
          call(o.admin, "DELETE", `/api/pdf-templates/${spare}`),
          route({ templateId: spare }),
        ),
        204,
      );
      await ok(
        "PUT",
        updatePdf(
          call(o.admin, "PUT", `/api/pdf-templates/${id}`, {
            name: "Renamed",
          }),
          route({ templateId: id }),
        ),
      );
      expect(
        pdfTemplatesAnswerSchema
          .parse(
            await ok(
              "GET",
              listPdf(call(o.admin, "GET", "/api/pdf-templates")),
            ),
          )
          .templates.map((template) => template.id),
      ).toEqual([id]);
      expect(
        pdfTemplateAnswerSchema.parse(
          await ok(
            "GET template",
            readPdf(
              call(o.admin, "GET", `/api/pdf-templates/${id}`),
              route({ templateId: id }),
            ),
          ),
        ),
      ).toMatchObject({ template: { id, name: "Renamed" } });
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "GET",
        listPdf(call(o.admin, "GET", "/api/pdf-templates")),
        id,
      );
      await refused(
        "GET template",
        readPdf(
          call(o.admin, "GET", `/api/pdf-templates/${id}`),
          route({ templateId: id }),
        ),
        "Renamed",
      );
      await refused(
        "POST",
        createPdf(
          call(o.admin, "POST", "/api/pdf-templates", {
            name: "Late",
            design: {},
          }),
        ),
      );
      await refused(
        "PUT",
        updatePdf(
          call(o.admin, "PUT", `/api/pdf-templates/${id}`, { name: "Late" }),
          route({ templateId: id }),
        ),
      );
      await refused(
        "DELETE",
        archivePdf(
          call(o.admin, "DELETE", `/api/pdf-templates/${id}`),
          route({ templateId: id }),
        ),
      );
      await expect(tenantState(o.tenant)).resolves.toEqual(before);
    });
  },
);
