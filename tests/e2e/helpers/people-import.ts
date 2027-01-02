import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Page, Route as PlaywrightRoute } from "@playwright/test";
import { NextRequest } from "next/server";
import { z } from "zod";

import {
  GET as listMappings,
  POST as changeMapping,
} from "../../../apps/admin/app/api/admin/data-tools/remembered-mappings/route";
import { POST as editRows } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/edits/route";
import { POST as downloadRows } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/download/route";
import { POST as downloadResults } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/download-results/route";
import {
  PATCH as keepColumns,
  POST as sendColumns,
} from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/columns/route";
import { POST as confirmImport } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/confirm/route";
import { POST as endImport } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/end/route";
import {
  GET as listHeldRows,
  POST as leaveOutHeldRow,
} from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/held-rows/route";
import { POST as resumeImport } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/resume/route";
import { POST as confirmLetters } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/letters/route";
import { POST as readFileAgain } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/read/route";
import {
  DELETE as cancelUpload,
  GET as readFileStart,
  POST as startUpload,
  PUT as nextPart,
} from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/route";
import {
  PATCH as keepHeaderRow,
  POST as sendHeaderRow,
} from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/header-row/route";
import { POST as discardImport } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/discard/route";
import { POST as renameImport } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/name/route";
import { POST as clearColumn } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/clear/route";
import { POST as chooseMode } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/mode/route";
import { GET as readOutcomes } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/outcomes/route";
import {
  GET as readValues,
  PATCH as chooseValue,
} from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/values/route";
import { POST as confirmReversal } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/reversal/confirm/route";
import { GET as readReversalItems } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/reversal/items/route";
import { POST as prepareReversal } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/reversal/prepare/route";
import { POST as resumeReversal } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/reversal/resume/route";
import { GET as readReversal } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/reversal/route";
import { POST as stopReversal } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/reversal/stop/route";
import { GET as readRows } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/rows/route";
import { POST as decideRows } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/decisions/route";
import { POST as checkRows } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/plan/route";
import { GET as readProblems } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/problems/route";
import { GET as readImport } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import {
  GET as listImports,
  POST as startImport,
} from "../../../apps/admin/app/api/admin/data-tools/imports/route";
import { GET as readKinds } from "../../../apps/admin/app/api/admin/data-tools/import-kinds/route";
import { runDetached } from "../../../apps/admin/lib/detached";
import { keysOfLevel } from "../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { DataToolsKey } from "../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { HIDE_VALUES_COOKIE } from "../../../packages/api/src/admin/imports-migration/hide-values";
import {
  importAnswer,
  savedAnswer,
} from "../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../packages/api/src/admin/imports-migration/import-bindings";
import type { ImportHandlerPorts } from "../../../packages/api/src/admin/imports-migration/import-handlers";
import { createImportMatcher } from "../../../packages/api/src/admin/imports-migration/import-matcher";
import { createImportPlanJob } from "../../../packages/api/src/admin/imports-migration/import-plan-job";
import type { PersonRefusal } from "../../../packages/api/src/admin/imports-migration/import-owners";
import {
  guardReview,
  reviewOwner,
} from "../../unit/acceptance/issue-2579/review-owner";
import { createHeldReviewJob } from "../../../packages/api/src/admin/imports-migration/held-review-job";
import { createPeopleImportJob } from "../../../packages/api/src/admin/imports-migration/people-import-job";
import { runWithOperationResources } from "../../../packages/api/src/shared/with-operation";
import { deliver, drain } from "../../unit/acceptance/issue-2547/harness";
import { answerRpc, REGISTRY } from "../../unit/acceptance/issue-2552/harness";
import {
  MATCHES,
  saved as savedRecord,
  toColumns,
  checkRows as checkAgain,
  readImport as stored,
  stage,
  target,
  turnOn,
} from "../../unit/acceptance/issue-2557/harness";
import type { Stage } from "../../unit/acceptance/issue-2557/harness";
import {
  ORIGIN,
  rowsOfManifest,
} from "../../unit/acceptance/issue-2584/file-parts";
import { cellWorld } from "../../unit/acceptance/issue-2559/harness";
import { listWorldOn } from "../../unit/acceptance/issue-2562/list-world";
import {
  findKnownPeople,
  knownPeople,
} from "../../unit/acceptance/issue-2568/known-people";
import { boundSources } from "../../unit/acceptance/issue-2569/people";
import type { ProjectionWorld } from "../../unit/acceptance/issue-2589/projection-world";
import { PERSONAS, setScenario, signedInPerson } from "./data-tools";
import type { Persona } from "./data-tools";
import type { Scenario } from "../fixtures/data-tools-scenario";
import { serveExcelReader } from "./excel-reader";
import { signInAs, TENANTS } from "./tenant-address";

