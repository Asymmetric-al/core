import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import type { Page } from "@playwright/test";
import { NextRequest } from "next/server";
import { z } from "zod";

import { POST as sendColumns } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/columns/route";
import { POST as confirmImport } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/confirm/route";
import { POST as endImport } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/end/route";
import { POST as confirmLetters } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/letters/route";
import { POST as readFileAgain } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/read/route";
import {
  DELETE as cancelUpload,
  GET as readFileStart,
  POST as startUpload,
  PUT as sendPart,
} from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/route";
import { POST as sendHeaderRow } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/header-row/route";
import { GET as readOutcomes } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/outcomes/route";
import { GET as readRows } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/rows/route";
import { POST as decideRows } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/decisions/route";
import { POST as checkRows } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/plan/route";
import { GET as readProblems } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/problems/route";
import { GET as readImport } from "../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import { POST as startImport } from "../../../apps/admin/app/api/admin/data-tools/imports/route";
import { GET as readKinds } from "../../../apps/admin/app/api/admin/data-tools/import-kinds/route";
import { runDetached } from "../../../apps/admin/lib/detached";
import { HIDE_VALUES_COOKIE } from "../../../packages/api/src/admin/imports-migration/hide-values";
import {
  importAnswer,
  savedAnswer,
} from "../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../packages/api/src/admin/imports-migration/import-bindings";
import { createImportPlanJob } from "../../../packages/api/src/admin/imports-migration/import-plan-job";
import type { PersonRefusal } from "../../../packages/api/src/admin/imports-migration/import-owners";
import { createPeopleImportJob } from "../../../packages/api/src/admin/imports-migration/people-import-job";
import { deliver, drain } from "../../unit/acceptance/issue-2547/harness";
import { answerRpc, REGISTRY } from "../../unit/acceptance/issue-2552/harness";
import {
  checkRows as checkAgain,
  readImport as stored,
  stage,
  target,
  turnOn,
} from "../../unit/acceptance/issue-2557/harness";
import { cellWorld } from "../../unit/acceptance/issue-2559/harness";
import { boundSources } from "../../unit/acceptance/issue-2569/people";
import { setScenario, signedInPerson } from "./data-tools";
import type { Persona } from "./data-tools";
import { TENANTS } from "./tenant-address";

const PROFILE = "00000000-0000-4000-8000-000000000011";
const USER = "11111111-1111-1111-1111-111111111111";
const ASSIGNMENT = "00000000-0000-4000-8000-000000000152";
const API = "/api/admin/data-tools";

type Route = (request: NextRequest) => Promise<Response>;

const ROUTES = {
  "GET import-kinds": readKinds,
  "POST imports": startImport,
  "GET import": readImport,
  "GET file": readFileStart,
  "POST file": startUpload,
  "PUT file": sendPart,
  "DELETE file": cancelUpload,
  "POST file/read": readFileAgain,
  "POST file/letters": confirmLetters,
  "POST header-row": sendHeaderRow,
  "POST columns": sendColumns,
  "POST plan": checkRows,
  "GET rows": readRows,
  "POST decisions": decideRows,
  "GET problems": readProblems,
  "POST confirm": confirmImport,
  "POST end": endImport,
  "GET outcomes": readOutcomes,
} satisfies Readonly<Record<string, Route>>;

type RouteName = keyof typeof ROUTES;

const routeName = z.enum([
  "GET import-kinds",
  "POST imports",
  "GET import",
  "GET file",
  "POST file",
  "PUT file",
  "DELETE file",
  "POST file/read",
  "POST file/letters",
  "POST header-row",
  "POST columns",
  "POST plan",
  "GET rows",
  "POST decisions",
  "GET problems",
  "POST confirm",
  "POST end",
  "GET outcomes",
]);

const subjectOf = z.object({ subject: z.object({ type: z.string() }) });

const boundAddress = z.object({ port: z.number() });

const SENT_HEADERS = /^(?:accept|content-type|cookie|origin|x-import-.*)$/;

const datasource = () =>
  new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://example.supabase.co")
    .origin;

type Backend = Parameters<typeof answerRpc>[0];

