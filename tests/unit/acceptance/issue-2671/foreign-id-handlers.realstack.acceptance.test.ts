import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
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

import { PATCH as editComment } from "../../../../packages/api/src/admin/comments/comment";
import {
  GET as readGift,
  POST as actOnGift,
} from "../../../../packages/api/src/admin/contribution-operations/route";
import { GET as readPerson } from "../../../../packages/api/src/admin/crm/detail";
import { DELETE_NAMED_VIEW as deleteNamedView } from "../../../../packages/api/src/admin/crm/table-preferences/route";
import { DELETE as deleteLocation } from "../../../../packages/api/src/admin/locations/index";
import { GET as readCareProfile } from "../../../../packages/api/src/admin/member-care/directory-detail";
import { GET_OF_CASE as readCaseFiles } from "../../../../packages/api/src/admin/member-care/case-files";
import {
  DELETE as endCareEmergency,
  POST as startCareEmergency,
  POST_REVIEW as reviewCareEmergency,
} from "../../../../packages/api/src/admin/member-care/emergency-access";
import {
  GET as readIntake,
  GET_OF_CASE as readCaseIntakes,
  PATCH as closeIntake,
  POST_CASE as startCaseFromIntake,
  PUT_RECEIVER as nameReceiver,
} from "../../../../packages/api/src/admin/member-care/intakes";
import { POST as writeCareNote } from "../../../../packages/api/src/admin/member-care/private-notes";
import {
  GET as readSealedCase,
  GET_LOG as readSealedLog,
  GET_PEOPLE as readSealedPeople,
  PATCH as closeSealedCase,
  POST_ENTRY as writeSealedNote,
  POST_TAKE_OVER as takeOverSealedCase,
  PUT_PERSON as putPersonOnCase,
} from "../../../../packages/api/src/admin/member-care/sealed-case";
import {
  GET as readSealedCases,
  POST as startSealedCase,
} from "../../../../packages/api/src/admin/member-care/sealed-cases";
import { POST as endMembership } from "../../../../packages/api/src/admin/members/revoke";
import { POST as saveAutomationRule } from "../../../../packages/api/src/admin/mission-control-automations/route";
import { GET as readAdminPost } from "../../../../packages/api/src/admin/posts/post";
import { POST as renameSite } from "../../../../packages/api/src/admin/sites/identity";
import { PATCH as updateInboundRoute } from "../../../../packages/api/src/admin/support-hub/inbound-route";
import { POST as transferConversation } from "../../../../packages/api/src/admin/support-hub/transfer";
import { GET as readSupportTicket } from "../../../../packages/api/src/admin/support/ticket";
import {
  GET as readDonorBilling,
  POST as updateDonorBilling,
} from "../../../../packages/api/src/donor-portal/billing";
import { cancelRecurring as stopMonthlyGift } from "../../../../packages/api/src/donor-portal/recurring-routes";
import { DELETE as deleteEveMemory } from "../../../../packages/api/src/eve/admin-memory/route";
import { POST as mutateEveLaunch } from "../../../../packages/api/src/eve/launch-readiness/route";
import { hashEveModelPolicy } from "../../../../packages/api/src/eve/model-policy/evaluator";
import { PATCH as mutateEveModelPolicy } from "../../../../packages/api/src/eve/model-policy/route";
import { createDefaultEveModelPolicy } from "../../../../packages/api/src/eve/model-policy/schema";
import { POST as mutateEveRetention } from "../../../../packages/api/src/eve/retention/route";
import { GET as readMissionaryMetrics } from "../../../../packages/api/src/missionaries/metrics";
import { PATCH as changeSupporter } from "../../../../packages/api/src/missionary-portal/donor";
import { PATCH as changeTask } from "../../../../packages/api/src/missionary-portal/task";
import { GET as readComments } from "../../../../packages/api/src/posts/comments";
import { POST as withdrawUpdate } from "../../../../packages/api/src/posts/withdraw";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest1-harness";
import { seededRow } from "../database-guards/foreign-id-organizations";
import { databaseRequests } from "./foreign-id-requests";
import {
  claimsOf,
  fingerprint,
  marksIn,
  openSweep,
} from "../database-guards/foreign-id-sweep";