const PROFILE = "00000000-0000-4000-8000-000000000011";
const USER = "11111111-1111-1111-1111-111111111111";
const ASSIGNMENT = "00000000-0000-4000-8000-000000000152";
const API = "/api/admin/data-tools";
const SEAT = "x-seat";

type Route = (request: NextRequest) => Promise<Response>;

const ROUTES = {
  "GET import-kinds": readKinds,
  "GET remembered-mappings": listMappings,
  "POST remembered-mappings": changeMapping,
  "GET imports": listImports,
  "POST imports": startImport,
  "GET import": readImport,
  "GET file": readFileStart,
  "POST file": startUpload,
  "PUT file": nextPart,
  "DELETE file": cancelUpload,
  "POST file/read": readFileAgain,
  "POST file/letters": confirmLetters,
  "PATCH header-row": keepHeaderRow,
  "POST header-row": sendHeaderRow,
  "PATCH columns": keepColumns,
  "POST columns": sendColumns,
  "POST mode": chooseMode,
  "POST clear": clearColumn,
  "POST plan": checkRows,
  "GET values": readValues,
  "PATCH values": chooseValue,
  "GET rows": readRows,
  "POST decisions": decideRows,
  "POST edits": editRows,
  "POST download": downloadRows,
  "POST download-results": downloadResults,
  "GET problems": readProblems,
  "POST confirm": confirmImport,
  "POST end": endImport,
  "POST resume": resumeImport,
  "POST discard": discardImport,
  "POST name": renameImport,
  "GET outcomes": readOutcomes,
  "GET reversal": readReversal,
  "GET reversal/items": readReversalItems,
  "POST reversal/prepare": prepareReversal,
  "POST reversal/confirm": confirmReversal,
  "POST reversal/stop": stopReversal,
  "POST reversal/resume": resumeReversal,
  "GET held-rows": listHeldRows,
  "POST held-rows": leaveOutHeldRow,
} satisfies Readonly<Record<string, Route>>;

type RouteName = keyof typeof ROUTES;

type Request = RouteName | "PUT part";

const routeName = z.enum([
  "GET import-kinds",
  "GET remembered-mappings",
  "POST remembered-mappings",
  "GET imports",
  "POST imports",
  "GET import",
  "GET file",
  "POST file",
  "PUT file",
  "DELETE file",
  "POST file/read",
  "POST file/letters",
  "PATCH header-row",
  "POST header-row",
  "PATCH columns",
  "POST columns",
  "POST mode",
  "POST clear",
  "POST plan",
  "GET values",
  "PATCH values",
  "GET rows",
  "POST decisions",
  "POST edits",
  "POST download",
  "POST download-results",
  "GET problems",
  "POST confirm",
  "POST end",
  "POST resume",
  "POST discard",
  "POST name",
  "GET outcomes",
  "GET reversal",
  "GET reversal/items",
  "POST reversal/prepare",
  "POST reversal/confirm",
  "POST reversal/stop",
  "POST reversal/resume",
  "GET held-rows",
  "POST held-rows",
]);

interface SentPart {
  readonly byteLength: number;
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
}

const subjectOf = z.object({ subject: z.object({ type: z.string() }) });

const importRow = z.record(z.string(), z.json());

const boundAddress = z.object({ port: z.number() });

const SENT_HEADERS = /^(?:accept|content-type|cookie|origin|x-import-.*)$/;

const datasource = () =>
  new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://example.supabase.co")
    .origin;

type World = Pick<Stage["world"], "assignmentOf" | "backend" | "personOf">;

