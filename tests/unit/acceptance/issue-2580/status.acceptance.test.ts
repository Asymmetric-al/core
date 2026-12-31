import { randomUUID } from "node:crypto";

import { requestScopeOf } from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { requestScopeHeaders } from "@asym/database/request-scope-headers";
import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";

import { GET as readImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import { accessSubject } from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import { importAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import type { ImportHandlerPorts } from "../../../../packages/api/src/admin/imports-migration/import-handlers";
import { importStatusReader } from "../../../../packages/api/src/admin/imports-migration/signed-in-import-status";
import {
  assignmentId,
  isCurrentUserRead,
  offlineFetch,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { refusalBody } from "../issue-2545/harness";
import { answerRpc } from "../issue-2552/harness";
import { turnOn } from "../issue-2557/harness";
import { confirmedImport } from "../issue-2557/job-scenarios";
import type { Confirmed } from "../issue-2557/job-scenarios";
import { memoryWorld } from "../issue-2557/memory-world";
import { projectionWorld, restored } from "../issue-2589/projection-world";
import { repositorySources } from "../shared/phase-30-sources";

interface Person {
  readonly token: string;
  readonly userId: string;
  readonly profileId: string;
  readonly tenantId: string;
  readonly assignmentId: string;
  readonly hidden: boolean;
}

const NAME = "People import, 1 May 2027, 09:00";

let c: Confirmed;
let people: Record<"ana" | "bo" | "cara" | "dee", Person>;
let failing: boolean;

const all = () => Object.values(people);

const authOf = (person: Person): AuthContext => ({
  userId: person.userId,
  email: null,
  tenantId: person.tenantId,
  role: "admin",
  memberships: [],
  assignment: {
    assignmentId: person.assignmentId,
    userId: person.userId,
    tenantId: person.tenantId,
    revision: "1",
    membershipRole: "staff",
    staffRole: "finance",
    isTenantAdmin: false,
  },
  assignmentDenial: null,
  profileId: person.profileId,
  isAuthenticated: true,
});

const personOfRequest = ({ headers }: Request) => {
  const token = headers.get("authorization")?.replace("Bearer ", "");
  const assignment = headers.get("x-asym-assignment");

  const found = all().find(
    (person) =>
      person.token === token ||
      (token === "test-anon-key" && person.assignmentId === assignment),
  );

  if (found === undefined) {
    throw new Error("Nobody asked");
  }

  return found;
};

const ask = async (person: Person) => {
  const ports: ImportHandlerPorts = {
    ...c.ports,
    hidesValues: async (_request, subject) =>
      await Promise.resolve(
        all().some(
          ({ profileId, hidden }) => hidden && profileId === subject.personId,
        ),
      ),
    later: () => undefined,
  };

  return await runWithImportPorts(
    ports,
    async () =>
      await readImport(
        new NextRequest(
          `http://localhost/api/admin/data-tools/imports/${c.id}`,
          {
            headers: {
              authorization: `Bearer ${person.token}`,
              "x-asym-role-class": "staff",
            },
          },
        ),
      ),
  );
};

const seenBy = async (person: Person) => {
  const response = await ask(person);
  expect(response.status).toBe(200);

  return importAnswer.parse(await response.json());
};

const refusedTo = async (person: Person) =>
  refusalBody.parse(await (await ask(person)).json()).code;

const streamedTo = async (
  person: Person,
  importId = c.id,
  ports: Partial<Parameters<typeof importStatusReader>[1]> = {},
) =>
  await importStatusReader(
    async () =>
      await Promise.resolve(
        createClient<Database>("http://127.0.0.1:54321", "test-anon-key", {
          auth: { persistSession: false, autoRefreshToken: false },
          global: {
            headers: requestScopeHeaders(requestScopeOf(authOf(person))),
          },
        }),
      ),
    { ...ports, access: c.permissions.ports },
    { assignmentId: person.assignmentId, userId: person.userId },
  )(accessSubject(person), importId);

const open = async () => {
  failing = false;
  const profile = "00000000-0000-4000-8000-000000000011";
  const world = memoryWorld(tenantId, profile, { assignmentId, userId });
  await turnOn(world);
  await turnOn(world, world.B);
  c = await confirmedImport(world);

  const ana: Person = {
    token: "ana",
    userId,
    profileId: profile,
    tenantId,
    assignmentId,
    hidden: false,
  };

  const colleague = await world.addColleague(tenantId);

  people = {
    ana,
    bo: {
      token: "bo",
      userId: colleague.userId,
      profileId: "00000000-0000-4000-8000-000000000022",
      tenantId,
      assignmentId: colleague.assignmentId,
      hidden: true,
    },
    cara: {
      token: "cara",
      userId: world.assignmentOf(world.B).userId,
      profileId: world.personOf(world.B),
      tenantId: world.B,
      assignmentId: world.assignmentOf(world.B).assignmentId,
      hidden: false,
    },
    dee: {
      token: "dee",
      userId: "11111111-1111-4111-8111-000000000004",
      profileId: "00000000-0000-4000-8000-000000000044",
      tenantId,
      assignmentId: "00000000-0000-4000-8000-000000000454",
      hidden: false,
    },
  };

  c.permissions.grant(people.bo.profileId, "imports.view", { tenantId });

  offlineFetch(async ({ pathname }, request) => {
    const person = personOfRequest(request);

    if (isCurrentUserRead(request)) {
      return Response.json({ id: person.userId });
    }

    if (pathname === "/rest/v1/profiles") {
      return Response.json({ id: person.profileId });
    }

    if (pathname === "/rest/v1/rpc/current_user_assignments") {
      return Response.json([
        {
          id: person.assignmentId,
          user_id: person.userId,
          tenant_id: person.tenantId,
          role: "staff",
          staff_role: "finance",
          is_tenant_admin: false,
          updated_at: "2026-11-01T00:00:00Z",
        },
      ]);
    }

    if (
      pathname === "/rest/v1/rpc/check_staff_session" &&
      !request.headers.has("x-asym-tenant")
    ) {
      return Response.json({
        state: "active",
        user_id: person.userId,
        session_id: "00000000-0000-4000-8000-000000000153",
      });
    }

    expect(request.headers.get("x-asym-tenant")).toBe(person.tenantId);
    expect(request.headers.get("x-asym-assignment")).toBe(person.assignmentId);

    return failing
      ? Response.json({ code: "57014", message: "" }, { status: 500 })
      : await answerRpc(c.world.backend, { staffOf: person.tenantId }, request);
  });
};

describe("#2580 the status is read for one person, on each request", () => {
  beforeEach(open);

  it("gives every person their own answer while they all ask at once", async () => {
    const { ana, bo, cara, dee } = people;

    const [first, follower, foreign, without, again, followerAgain] =
      await Promise.all([
        seenBy(ana),
        seenBy(bo),
        refusedTo(cara),
        refusedTo(dee),
        seenBy(ana),
        seenBy(bo),
      ]);

    expect(first).toMatchObject({
      hidden: false,
      name: NAME,
      followOnly: false,
      status: { code: "importing" },
      end: { wish: "cancel" },
    });
    expect(first.prepared).not.toBeNull();
    expect(again).toEqual(first);

    expect(follower).toMatchObject({
      hidden: true,
      name: null,
      followOnly: true,
      prepared: null,
      end: null,
      status: { code: "importing" },
    });
    expect(followerAgain).toEqual(follower);
    expect(foreign).toBe("import_not_found");
    expect(without).toBe("access_refused");
  });

  it("keeps no answer: the next read holds the new state, for each of them", async () => {
    const { ana, bo } = people;
    await expect(seenBy(ana)).resolves.toMatchObject({
      outcomes: { written: 0 },
    });
    await expect(seenBy(bo)).resolves.toMatchObject({
      outcomes: { written: 0 },
    });

    await c.start();
    await c.drain();

    for (const person of [ana, bo]) {
      await expect(seenBy(person)).resolves.toMatchObject({
        status: { code: "done" },
        outcomes: { written: 3 },
        end: null,
      });
    }

    c.take("imports.view");
    c.take("imports.prepare");
    await expect(refusedTo(ana)).resolves.toBe("access_refused");
  });

  it("lets no browser and no proxy keep the answer", async () => {
    for (const person of [people.ana, people.bo]) {
      const { headers } = await ask(person);
      expect(headers.get("cache-control")).toBe("no-store");
    }
  });
});

describe("#2580 the status that comes with the page", () => {
  beforeEach(open);

  it("is each person's own, and holds the state and the count alone", async () => {
    const { ana, bo, cara, dee } = people;

    const importing = {
      status: { code: "importing", label: "Importing" },
      progress: "Saving 0 of 3 rows",
    };

    await expect(
      Promise.all(
        [ana, cara, bo, dee, ana].map(
          async (person) => await streamedTo(person),
        ),
      ),
    ).resolves.toEqual([importing, null, importing, null, importing]);

    await c.start();
    await c.drain();

    await expect(streamedTo(ana)).resolves.toEqual({
      status: { code: "done", label: "Done" },
      progress: "3 of 3 rows finished",
    });
  });

  it("#2607 brings the second label along, and does without it when it can't be read", async () => {
    const reversal = projectionWorld({ importId: c.id, tenantId });
    const { people: correction, openReversal } = reversal.ports;
    const ports = { people: correction, openReversal };
    reversal.confirmed([restored(randomUUID())]);

    await expect(streamedTo(people.ana, c.id, ports)).resolves.toEqual({
      status: { code: "importing", label: "Importing" },
      progress: "Saving 0 of 3 rows",
      reversalLabel: { code: "reversing", label: "Reversing" },
    });

    await expect(streamedTo(people.cara, c.id, ports)).resolves.toBeNull();

    reversal.state.failing = "read_import_reversals";
    await expect(streamedTo(people.ana, c.id, ports)).resolves.toEqual({
      status: { code: "importing", label: "Importing" },
      progress: "Saving 0 of 3 rows",
    });
  });

  it("is left out when it cannot be read or the address is broken", async () => {
    const { ana } = people;

    await expect(streamedTo(ana, "not-an-id")).resolves.toBeNull();
    failing = true;
    await expect(streamedTo(ana)).resolves.toBeNull();
  });
});

describe("#2580 where the status is read", () => {
  const sources = repositorySources();

  const PAGE =
    "apps/admin/app/(app)/granted/data-tools/imports/[importId]/page.tsx";

  const API = "packages/api/src/admin/imports-migration/";

  const read = (file: string) => {
    const text = sources.get(file);

    if (text === undefined) {
      throw new Error(`${file} is missing`);
    }

    return text;
  };

  const path = [
    PAGE,
    "apps/admin/features/data-tools/import-page/streamed-status.tsx",
    "apps/admin/features/data-tools/import-page/import-steps.tsx",
    "apps/admin/features/data-tools/import-page/polling.ts",
    "apps/admin/features/data-tools/open-data-tools.ts",
    `${API}signed-in-import-status.ts`,
    `${API}import-progress.ts`,
    `${API}import-queries.ts`,
    `${API}import-handlers.ts`,
  ];

  it("streams under a Suspense boundary", () => {
    expect(read(PAGE)).toMatch(
      /<Suspense fallback=\{.+\}>\s*<StreamedStatus\b/u,
    );
  });

  const SHARED =
    /["']use cache|unstable_cache|cacheLife|cacheTag|revalidate(?:Path|Tag)\b|const revalidate\b|force-cache|supabaseAdmin|service_role/u;

  const LIVE =
    /\.channel\(|postgres_changes|EventSource|WebSocket|presence|inngest\/realtime/iu;

  it.each(path)("shares nothing between people in %s", (file) => {
    expect(SHARED.exec(read(file))).toBeNull();
  });

  it.each(path)("opens no live channel in %s", (file) => {
    expect(LIVE.exec(read(file))).toBeNull();
  });
});