function answerFrom(backend: Backend): typeof fetch {
  const outside = globalThis.fetch;

  return async (input, init) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);

    if (origin !== datasource()) {
      return await outside(input, init);
    }

    switch (pathname) {
      case "/auth/v1/user": {
        return Response.json({ id: USER });
      }

      case "/rest/v1/profiles": {
        return Response.json({ id: PROFILE });
      }

      case "/rest/v1/rpc/current_user_assignments": {
        return Response.json([
          {
            id: ASSIGNMENT,
            user_id: USER,
            tenant_id: TENANTS.demo,
            role: "staff",
            staff_role: "finance",
            is_tenant_admin: false,
            updated_at: "2026-11-01T00:00:00Z",
          },
        ]);
      }

      default: {
        return await answerRpc(backend, { staffOf: TENANTS.demo }, request);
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

function requestOf(incoming: IncomingMessage, base: string): NextRequest {
  const headers = new Headers({
    authorization: "Bearer offline-user",
    "sec-fetch-site": "same-origin",
    "x-asym-role-class": "staff",
    "x-asym-tenant": TENANTS.demo,
  });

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
  persona: Persona,
) {
  const bound = boundSources();

  const staged = stage(
    cellWorld(TENANTS.demo, PROFILE, {
      assignmentId: ASSIGNMENT,
      userId: USER,
    }),
    undefined,
    bound,
  );

  const s = {
    ...staged,
    planJob: createImportPlanJob({
      owners: staged.owners,
      match: staged.match,
      access: staged.ports.access,
      registry: REGISTRY,
    }),
  };

  await turnOn(s.world);

  const box = s.planBox;
  const waiting: (() => Promise<boolean>)[] = [];
  const holding = { checks: false, files: false };
  const asked: RouteName[] = [];
  const lost: RouteName[] = [];

  const delays = new Map<RouteName, PromiseWithResolvers<undefined>[]>();

  const job = createPeopleImportJob({
    owners: s.owners,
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

  const ask = async (route: Route, request: NextRequest) =>
    await runWithImportPorts(ports, async () => await route(request));

  const usual = globalThis.fetch;
  globalThis.fetch = answerFrom(s.world.backend);

  const nameOf = async (request: NextRequest, id: string) => {
    const response = await ask(
      readImport,
      new NextRequest(new URL(`${API}/imports/${id}`, request.url), {
        headers: { ...Object.fromEntries(request.headers), cookie: "" },
      }),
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

  const answer = async (incoming: IncomingMessage) => {
    const request = requestOf(incoming, baseURL);
    const { pathname } = request.nextUrl;
    const [, id, ...steps] = pathname.slice(API.length + 1).split("/");
    const [first = ""] = pathname.slice(API.length + 1).split("/");

    const name = routeName.parse(
      `${request.method} ${steps.join("/") || (id === undefined ? first : "import")}`,
    );

    asked.push(name);
    const at = lost.indexOf(name);

    if (at !== -1) {
      lost.splice(at, 1);
    }

    await delays.get(name)?.shift()?.promise;
    const response = await ask(ROUTES[name], request);

    if ((name === "PUT file" || name === "POST file/read") && !holding.files) {
      await finishFiles();
    }

    if (name === "POST plan" && !holding.checks) {
      await finishChecks();
    }

    if (name === "POST imports" && response.ok) {
      const saved = savedAnswer.parse(await response.clone().json());

      await setScenario(page, baseURL, persona, {
        startedImport: {
          id: saved.importId,
          name: await nameOf(request, saved.importId),
        },
      });
    }

    if (at !== -1) {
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

  await page.route("**/api/auth/session*", async (route) => {
    await route.fulfill({
      json: { user: { id: signedInPerson, email: "manage@example.test" } },
      headers: { "cache-control": "private, no-store" },
    });
  });

  await page.route(`**${API}/**`, async (route) => {
    const address = new URL(route.request().url());
    address.port = `${port}`;
    await route.continue({ url: address.href });
  });

  return {
    ...s,
    asked,
    failures,
    holdChecks: () => {
      holding.checks = true;
    },
    finishChecks,
    holdFiles: () => {
      holding.files = true;
    },
    finishFiles,
    holdNext: (name: RouteName, later = 0) => {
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
    loseAnswerTo: (name: RouteName) => {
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
      await page.unrouteAll({ behavior: "ignoreErrors" });
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
      globalThis.fetch = usual;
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