function answerFrom(world: World): typeof fetch {
  const outside = globalThis.fetch;

  return async (input, init) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);

    if (origin !== datasource()) {
      return await outside(input, init);
    }

    switch (pathname) {
      case "/auth/v1/user": {
        return Response.json({ id: world.assignmentOf(TENANTS.demo).userId });
      }

      case "/rest/v1/profiles": {
        return Response.json({ id: world.personOf(TENANTS.demo) });
      }

      case "/rest/v1/rpc/current_user_assignments": {
        const { assignmentId, userId } = world.assignmentOf(TENANTS.demo);

        return Response.json([
          {
            id: assignmentId,
            user_id: userId,
            tenant_id: TENANTS.demo,
            role: "staff",
            staff_role: "finance",
            is_tenant_admin: false,
            updated_at: "2026-11-01T00:00:00Z",
          },
        ]);
      }

      case "/rest/v1/field_policies": {
        return Response.json(rowsOfManifest());
      }

      default: {
        return await answerRpc(
          world.backend,
          { staffOf: TENANTS.demo },
          request,
        );
      }
    }
  };
}

const bodyOf = (incoming: IncomingMessage) =>
  new ReadableStream<Uint8Array>({
    async start(controller) {
      for await (const part of incoming) {
        controller.enqueue(z.instanceof(Uint8Array).parse(part));
      }

      controller.close();
    },
  });

function requestOf(
  incoming: IncomingMessage,
  base: string,
  signedIn: boolean,
): NextRequest {
  const headers = new Headers({
    "sec-fetch-site": "same-origin",
    "x-asym-role-class": "staff",
    "x-asym-tenant": TENANTS.demo,
  });

  if (signedIn) {
    headers.set("authorization", "Bearer offline-user");
  }

  for (const [name, value] of Object.entries(incoming.headers)) {
    if (SENT_HEADERS.test(name) && value !== undefined) {
      headers.set(name, String(value));
    }
  }

  const { method = "GET", url = "/" } = incoming;
  const address = new URL(url, base);

  return method === "GET" || method === "DELETE"
    ? new NextRequest(address, { method, headers })
    : new NextRequest(address, {
        method,
        headers,
        body: bodyOf(incoming),
        duplex: "half",
      });
}