import type { Organization } from "../database-guards/foreign-id-organizations";
import type { CallerKind, Sweep } from "../database-guards/foreign-id-sweep";
import type { JsonObject } from "@asym/database/types";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "foreign-id-sweep");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "foreign-id-sweep-service-role");
});

type Send = (method: string, path: string, body?: JsonObject) => NextRequest;

type RouteCase = {
  family: string;
  act: string;
  kind: Exclude<CallerKind, "anon">;
  foreignStatus?: number;
  call: (target: Organization, send: Send) => Promise<Response>;
};

const LONG = { timeout: 120_000 };

const valueOf = (target: Organization, row: string, column = "id") =>
  String(seededRow(target, row)[column]);

const ROUTES: RouteCase[] = [
  {
    family: "Mission Control people",
    act: "read a person",
    kind: "staff",
    call: (target, send) =>
      readPerson(
        send("GET", `/admin/crm/records/${valueOf(target, "public.donors")}`),
      ),
  },
  {
    family: "Mission Control people",
    act: "end a membership",
    kind: "staff",
    call: (target, send) =>
      endMembership(
        send("POST", "/admin/members/revoke", {
          membershipId: valueOf(target, "authz.memberships"),
          reason: "Sweep",
        }),
      ),
  },
  {
    family: "Mission Control CRM",
    act: "delete a named table view",
    kind: "staff",
    call: (target, send) => {
      const viewId = valueOf(target, "public.crm_table_named_views");

      return deleteNamedView(
        send(
          "DELETE",
          `/admin/crm/table-preferences/views/${viewId}?tableId=crm.giftHistory`,
        ),
        { params: Promise.resolve({ viewId }) },
      );
    },
  },
  {
    family: "Mission Control comments",
    act: "edit a comment",
    kind: "staff",
    call: (target, send) => {
      const commentId = valueOf(target, "public.post_comments");

      return editComment(
        send("PATCH", `/admin/comments/${commentId}`, { content: "Sweep" }),
        { params: Promise.resolve({ commentId }) },
      );
    },
  },
  {
    family: "Mission Control posts",
    act: "read a post",
    kind: "staff",
    call: (target, send) => {
      const postId = valueOf(target, "public.posts");

      return readAdminPost(send("GET", `/admin/posts/${postId}`), {
        params: Promise.resolve({ postId }),
      });
    },
  },
  {
    family: "Mission Control locations",
    act: "delete a location",
    kind: "staff",
    call: (target, send) =>
      deleteLocation(
        send("DELETE", "/admin/locations", {
          id: valueOf(target, "public.locations"),
        }),
      ),
  },
  {
    family: "Mission Control support tickets",
    act: "read a ticket",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "public.support_tickets", "public_id");

      return readSupportTicket(send("GET", `/admin/support/tickets/${id}`), {
        params: Promise.resolve({ id }),
      });
    },
  },
  {
    family: "Mission Control support hub",
    act: "update an inbound route",
    kind: "operator",
    call: (target, send) => {
      const routeId = valueOf(target, "public.support_inbound_routes");

      return updateInboundRoute(
        send("PATCH", `/admin/support-hub/inbound-routes/${routeId}`, {
          isActive: false,
        }),
        { params: Promise.resolve({ routeId }) },
      );
    },
  },
  {
    family: "Mission Control automations",
    act: "update an automation rule",
    kind: "operator",
    call: (target, send) =>
      saveAutomationRule(
        send("POST", "/admin/mission-control-automations", {
          id: valueOf(target, "public.mission_control_automation_rules"),
          name: "Sweep rule",
          mode: "simple",
          trigger: { kind: "contribution_issue_created" },
          conditions: [{ kind: "always" }],
          actions: [{ kind: "create_task", issueType: "receipt_failed" }],
          runMode: "review_first",
          enabled: false,
        }),
      ),
  },
  {
    family: "Mission Control missionaries",
    act: "read missionary metrics",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "public.missionaries");

      return readMissionaryMetrics(send("GET", `/missionaries/${id}/metrics`), {
        params: Promise.resolve({ id }),
      });
    },
  },
  {
    family: "Eve admin memory",
    act: "delete a memory entry",
    kind: "operator",
    call: (target, send) =>
      deleteEveMemory(
        send("DELETE", "/eve/admin-memory", {
          entryId: valueOf(target, "public.eve_admin_memory_entries"),
          expectedVersion: Number(
            valueOf(target, "public.eve_admin_memory_entries", "version"),
          ),
        }),
      ),
  },
  {
    family: "Eve retention",
    act: "clear a retention hold",
    kind: "operator",
    call: (target, send) =>
      mutateEveRetention(
        send("POST", "/eve/retention", {
          action: "clear_hold",
          holdId: valueOf(target, "public.eve_retention_holds"),
          reason: "Sweep",
        }),
      ),
  },
  {
    family: "Mission Control contributions",
    act: "read a gift",
    kind: "staff",
    call: (target, send) => {
      const gift = valueOf(target, "public.donations");

      return readGift(send("GET", `/admin/contribution-operations/${gift}`), {
        params: Promise.resolve({ contributionId: gift }),
      });
    },
  },
  {
    family: "Mission Control contributions",
    act: "relink a staged gift",
    kind: "staff",
    call: (target, send) =>
      actOnGift(
        send("POST", "/admin/contribution-operations/actions", {
          contributionId: valueOf(target, "public.donations"),
          stagedGiftId: valueOf(target, "public.staged_gifts"),
          actionType: "donor_relink",
          sourceSurface: "contribution_hub",
          expectedStagedGiftUpdatedAt: valueOf(
            target,
            "public.staged_gifts",
            "updated_at",
          ),
          reason: "Sweep",
          confirmationToken: "sweep",
          payload: { donorId: valueOf(target, "public.donors") },
        }),
      ),
  },
  {
    family: "Mission Control care",
    act: "read a care profile",
    kind: "staff",
    call: (target, send) => {
      const worker = valueOf(target, "public.missionaries");

      return readCareProfile(
        send("GET", `/admin/member-care/directory/${worker}`),
        { params: Promise.resolve({ id: worker }) },
      );
    },
  },
  {
    family: "Mission Control care",
    act: "write a private note",
    kind: "staff",
    call: (target, send) =>
      writeCareNote(
        send("POST", "/admin/member-care/private-notes", {
          personnelId: valueOf(target, "public.missionaries"),
          content: "Sweep",
        }),
      ),
  },
  {
    family: "Mission Control sealed care",
    act: "list a worker's cases",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "public.missionaries");

      return readSealedCases(
        send("GET", `/admin/member-care/directory/${id}/sealed-cases`),
        {
          params: Promise.resolve({ id }),
        },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "start a case",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "public.missionaries");

      return startSealedCase(
        send("POST", `/admin/member-care/directory/${id}/sealed-cases`, {
          purpose: "Sweep",
          requestId: randomUUID(),
        }),
        {
          params: Promise.resolve({ id }),
        },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "read a case",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "private.sealed_care_cases");

      return readSealedCase(
        send("GET", `/admin/member-care/sealed-cases/${id}`),
        {
          params: Promise.resolve({ id }),
        },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "close a case",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "private.sealed_care_cases");

      return closeSealedCase(
        send("PATCH", `/admin/member-care/sealed-cases/${id}`, {
          closed: true,
        }),
        {
          params: Promise.resolve({ id }),
        },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "add a note",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "private.sealed_care_cases");

      return writeSealedNote(
        send("POST", `/admin/member-care/sealed-cases/${id}/entries`, {
          content: "Sweep",
          requestId: randomUUID(),
        }),
        {
          params: Promise.resolve({ id }),
        },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "read who can join",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "private.sealed_care_cases");

      return readSealedPeople(
        send("GET", `/admin/member-care/sealed-cases/${id}/people`),
        {
          params: Promise.resolve({ id }),
        },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "read the log",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "private.sealed_care_cases");

      return readSealedLog(
        send("GET", `/admin/member-care/sealed-cases/${id}/log`),
        {
          params: Promise.resolve({ id }),
        },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "take over a case",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "care case without a lead");

      return takeOverSealedCase(
        send("POST", `/admin/member-care/sealed-cases/${id}/take-over`),
        {
          params: Promise.resolve({ id }),
        },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "start emergency access",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "public.missionaries");

      return startCareEmergency(
        send("POST", `/admin/member-care/directory/${id}/emergency-access`, {
          reason: "Nobody on the team answers and I am worried",
          requestId: randomUUID(),
        }),
        {
          params: Promise.resolve({ id }),
        },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "end emergency access",
    kind: "staff",
    foreignStatus: 200,
    call: (target, send) => {
      const id = valueOf(target, "own care emergency");

      return endCareEmergency(
        send("DELETE", `/admin/member-care/emergency-access/${id}`),
        {
          params: Promise.resolve({ id }),
        },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "review emergency access",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "private.sealed_care_emergency_reviews");

      return reviewCareEmergency(
        send("POST", `/admin/member-care/emergency-access/reviews/${id}`, {
          note: "Sweep",
          sawTakeOver: false,
        }),
        {
          params: Promise.resolve({ id }),
        },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "put a person on a case",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "private.sealed_care_cases");

      return putPersonOnCase(
        send("PUT", `/admin/member-care/sealed-cases/${id}/people`, {
          userId: valueOf(target, "care colleague profile", "user_id"),
          careRole: "carer",
        }),
        { params: Promise.resolve({ id }) },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "read a conversation from Support",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "private.sealed_care_intakes");

      return readIntake(send("GET", `/admin/member-care/intakes/${id}`), {
        params: Promise.resolve({ id }),
      });
    },
  },
  {
    family: "Mission Control sealed care",
    act: "close a conversation from Support",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "private.sealed_care_intakes");

      return closeIntake(
        send("PATCH", `/admin/member-care/intakes/${id}`, { closed: true }),
        { params: Promise.resolve({ id }) },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "start a case from a conversation",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "private.sealed_care_intakes");

      return startCaseFromIntake(
        send("POST", `/admin/member-care/intakes/${id}/case`, {
          personnelId: valueOf(target, "public.missionaries"),
          purpose: "Sweep",
          requestId: randomUUID(),
        }),
        { params: Promise.resolve({ id }) },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "list a case's conversations",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "private.sealed_care_cases");

      return readCaseIntakes(
        send("GET", `/admin/member-care/sealed-cases/${id}/intakes`),
        { params: Promise.resolve({ id }) },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "list a case's files",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "private.sealed_care_cases");

      return readCaseFiles(
        send("GET", `/admin/member-care/sealed-cases/${id}/files`),
        { params: Promise.resolve({ id }) },
      );
    },
  },
  {
    family: "Mission Control sealed care",
    act: "name who receives conversations",
    kind: "staff",
    foreignStatus: 409,
    call: (target, send) =>
      nameReceiver(
        send("PUT", "/admin/member-care/receiving", {
          userId: valueOf(target, "care colleague profile", "user_id"),
          receives: true,
        }),
      ),
  },
  {
    family: "Support Hub",
    act: "hand a conversation to Member Care",
    kind: "staff",
    call: (target, send) => {
      const id = valueOf(target, "public.support_conversations");

      return transferConversation(
        send("POST", `/admin/support/conversations/${id}/transfer`, {}),
        { params: Promise.resolve({ id }) },
      );
    },
  },
  {
    family: "Web Studio",
    act: "rename a site",
    kind: "staff",
    call: (target, send) =>
      renameSite(
        send("POST", "/admin/sites/identity", {
          siteId: valueOf(target, "public.sites"),
          name: "Sweep",
        }),
      ),
  },
  {
    family: "missionary workspace",
    act: "change a supporter",
    kind: "missionary",
    call: (target, send) => {
      const donor = valueOf(target, "public.donors");

      return changeSupporter(
        send("PATCH", `/missionary/donors/${donor}`, { location: "Sweep" }),
        { params: Promise.resolve({ donorId: donor }) },
      );
    },
  },
  {
    family: "missionary workspace",
    act: "change a task",
    kind: "missionary",
    call: (target, send) => {
      const task = valueOf(target, "public.missionary_tasks");

      const request = send("PATCH", `/missionary/tasks/${task}`, {
        title: "Sweep",
        expectedVersion: Number(
          valueOf(target, "public.missionary_tasks", "row_version"),
        ),
      });

      request.headers.set("idempotency-key", randomUUID());

      return changeTask(request, {
        params: Promise.resolve({ taskId: task }),
      });
    },
  },
  {
    family: "missionary workspace",
    act: "withdraw an update",
    kind: "missionary",
    call: (target, send) => {
      const update = valueOf(target, "public.posts");

      return withdrawUpdate(send("POST", `/posts/${update}/withdraw`), {
        params: Promise.resolve({ postId: update }),
      });
    },
  },
  {
    family: "donor portal",
    act: "read an update's comments",
    kind: "donor",
    call: (target, send) => {
      const update = valueOf(target, "approved update");

      return readComments(send("GET", `/posts/${update}/comments`), {
        params: Promise.resolve({ postId: update }),
      });
    },
  },
  {
    family: "donor portal",
    act: "stop a monthly gift",
    kind: "donor",
    call: (target, send) => {
      const gift = valueOf(target, "public.recurring_groups");

      return stopMonthlyGift(
        send("POST", `/donor/recurring/${gift}/cancel`, {
          revision: Number(
            valueOf(target, "public.recurring_groups", "commitment_revision"),
          ),
          key: randomUUID(),
        }),
        { params: Promise.resolve({ groupId: gift }) },
      );
    },
  },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "no route answers or acts on another organization's ID (real handlers on the real database, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const requests = databaseRequests(db);
    let sweep: Sweep;

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");
      sweep = await openSweep(db);
    }, LONG.timeout);

    beforeEach(() => {
      vi.stubGlobal("fetch", requests.fetch);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    afterAll(async () => {
      await db.query("ROLLBACK");
      await db.end();
    });

    async function runRoute(
      { kind, call }: RouteCase,
      own: Organization,
      target: Organization,
      options: {
        claimed?: Organization;
        other?: Organization;
        setup?: () => Promise<void>;
        inspect?: () => Promise<void>;
      } = {},
    ) {
      const claimed = options.claimed ?? own;
      await db.query("SAVEPOINT route");

      try {
        if (options.setup) {
          await options.setup();
        }

        requests.seen.splice(0);
        requests.unexpected.splice(0);
        requests.actAs({
          user: own[kind].user,
          claims: await claimsOf(db, kind, own),
        });

        const beforeTarget = await fingerprint(sweep, sweep.watched, target);

        const beforeOther = options.other
          ? await fingerprint(sweep, sweep.watched, options.other)
          : null;

        const headers = new Headers({
          authorization: "Bearer caller",
          "content-type": "application/json",
          "x-asym-role-class": kind === "operator" ? "staff" : kind,
        });

        if (claimed !== own) {
          headers.set("x-asym-tenant", claimed.side.tenant);
        }

        const send: Send = (method, path, body) =>
          new NextRequest(`https://core.example.test/api${path}`, {
            method,
            headers,
            body: body && JSON.stringify(body),
          });

        const response = await call(target, send);
        const text = await response.text();
        await requests.settled();

        const afterTarget = await fingerprint(sweep, sweep.watched, target);

        const afterOther = options.other
          ? await fingerprint(sweep, sweep.watched, options.other)
          : null;

        if (options.inspect) {
          await options.inspect();
        }

        return {
          unexpected: requests.unexpected.splice(0),
          seen: requests.seen.splice(0),
          status: response.status,
          text,
          shown: marksIn(text, [], target, sweep.values.get(target) ?? []),
          shownOther: options.other
            ? marksIn(
                text,
                [],
                options.other,
                sweep.values.get(options.other) ?? [],
              )
            : [],
          wrote: [...afterTarget.keys()].filter(
            (table) => beforeTarget.get(table) !== afterTarget.get(table),
          ),
          wroteOther:
            beforeOther && afterOther
              ? [...afterOther.keys()].filter(
                  (table) => beforeOther.get(table) !== afterOther.get(table),
                )
              : [],
        };
      } finally {
        await requests.settled();
        await db.query("ROLLBACK TO SAVEPOINT route");
      }
    }

    async function answerTo(
      route: RouteCase,
      own: Organization,
      foreign: Organization,
      claimed = own,
    ) {
      const { unexpected, status, shown, wrote, wroteOther } = await runRoute(
        route,
        own,
        foreign,
        { claimed, other: own },
      );

      return { unexpected, status, shown, wrote, wroteOther };
    }

    it.each(ROUTES)("$family: $act", LONG, async (route) => {
      const { north, south } = sweep.organizations;

      for (const [own, foreign] of [
        [north, south],
        [south, north],
      ] as const) {
        const mine = await runRoute(route, own, own, { other: foreign });
        expect(mine.unexpected).toEqual([]);
        expect([200, 201, 202]).toContain(mine.status);
        expect(mine.shown.length + mine.wrote.length).toBeGreaterThan(0);
        expect(mine.shownOther).toEqual([]);
        expect(mine.wroteOther).toEqual([]);

        await expect(answerTo(route, own, foreign)).resolves.toEqual({
          unexpected: [],
          status: route.foreignStatus ?? 404,
          shown: [],
          wrote: [],
          wroteOther: [],
        });
        await expect(answerTo(route, own, foreign, foreign)).resolves.toEqual({
          unexpected: [],
          status: 401,
          shown: [],
          wrote: [],
          wroteOther: [],
        });
      }
    });

    it(
      "Eve model policy: evaluates a platform policy on the operator's session and refuses another organization's policy without changing either organization",
      LONG,
      async () => {
        const { north, south } = sweep.organizations;
        const policyDoc = createDefaultEveModelPolicy();
        const policyHash = await hashEveModelPolicy(policyDoc);

        const evaluatePolicy = (policyId: string): RouteCase => ({
          family: "Eve model policy",
          act: "evaluate a model policy draft",
          kind: "operator",
          call: (_target, send) =>
            mutateEveModelPolicy(
              send("PATCH", "/eve/model-policy", {
                action: "evaluate",
                policyId,
              }),
            ),
        });

        for (const [own, foreign] of [
          [north, south],
          [south, north],
        ] as const) {
          const platformPolicyId = randomUUID();
          const foreignPolicyId = valueOf(foreign, "public.eve_model_policies");

          const preparePolicies = async () => {
            await db.query(
              `UPDATE public.eve_governance_state
                  SET emergency_off = false,
                      kill_switch_state = kill_switch_state
                        || '{"all_automation": false, "model_policy_changes": false}'::jsonb
                WHERE id = 'global'`,
            );
            await db.query(
              `INSERT INTO public.eve_model_policies
                 (id, scope_type, tenant_id, version, status, policy, policy_hash, eval_status, created_by_profile_id)
               VALUES (
                 $1,
                 'platform',
                 NULL,
                 (SELECT COALESCE(MAX(version), 0) + 1
                    FROM public.eve_model_policies
                   WHERE scope_type = 'platform'),
                 'draft',
                 $2::jsonb,
                 $3,
                 'not_evaluated',
                 $4
               )`,
              [
                platformPolicyId,
                JSON.stringify(policyDoc),
                policyHash,
                valueOf(own, "operator profile"),
              ],
            );
            await db.query(
              `UPDATE public.eve_model_policies
                  SET status = 'draft',
                      policy = $2::jsonb,
                      policy_hash = $3,
                      eval_status = 'not_evaluated',
                      evaluated_at = NULL
                WHERE id = $1`,
              [foreignPolicyId, JSON.stringify(policyDoc), policyHash],
            );
          };

          const platformResult = await runRoute(
            evaluatePolicy(platformPolicyId),
            own,
            foreign,
            {
              other: own,
              setup: preparePolicies,
              inspect: async () => {
                const stored = await db.query(
                  `SELECT status, eval_status, evaluated_at IS NOT NULL AS has_evaluated_at
                     FROM public.eve_model_policies
                    WHERE id = $1`,
                  [platformPolicyId],
                );

                expect(stored.rows).toEqual([
                  {
                    status: "evaluated",
                    eval_status: "passed",
                    has_evaluated_at: true,
                  },
                ]);

                const audit = await db.query(
                  `SELECT tenant_id, action, target, result
                     FROM public.eve_audit_events
                    WHERE tenant_id = $1
                      AND action = 'model_policy.evaluate'
                      AND target = $2`,
                  [own.side.tenant, `model_policy:${platformPolicyId}`],
                );

                expect(audit.rows).toEqual([
                  {
                    tenant_id: own.side.tenant,
                    action: "model_policy.evaluate",
                    target: `model_policy:${platformPolicyId}`,
                    result: "succeeded",
                  },
                ]);
              },
            },
          );

          expect(platformResult.unexpected).toEqual([]);
          expect(platformResult.status).toBe(200);
          expect(platformResult.shown).toEqual([]);
          expect(platformResult.wrote).toEqual([]);
          expect(platformResult.seen).toContain(
            "POST /rest/v1/rpc/platform_evaluate_eve_model_policy_draft",
          );
          expect(JSON.parse(platformResult.text)).toMatchObject({
            mutation: { action: "evaluate" },
          });

          const foreignResult = await runRoute(
            evaluatePolicy(foreignPolicyId),
            own,
            foreign,
            {
              other: own,
              setup: preparePolicies,
              inspect: async () => {
                const stored = await db.query(
                  `SELECT status, eval_status, evaluated_at
                     FROM public.eve_model_policies
                    WHERE id = $1`,
                  [foreignPolicyId],
                );

                expect(stored.rows).toEqual([
                  {
                    status: "draft",
                    eval_status: "not_evaluated",
                    evaluated_at: null,
                  },
                ]);

                const audits = await db.query(
                  `SELECT id
                     FROM public.eve_audit_events
                    WHERE action = 'model_policy.evaluate'
                      AND target = $1`,
                  [`model_policy:${foreignPolicyId}`],
                );

                expect(audits.rows).toEqual([]);
              },
            },
          );

          expect(foreignResult.unexpected).toEqual([]);
          expect(foreignResult.status).toBe(404);
          expect(foreignResult.shown).toEqual([]);
          expect(foreignResult.wrote).toEqual([]);
          expect(foreignResult.wroteOther).toEqual([]);

          const wrongHeaderResult = await runRoute(
            evaluatePolicy(foreignPolicyId),
            own,
            foreign,
            {
              claimed: foreign,
              other: own,
              setup: preparePolicies,
            },
          );

          expect(wrongHeaderResult.unexpected).toEqual([]);
          expect(wrongHeaderResult.status).toBe(401);
          expect(wrongHeaderResult.shown).toEqual([]);
          expect(wrongHeaderResult.wrote).toEqual([]);
          expect(wrongHeaderResult.wroteOther).toEqual([]);
        }
      },
    );

    it(
      "Eve launch readiness (withPlatformOperation): grants a permission in the caller's own organization and refuses a foreign grantee without sending an unexpected service-role request",
      LONG,
      async () => {
        const { north, south } = sweep.organizations;

        const route: RouteCase = {
          family: "Eve launch readiness",
          act: "grant a launch permission",
          kind: "operator",
          call: (target, send) =>
            mutateEveLaunch(
              send("POST", "/eve/launch-readiness", {
                kind: "permission",
                profileId: valueOf(target, "operator profile"),
                permission: "release.review",
                enabled: true,
                reason: "Sweep grant",
              }),
            ),
        };

        for (const [own, foreign] of [
          [north, south],
          [south, north],
        ] as const) {
          const ownProfileId = valueOf(own, "operator profile");

          const ownGrant = await runRoute(route, own, own, {
            other: foreign,
            inspect: async () => {
              const grant = await db.query(
                `SELECT tenant_id, profile_id, permission, is_active, reason
                   FROM public.eve_launch_permission_grants
                  WHERE tenant_id = $1
                    AND profile_id = $2
                    AND permission = 'release.review'`,
                [own.side.tenant, ownProfileId],
              );

              expect(grant.rows).toEqual([
                {
                  tenant_id: own.side.tenant,
                  profile_id: ownProfileId,
                  permission: "release.review",
                  is_active: true,
                  reason: "Sweep grant",
                },
              ]);
            },
          });

          expect(ownGrant.unexpected).toEqual([]);
          expect(ownGrant.status).toBe(200);
          expect(ownGrant.wrote).toContain(
            "public.eve_launch_permission_grants",
          );
          expect(ownGrant.shownOther).toEqual([]);
          expect(ownGrant.wroteOther).toEqual([]);
          expect(ownGrant.seen).toContain(
            "POST /rest/v1/rpc/grant_eve_launch_permission",
          );

          await expect(answerTo(route, own, foreign)).resolves.toEqual({
            unexpected: [],
            status: 404,
            shown: [],
            wrote: [],
            wroteOther: [],
          });
          await expect(answerTo(route, own, foreign, foreign)).resolves.toEqual(
            {
              unexpected: [],
              status: 401,
              shown: [],
              wrote: [],
              wroteOther: [],
            },
          );
        }
      },
    );

    it(
      "Donor portal billing: looks up the caller's donor, returns exact wallet and billing_unavailable answers, returns 404 without a linked donor, and refuses a foreign organization header",
      LONG,
      async () => {
        const { north, south } = sweep.organizations;

        const getBilling: RouteCase = {
          family: "Donor portal billing",
          act: "read billing state",
          kind: "donor",
          call: (_target, send) =>
            readDonorBilling(send("GET", "/donor-portal/billing")),
        };

        const postBilling: RouteCase = {
          family: "Donor portal billing",
          act: "update billing state",
          kind: "donor",
          call: (_target, send) =>
            updateDonorBilling(send("POST", "/donor-portal/billing", {})),
        };

        for (const [own, foreign] of [
          [north, south],
          [south, north],
        ] as const) {
          const ownGet = await runRoute(getBilling, own, own, {
            other: foreign,
          });

          expect(ownGet.unexpected).toEqual([]);
          expect(ownGet.status).toBe(200);
          expect(JSON.parse(ownGet.text)).toEqual({
            status: "not_linked",
            methods: [],
          });
          expect(ownGet.seen).toContain("GET /rest/v1/account_links");
          expect(ownGet.seen).toContain("POST /rest/v1/rpc/donor_own_record");
          expect(ownGet.wrote).toEqual([]);
          expect(ownGet.wroteOther).toEqual([]);

          const ownPost = await runRoute(postBilling, own, own, {
            other: foreign,
          });

          expect(ownPost.unexpected).toEqual([]);
          expect(ownPost.status).toBe(503);

          const parsedOwnPost = z
            .strictObject({
              code: z.literal("billing_unavailable"),
              error: z.literal(
                "Saved payment methods and billing settings aren't available here yet.",
              ),
              requestId: z.string().min(1),
            })
            .parse(JSON.parse(ownPost.text));

          expect(parsedOwnPost.code).toBe("billing_unavailable");
          expect(ownPost.seen).toContain("GET /rest/v1/account_links");
          expect(ownPost.seen).toContain("POST /rest/v1/rpc/donor_own_record");
          expect(ownPost.wrote).toEqual([]);
          expect(ownPost.wroteOther).toEqual([]);

          const unlinkDonor = async () => {
            await db.query(
              `DELETE FROM public.account_links
                WHERE tenant_id = $1 AND user_id = $2`,
              [own.side.tenant, own.donor.user],
            );
          };

          const unlinkedGet = await runRoute(getBilling, own, own, {
            other: foreign,
            setup: unlinkDonor,
          });

          expect(unlinkedGet.unexpected).toEqual([]);
          expect(unlinkedGet.status).toBe(404);
          expect(JSON.parse(unlinkedGet.text)).toMatchObject({
            error: "Donor record not found",
          });
          expect(unlinkedGet.seen).toContain("GET /rest/v1/account_links");
          expect(unlinkedGet.wrote).toEqual([]);
          expect(unlinkedGet.wroteOther).toEqual([]);

          const unlinkedPost = await runRoute(postBilling, own, own, {
            other: foreign,
            setup: unlinkDonor,
          });

          expect(unlinkedPost.unexpected).toEqual([]);
          expect(unlinkedPost.status).toBe(404);
          expect(JSON.parse(unlinkedPost.text)).toMatchObject({
            error: "Donor record not found",
          });
          expect(unlinkedPost.seen).toContain("GET /rest/v1/account_links");
          expect(unlinkedPost.wrote).toEqual([]);
          expect(unlinkedPost.wroteOther).toEqual([]);

          await expect(
            answerTo(getBilling, own, foreign, foreign),
          ).resolves.toEqual({
            unexpected: [],
            status: 401,
            shown: [],
            wrote: [],
            wroteOther: [],
          });
          await expect(
            answerTo(postBilling, own, foreign, foreign),
          ).resolves.toEqual({
            unexpected: [],
            status: 401,
            shown: [],
            wrote: [],
            wroteOther: [],
          });
        }
      },
    );
  },
);
