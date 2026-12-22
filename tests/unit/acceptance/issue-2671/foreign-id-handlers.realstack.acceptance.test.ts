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

import { GET as readGift } from "../../../../packages/api/src/admin/contribution-operations/route";
import { relinkPOST as relinkGift } from "../../../../packages/api/src/admin/contributions/posting-commands";
import { GET as readPerson } from "../../../../packages/api/src/admin/crm/detail";
import { GET as readCareProfile } from "../../../../packages/api/src/admin/member-care/directory-detail";
import { POST as writeCareNote } from "../../../../packages/api/src/admin/member-care/private-notes";
import { POST as endMembership } from "../../../../packages/api/src/admin/members/revoke";
import { POST as renameSite } from "../../../../packages/api/src/admin/sites/identity";
import { cancelRecurring as stopMonthlyGift } from "../../../../packages/api/src/donor-portal/recurring-routes";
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
  onlyIn,
  openSweep,
} from "../database-guards/foreign-id-sweep";

import type { Organization } from "../database-guards/foreign-id-organizations";
import type { CallerKind, Sweep } from "../database-guards/foreign-id-sweep";
import type { JsonObject } from "@asym/database/types";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "foreign-id-sweep");
});

type Send = (method: string, path: string, body?: JsonObject) => NextRequest;

type RouteCase = {
  family: string;
  act: string;
  kind: Exclude<CallerKind, "anon">;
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
      relinkGift(
        send("POST", "/admin/contributions/relink", {
          stagedGiftId: valueOf(target, "public.staged_gifts"),
          donorId: valueOf(target, "public.donors"),
          expectedUpdatedAt: valueOf(
            target,
            "public.staged_gifts",
            "updated_at",
          ),
          reason: "Sweep",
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

      return changeTask(
        send("PATCH", `/missionary/tasks/${task}`, { title: "Sweep" }),
        { params: Promise.resolve({ taskId: task }) },
      );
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
    let ids: Map<Organization, string[]>;

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");
      sweep = await openSweep(db);
      const { north, south } = sweep.organizations;
      ids = new Map([
        [north, await onlyIn(sweep, north, south)],
        [south, await onlyIn(sweep, south, north)],
      ]);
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

    async function answerTo(
      { kind, call }: RouteCase,
      own: Organization,
      target: Organization,
      claimed = own,
    ) {
      await db.query("SAVEPOINT route");

      try {
        requests.actAs({
          user: own[kind].user,
          claims: await claimsOf(db, kind, own),
        });

        const before = await fingerprint(sweep, sweep.watched, target);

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
        const after = await fingerprint(sweep, sweep.watched, target);

        return {
          unexpected: requests.unexpected.splice(0),
          status: response.status,
          shown: marksIn(
            text,
            { organization: target, ids: ids.get(target) ?? [] },
            new Set(),
          ),
          wrote: [...after.keys()].filter(
            (table) => before.get(table) !== after.get(table),
          ),
        };
      } finally {
        await requests.settled();
        await db.query("ROLLBACK TO SAVEPOINT route");
      }
    }

    it.each(ROUTES)("$family: $act", LONG, async (route) => {
      const { north, south } = sweep.organizations;

      for (const [own, foreign] of [
        [north, south],
        [south, north],
      ] as const) {
        const mine = await answerTo(route, own, own);
        expect(mine.unexpected).toEqual([]);
        expect([200, 201, 202]).toContain(mine.status);
        expect(mine.shown.length + mine.wrote.length).toBeGreaterThan(0);

        await expect(answerTo(route, own, foreign)).resolves.toEqual({
          unexpected: [],
          status: 404,
          shown: [],
          wrote: [],
        });
        await expect(answerTo(route, own, foreign, foreign)).resolves.toEqual({
          unexpected: [],
          status: 401,
          shown: [],
          wrote: [],
        });
      }
    });
  },
);