export async function serveImports(
  page: Page,
  baseURL: string,
  firstPersona: Persona,
) {
  const bound = boundSources();

  const memory = cellWorld(
    TENANTS.demo,
    PROFILE,
    {
      assignmentId: ASSIGNMENT,
      userId: USER,
    },
    (): Date => staged.permissions.ports.now(),
  );

  const listed = listWorldOn(memory);
  const staged = stage(listed.world, [], bound, datasource());

  const matcher = createImportMatcher({
    owners: staged.owners,
    sources: bound.sources,
  });

  let { match } = staged;

  const s = {
    ...staged,
    planJob: createImportPlanJob({
      owners: staged.owners,
      match: async (question) => await match(question),
      access: staged.ports.access,
      registry: REGISTRY,
    }),
  };

  await turnOn(s.world);

  const terms = { tenantId: TENANTS.demo };

  const grantsOf = (
    persona: Persona,
    expiry?: { key: DataToolsKey; endsAt: Date },
  ) => {
    const personId = s.world.personOf(TENANTS.demo);
    const { level, permissions } = PERSONAS[persona];

    const keys = [
      ...permissions,
      ...(level && expiry ? keysOfLevel(level) : []),
    ];

    return {
      persona,
      role:
        level && !expiry
          ? s.permissions.grantLevel(personId, level, terms)
          : null,
      others: keys.map((key) =>
        s.permissions.grant(
          personId,
          key,
          expiry?.key === key ? { ...terms, endsAt: expiry.endsAt } : terms,
        ),
      ),
    };
  };

  let holder = grantsOf(firstPersona);
  let started: Scenario["startedImport"] = null;
  let signedIn = true;

  const showAs = async (changes: Partial<Scenario> = {}) => {
    await setScenario(page, baseURL, holder.persona, {
      startedImport: started,
      ...changes,
    });
  };

  const revoke = () => {
    holder.role?.revoke();

    for (const other of holder.others) {
      other.revoke();
    }
  };

  const limit: typeof s.limit = (key, endsAt) => {
    revoke();
    holder = grantsOf(holder.persona, { key, endsAt });
  };

  const box = s.planBox;
  const waiting: (() => Promise<boolean>)[] = [];
  const holding = { checks: false, files: false };
  const asked: Request[] = [];
  const lost: Request[] = [];
  const parts: SentPart[] = [];

  const delays = new Map<Request, PromiseWithResolvers<undefined>[]>();

  const job = createPeopleImportJob({
    owners: s.owners,
    sources: bound.sources,
    access: s.ports.access,
    registry: REGISTRY,
  });

  const review = createHeldReviewJob({
    owners: reviewOwner(s, {
      bindings: bound.owners,
      guard: (batch) => guardReview(s, batch),
      committed: memory.reviewCommitted,
    }).owners,
    sources: bound.sources,
    access: s.ports.access,
    registry: REGISTRY,
  });

  const ports = {
    ...s.ports,
    hidesValues: async (request: NextRequest) =>
      await Promise.resolve(request.cookies.has(HIDE_VALUES_COOKIE)),
    later: (task: () => Promise<boolean>) => {
      waiting.push(task);
    },
    dispatch: box.dispatcher,
  };

  let reversal: Partial<ImportHandlerPorts> = {};
  let isReversalConfirmed = () => false;

  const backend: World["backend"] = async (caller, name, args) => {
    const answer = await s.world.backend(caller, name, args);

    return name === "read_data_import" &&
      "data" in answer &&
      isReversalConfirmed()
      ? { data: { ...importRow.parse(answer.data), reversal_confirmed: true } }
      : answer;
  };

  const downloadAudits: unknown[] = [];

  const askRoute = async (route: Route, request: NextRequest) => {
    const run = () =>
      runWithImportPorts(
        { ...ports, ...reversal },
        async () => await route(request),
      );

    if (route !== downloadRows && route !== downloadResults) {
      return await run();
    }

    return await runWithOperationResources(
      {
        createAuditLogger: ({ userId }) => ({
          logExport: (action, resource, resourceId, facts) => {
            downloadAudits.push({
              userId,
              action,
              resource,
              resourceId,
              facts,
            });

            return Promise.resolve();
          },
        }),
        getAdminClient: () => {
          throw new Error("The file must use the request's access.");
        },
      },
      run,
    );
  };

  const seats = new Map<string, () => void>();
  const seatOf = new Map<Page, string>();
  let lastTurn: Promise<undefined> = Promise.resolve(undefined);

  const ask = async (route: Route, request: NextRequest, seat = "") => {
    const before = lastTurn;
    const turn = Promise.withResolvers<undefined>();
    lastTurn = turn.promise;
    await before;

    try {
      seats.get(seat)?.();

      return await askRoute(route, request);
    } finally {
      turn.resolve(undefined);
    }
  };

  const stopExcelReader = serveExcelReader();
  const usual = globalThis.fetch;
  globalThis.fetch = answerFrom({ ...s.world, backend });
  const usualOrigin = process.env.NEXT_PUBLIC_APP_URL;
  process.env.NEXT_PUBLIC_APP_URL = ORIGIN;

  const nameOf = async (request: NextRequest, id: string, seat: string) => {
    const response = await ask(
      readImport,
      new NextRequest(new URL(`${API}/imports/${id}`, request.url), {
        headers: { ...Object.fromEntries(request.headers), cookie: "" },
      }),
      seat,
    );

    return importAnswer.parse(await response.json()).name ?? "";
  };

  const finishOnly = async (own: typeof s.fileJob) => {
    await Promise.all(waiting.splice(0).map(async (task) => await task()));
    const sent = box.events.splice(0);

    const isOwn = ({ data }: (typeof sent)[number]) =>
      subjectOf.parse(data).subject.type === own.subjectType;

    box.events.push(...sent.filter((event) => isOwn(event)));
    await drain(s.world.work, own, box);
    box.events.push(...sent.filter((event) => !isOwn(event)));
  };

  const finishFiles = async () => {
    await finishOnly(s.fileJob);
  };

  const finishChecks = async () => {
    await finishOnly(s.planJob);
  };

  const arrives = async (name: Request) => {
    asked.push(name);
    const at = lost.indexOf(name);

    if (at !== -1) {
      lost.splice(at, 1);
    }

    await delays.get(name)?.shift()?.promise;

    return at !== -1;
  };

  const storePart = async (route: PlaywrightRoute) => {
    const request = route.request();
    const cors = { "access-control-allow-origin": new URL(baseURL).origin };

    if (request.method() === "OPTIONS") {
      await route.fulfill({
        status: 204,
        headers: {
          ...cors,
          "access-control-allow-methods": "PUT",
          "access-control-allow-headers": "content-type",
        },
      });

      return;
    }

    const isLost = await arrives("PUT part");
    const bytes = request.postDataBuffer() ?? Buffer.alloc(0);
    const status = await s.put(request.url(), bytes);

    parts.push({
      byteLength: bytes.length,
      status,
      headers: await request.allHeaders(),
    });

    await (isLost
      ? route.abort("connectionreset")
      : route.fulfill({ status, headers: cors, json: {} }));
  };

  const answer = async (incoming: IncomingMessage) => {
    const request = requestOf(incoming, baseURL, signedIn);
    const seat = z.string().default("").parse(incoming.headers[SEAT]);
    const { pathname } = request.nextUrl;
    const [, id, ...steps] = pathname.slice(API.length + 1).split("/");
    const [first = ""] = pathname.slice(API.length + 1).split("/");

    const name = routeName.parse(
      `${request.method} ${steps.join("/") || (id === undefined ? first : "import")}`,
    );

    const isLost = await arrives(name);
    const response = await ask(ROUTES[name], request, seat);

    if ((name === "PUT file" || name === "POST file/read") && !holding.files) {
      await finishFiles();
    }

    if (name === "POST plan" && !holding.checks) {
      await finishChecks();
    }

    if (name === "POST imports" && response.ok) {
      const saved = savedAnswer.parse(await response.clone().json());

      started = {
        id: saved.importId,
        name: await nameOf(request, saved.importId, seat),
      };
      await showAs();
    }

    if (isLost) {
      incoming.socket.destroy();
    }

    return response;
  };

  const failures: string[] = [];

  const reply = async (incoming: IncomingMessage, outgoing: ServerResponse) => {
    try {
      const response = await answer(incoming);
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch (error) {
      failures.push(String(error));
      outgoing.destroy();
    }
  };

  const server = createServer((incoming, outgoing) => {
    runDetached(reply(incoming, outgoing));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "localhost", resolve);
  });

  const { port } = boundAddress.parse(server.address());

  const visitors: Page[] = [];

  const receive = async (visitor: Page) => {
    visitors.push(visitor);

    await visitor.route("**/api/auth/session*", async (route) => {
      if (!signedIn) {
        await route.continue();

        return;
      }

      await route.fulfill({
        json: { user: { id: signedInPerson, email: "manage@example.test" } },
        headers: { "cache-control": "private, no-store" },
      });
    });

    await visitor.route(
      `${datasource()}/storage/v1/object/upload/sign/**`,
      storePart,
    );

    await visitor.route(`**${API}/**`, async (route) => {
      const request = route.request();
      const seat = seatOf.get(visitor);
      const address = new URL(request.url());
      address.port = `${port}`;

      await route.continue({
        url: address.href,
        ...(seat !== undefined && {
          headers: { ...request.headers(), [SEAT]: seat },
        }),
      });
    });
  };

  await receive(page);

  return {
    ...s,
    downloadAudits,
    limit,
    mayExport: () => {
      s.permissions.grant(
        s.world.personOf(TENANTS.demo),
        "export_records",
        terms,
      );
    },
    asColleague: async () => {
      revoke();
      await s.handToColleague();
      holder = grantsOf(holder.persona);
    },
    seedMapping: async () => {
      const draft = await toColumns(s);

      savedRecord(
        await s.commands.confirmColumns(s.caller(), {
          ...target(draft),
          columns: MATCHES,
          rememberSource: true,
          source: { name: "Spring file" },
        }),
      );
    },
    seedList: listed.seed,
    matchBySourceId: () => {
      findKnownPeople(s, knownPeople(s));
      match = matcher;
    },
    connectReversal: ({
      ports: { people, openReversal, routes },
      state,
    }: Pick<ProjectionWorld, "ports" | "state">) => {
      reversal = { ...(people && { people }), openReversal, routes };
      isReversalConfirmed = () =>
        (state.attempt?.confirmed_at ?? null) !== null;
    },
    rightsUnavailable: async () => {
      await showAs({ module: "unavailable" });
    },
    startedImport: () => {
      if (started === null) {
        throw new Error("No import was started.");
      }

      return started;
    },
    seatAt: async (visitor: Page, name: string) => {
      const sitDown = await s.world.addStaff(TENANTS.demo, name);
      sitDown();
      s.permissions.grantLevel(s.world.personOf(TENANTS.demo), "manage", terms);
      seats.set(name, sitDown);
      seatOf.set(visitor, name);

      if (!visitors.includes(visitor)) {
        await receive(visitor);
      }
    },
    become: async (persona: Persona) => {
      revoke();
      holder = grantsOf(persona);
      await showAs();
    },
    endSession: async () => {
      signedIn = false;
      await page.context().clearCookies();
    },
    signInAgain: async () => {
      await signInAs(page, "admin", "demoAdmin", baseURL);
      signedIn = true;
      await showAs();
    },
    failImportPage: async (fails: boolean) => {
      await showAs({ failImportRead: fails });
    },
    streamStatus: async (streamedStatus: Scenario["streamedStatus"]) => {
      await showAs({ streamedStatus });
    },
    asked,
    parts,
    failures,
    holdChecks: () => {
      holding.checks = true;
    },
    finishChecks,
    finishReview: () => finishOnly(review),
    holdFiles: () => {
      holding.files = true;
    },
    finishFiles,
    holdNext: (name: Request, later = 0) => {
      const held = Promise.withResolvers<undefined>();

      const before = Array.from({ length: later }, () => {
        const passed = Promise.withResolvers<undefined>();
        passed.resolve(undefined);

        return passed;
      });

      delays.set(name, [...before, held]);

      return () => {
        held.resolve(undefined);
      };
    },
    checkAgain: async (importId: string) => {
      await checkAgain(s, target(await stored(s, importId)));
    },
    askedWithin: async (milliseconds: number) => {
      const before = asked.length;

      await new Promise((resolve) => {
        setTimeout(resolve, milliseconds);
      });

      return asked.slice(before);
    },
    refuseNext: (code: PersonRefusal) => {
      s.answers.next = () => {
        s.answers.next = undefined;

        return { outcome: "refused", code };
      };
    },
    loseAnswerTo: (name: Request) => {
      lost.push(name);
    },
    finishPart: async () => {
      await Promise.all(waiting.splice(0).map(async (task) => await task()));
      const event = box.events.shift();

      if (event === undefined) {
        throw new Error("No part of the import is waiting.");
      }

      await deliver(s.world.work, job, box, event);
    },
    finish: async () => {
      await Promise.all(waiting.splice(0).map(async (task) => await task()));
      await drain(s.world.work, job, box);
    },
    close: async () => {
      await Promise.all(
        visitors.map(async (visitor) => {
          if (!visitor.isClosed()) {
            await visitor.unrouteAll({ behavior: "ignoreErrors" });
          }
        }),
      );
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
      globalThis.fetch = usual;

      if (usualOrigin === undefined) {
        delete process.env.NEXT_PUBLIC_APP_URL;
      } else {
        process.env.NEXT_PUBLIC_APP_URL = usualOrigin;
      }

      stopExcelReader();
    },
  };
}

export type ServedImports = Awaited<ReturnType<typeof serveImports>>;

export const csv = (name: string, content: string | Uint8Array) => ({
  name,
  mimeType: "text/csv",
  buffer: Buffer.from(content),
});

export const manyPeople = (count: number) =>
  [
    "First name,Last Name,Email",
    ...Array.from(
      { length: count },
      (_value, index) => `Ana${index + 1},Reyes,ana${index + 1}@example.org`,
    ),
  ].join("\n");
