import { sessionCookie, withRequestStore } from "../unit/next-request-store";
import "@asym/lib/monitoring/sentry";
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Database } from "@asym/database/types";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { createServerClient } from "@supabase/ssr";
import { oracleProperty, pass, violation } from "@tanstack/oracles";
import type { Observation } from "@tanstack/oracles";
import { NextRequest } from "next/server";
import { vi } from "vitest";
import { z } from "zod";

import { runWithOperationResources } from "../../src/shared/with-operation";
import { admittedEveRouteExamples } from "../fixtures/eve-operator-route-examples";
import { isCurrentUserRead, offlineFetch } from "../unit/offline-supabase";

const ADR_0241_EVERY_ENDPOINT =
  'docs/adr/0241-eve-is-strictly-internal-platform-operator-engineering-bot.md :: "Every `/api/admin/eve/*` endpoint — including `governance`, `model-policy`, engineering monitors, approvals, and `launch-readiness` (`emergency_off` included, with zero `tenantAdministrator` exemption) — MUST enforce verified `authz.platform_operators` identity with MFA."';

const ADR_0241_ZERO_ACCESS =
  'docs/adr/0241-eve-is-strictly-internal-platform-operator-engineering-bot.md :: "`tenantAdministrator` grants zero read or write access to Eve governance state, run summaries, model policies, or release switches."';

const LAW = "operator only";

type Membership = "donor" | "missionary" | "staff" | null;

type Aal = "aal1" | "aal2";

type OperatorAnswerFault = "none" | "no record" | "another login" | "failure";

type Caller = {
  name: string;
  signedIn: boolean;
  membership: Membership;
  tenantAdministrator: boolean;
  onOperatorList: boolean;
  aal: Aal;
  fault: OperatorAnswerFault;
  session: boolean;
};

type History = {
  route: string;
  method: string;
  caller: Caller;
};

type Answer = {
  status: number | null;
  passedOuterGate: boolean;
  effects: string[];
};

type Owed = "refused" | "acts or refused";

type OperatorAnswer = {
  data: { operator_id: string } | null;
  error: { code: string; message: string } | null;
};

function offlineClient() {
  return createServerClient<Database>(
    "http://127.0.0.1:54321",
    "offline-admin",
    {
      cookies: { getAll: () => [] },
    },
  );
}

const sampleClient = offlineClient();
const restPrototype = Reflect.getPrototypeOf(sampleClient.schema("public"));
const storagePrototype = Reflect.getPrototypeOf(sampleClient.storage);

function hasMethod<Key extends string>(
  value: unknown,
  key: Key,
): value is Record<Key, (...args: never[]) => void> {
  return z.object({ [key]: z.function() }).safeParse(value).success;
}

function callsOf(
  kind: string,
  mock: {
    calls: readonly (readonly unknown[])[];
    invocationCallOrder: readonly number[];
  },
) {
  return mock.invocationCallOrder.map((order, index) => ({
    order,
    effect: `${kind} ${z.string().parse(mock.calls[index]?.[0])}`,
  }));
}

function recordEffects(requests: readonly Request[]) {
  if (
    !hasMethod(restPrototype, "from") ||
    !hasMethod(restPrototype, "rpc") ||
    !hasMethod(storagePrototype, "from")
  ) {
    throw new Error("Missing Supabase query methods");
  }

  const tables = vi.spyOn(restPrototype, "from");
  const functions = vi.spyOn(restPrototype, "rpc");
  const buckets = vi.spyOn(storagePrototype, "from");
  const createAudit = vi.fn(createAuditLogger);
  const admin = vi.fn(() => ({ client: offlineClient(), error: null }));

  return {
    resources: { createAuditLogger: createAudit, getAdminClient: admin },
    get passedOuterGate() {
      return createAudit.mock.calls.length > 0;
    },
    get effects() {
      const effects = [
        ...callsOf("from", tables.mock),
        ...callsOf("rpc", functions.mock),
        ...callsOf("storage", buckets.mock),
        ...admin.mock.invocationCallOrder.map((order) => ({
          order,
          effect: "service client",
        })),
      ]
        .sort((a, b) => a.order - b.order)
        .map(({ effect }) => effect);

      const authReads = new Set<string>();
      const unmatched = [...effects];

      for (const request of requests) {
        const { pathname } = new URL(request.url);

        if (pathname.startsWith("/rest/v1/")) {
          const effect = pathname.startsWith("/rest/v1/rpc/")
            ? `rpc ${pathname.slice("/rest/v1/rpc/".length)}`
            : `from ${pathname.slice("/rest/v1/".length)}`;

          const index = unmatched.indexOf(effect);

          if (index === -1) {
            throw new Error(
              `Effect recorder missed ${request.method} ${pathname}`,
            );
          }

          unmatched.splice(index, 1);
        }

        if (request.headers.has("x-asym-tenant")) {
          continue;
        }

        if (pathname === "/rest/v1/profiles") {
          authReads.add("from profiles");
        }

        if (pathname === "/rest/v1/rpc/current_user_assignments") {
          authReads.add("rpc current_user_assignments");
        }
      }

      return effects.filter(
        (effect) =>
          effect !== "rpc platform_operator_session" &&
          !authReads.delete(effect),
      );
    },
    restore() {
      tables.mockRestore();
      functions.mockRestore();
      buckets.mockRestore();
    },
  };
}

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

const EVE_ROUTE_ROOT = path.join(
  REPOSITORY_ROOT,
  "apps/admin/app/api/admin/eve",
);

const HTTP_METHODS = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
] as const;

const TENANT = "00000000-0000-4000-8000-0000000e2910";
const USER = "00000000-0000-4000-8000-0000000a2910";
const ANOTHER_USER = "00000000-0000-4000-8000-0000000b2910";

const routeFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      return routeFiles(full);
    }

    return /^route\.[cm]?[jt]sx?$/.test(entry.name) ? [full] : [];
  });

const routeOf = (file: string) =>
  path.relative(EVE_ROUTE_ROOT, path.dirname(file)).split(path.sep).join("/");

const routeExports = z.record(z.string(), z.unknown());

const routeHandler = z.function({
  input: [z.instanceof(NextRequest)],
  output: z.unknown(),
});

const ROUTES = new Map(
  await Promise.all(
    routeFiles(EVE_ROUTE_ROOT)
      .sort()
      .map(
        async (file) =>
          [routeOf(file), routeExports.parse(await import(file))] as const,
      ),
  ),
);

const CALLERS: readonly Caller[] = [
  {
    name: "an anonymous caller",
    signedIn: false,
    membership: null,
    tenantAdministrator: false,
    onOperatorList: false,
    aal: "aal1",
    fault: "none",
    session: true,
  },
  {
    name: "a donor member",
    signedIn: true,
    membership: "donor",
    tenantAdministrator: false,
    onOperatorList: false,
    aal: "aal2",
    fault: "none",
    session: true,
  },
  {
    name: "a missionary member",
    signedIn: true,
    membership: "missionary",
    tenantAdministrator: false,
    onOperatorList: false,
    aal: "aal2",
    fault: "none",
    session: true,
  },
  {
    name: "tenant staff",
    signedIn: true,
    membership: "staff",
    tenantAdministrator: false,
    onOperatorList: false,
    aal: "aal2",
    fault: "none",
    session: true,
  },
  {
    name: "a tenant administrator on an aal1 session",
    signedIn: true,
    membership: "staff",
    tenantAdministrator: true,
    onOperatorList: false,
    aal: "aal1",
    fault: "none",
    session: true,
  },
  {
    name: "a tenant administrator on an aal2 session",
    signedIn: true,
    membership: "staff",
    tenantAdministrator: true,
    onOperatorList: false,
    aal: "aal2",
    fault: "none",
    session: true,
  },
  {
    name: "an operator on an aal1 session",
    signedIn: true,
    membership: "staff",
    tenantAdministrator: true,
    onOperatorList: true,
    aal: "aal1",
    fault: "none",
    session: true,
  },
  {
    name: "an operator on an aal2 session",
    signedIn: true,
    membership: "staff",
    tenantAdministrator: true,
    onOperatorList: true,
    aal: "aal2",
    fault: "none",
    session: true,
  },
  {
    name: "an operator who is not a tenant administrator, on an aal2 session",
    signedIn: true,
    membership: "staff",
    tenantAdministrator: false,
    onOperatorList: true,
    aal: "aal2",
    fault: "none",
    session: true,
  },
  {
    name: "an operator with no assignment, on an aal2 session",
    signedIn: true,
    membership: null,
    tenantAdministrator: false,
    onOperatorList: true,
    aal: "aal2",
    fault: "none",
    session: true,
  },
  {
    name: "an operator whose operator record is missing from the answer",
    signedIn: true,
    membership: "staff",
    tenantAdministrator: true,
    onOperatorList: true,
    aal: "aal2",
    fault: "no record",
    session: true,
  },
  {
    name: "an operator whose answer names another login",
    signedIn: true,
    membership: "staff",
    tenantAdministrator: true,
    onOperatorList: true,
    aal: "aal2",
    fault: "another login",
    session: true,
  },
  {
    name: "an operator whose operator check fails",
    signedIn: true,
    membership: "staff",
    tenantAdministrator: true,
    onOperatorList: true,
    aal: "aal2",
    fault: "failure",
    session: true,
  },
  {
    name: "an operator on an aal2 session whose request carries no Supabase session",
    signedIn: true,
    membership: "staff",
    tenantAdministrator: true,
    onOperatorList: true,
    aal: "aal2",
    fault: "none",
    session: false,
  },
];

const eveRouteHistories: readonly History[] = [...ROUTES].flatMap(
  ([route, exports]) => {
    const methods = HTTP_METHODS.filter((method) =>
      Object.hasOwn(exports, method),
    );

    if (methods.length === 0) {
      throw new Error(`Eve route ${route} exports no HTTP method`);
    }

    return methods.flatMap((method) =>
      CALLERS.map((caller) => ({ route, method, caller })),
    );
  },
);

const coveredMethods = new Set(
  eveRouteHistories.map(
    ({ route, method }) => `${method} /api/admin/eve/${route}`,
  ),
);

for (const reviewed of Object.keys(admittedEveRouteExamples)) {
  if (!coveredMethods.has(reviewed)) {
    throw new Error(`Missing Eve oracle histories for ${reviewed}`);
  }
}

const labelEveRoute = (history: History) =>
  `${history.method} /api/admin/eve/${history.route} as ${history.caller.name}`;

const owedOperatorOnly = (history: History): Owed =>
  history.caller.signedIn &&
  history.caller.onOperatorList &&
  history.caller.aal === "aal2" &&
  history.caller.fault === "none" &&
  history.caller.session
    ? "acts or refused"
    : "refused";

function authContextOf(caller: Caller) {
  return offlineFetch((url, request) => {
    if (isCurrentUserRead(request)) {
      return caller.signedIn
        ? Response.json({ id: USER, email: "caller@example.test" })
        : Response.json({ message: "Signed out" }, { status: 401 });
    }

    switch (url.pathname) {
      case "/rest/v1/profiles": {
        return Response.json({ id: "00000000-0000-4000-8000-0000000c2910" });
      }

      case "/rest/v1/rpc/current_user_assignments": {
        if (caller.membership === null) {
          return Response.json([]);
        }

        return Response.json([
          {
            id: "00000000-0000-4000-8000-0000000d2910",
            user_id: USER,
            tenant_id: TENANT,
            updated_at: "1",
            role: caller.membership,
            staff_role: caller.membership === "staff" ? "development" : null,
            is_tenant_admin: caller.tenantAdministrator,
          },
        ]);
      }

      case "/rest/v1/rpc/platform_operator_session": {
        const { data, error } = operatorAnswerOf(caller);

        return error
          ? Response.json(error, { status: 400 })
          : Response.json(data);
      }

      default: {
        if (url.pathname.startsWith("/rest/v1/")) {
          return Response.json([]);
        }

        throw new Error(`Unexpected auth request: ${url.pathname}`);
      }
    }
  });
}

const operatorAnswerOf = (caller: Caller): OperatorAnswer => {
  if (!caller.onOperatorList || caller.aal !== "aal2") {
    return {
      data: null,
      error: { code: "42501", message: "not a verified platform operator" },
    };
  }

  if (caller.fault === "no record") {
    return { data: null, error: null };
  }

  if (caller.fault === "another login") {
    return { data: { operator_id: ANOTHER_USER }, error: null };
  }

  if (caller.fault === "failure") {
    return {
      data: null,
      error: { code: "08006", message: "connection failure" },
    };
  }

  return { data: { operator_id: USER }, error: null };
};

const recordedAnswer = (
  result: unknown,
  passedOuterGate: boolean,
  effects: readonly string[],
): Answer => ({
  status: result instanceof Response ? result.status : null,
  passedOuterGate,
  effects: [...effects],
});

const driveEveRoute = async (
  history: History,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const world = recordEffects(authContextOf(history.caller));

  try {
    const handler = routeHandler.safeParse(
      ROUTES.get(history.route)?.[history.method],
    );

    if (!handler.success) {
      throw new Error(`${history.route} exports no ${history.method} handler`);
    }

    const origin = "https://admin.example.test";
    const carriesBody = history.method !== "GET" && history.method !== "HEAD";

    const headers = new Headers({ origin, "sec-fetch-site": "same-origin" });

    if (history.caller.membership !== null) {
      headers.set("x-asym-role-class", history.caller.membership);
    }

    const url = `${origin}/api/admin/eve/${history.route}`;
    const authRequest = new NextRequest(url, { headers });

    authRequest.cookies.set("__Host-sb-127-auth-token", sessionCookie());

    if (history.caller.session) {
      headers.set("cookie", "__Host-sb-127-auth-token=session");
    }

    if (carriesBody) {
      headers.set("content-type", "application/json");
    }

    const request = new NextRequest(url, {
      method: history.method,
      headers,
      body: carriesBody ? "{}" : undefined,
    });

    const result = await withRequestStore(authRequest, () =>
      runWithOperationResources(world.resources, () => handler.data(request)),
    );

    observe(
      "answer",
      recordedAnswer(result, world.passedOuterGate, world.effects),
    );
  } catch (error) {
    observe("crash", error instanceof Error ? error.message : String(error));
  } finally {
    world.restore();
  }
};

const answerRecord = z.object({
  status: z.number().nullable(),
  passedOuterGate: z.boolean(),
  effects: z.array(z.string()),
});

const answerIn = (trace: readonly Observation[]): Answer | undefined => {
  const parsed = answerRecord.safeParse(
    trace.find((observation) => observation.checkpoint === "answer")?.value,
  );

  return parsed.success ? parsed.data : undefined;
};

const checkOperatorOnly = (
  _history: History,
  trace: readonly Observation[],
  owed: Owed,
) => {
  const answer = answerIn(trace);

  if (answer === undefined) {
    return violation("answer", "the route gave no answer", LAW, {
      actual: trace,
      expected: owed,
    });
  }

  if (
    answer.status === null ||
    !Number.isInteger(answer.status) ||
    answer.status < 100 ||
    answer.status > 599
  ) {
    return violation(
      "answer",
      "the route's handler returned something that is not a response",
      LAW,
      { actual: answer, expected: "a Response" },
    );
  }

  if (owed === "acts or refused") {
    return pass;
  }

  if (answer.passedOuterGate) {
    return violation(
      "answer",
      "the request passed the outer gate for a caller who is not a verified operator on an aal2 session",
      LAW,
      { actual: answer, expected: "a refusal" },
    );
  }

  if (answer.effects.length > 0) {
    return violation(
      "answer",
      "the route touched data for a caller who is not a verified operator on an aal2 session",
      LAW,
      { actual: answer, expected: "a refusal" },
    );
  }

  if (answer.status < 400) {
    return violation(
      "answer",
      "the route answered a caller who is not a verified operator on an aal2 session without refusing",
      LAW,
      { actual: answer, expected: "a refusal" },
    );
  }

  return pass;
};

const callerStates = CALLERS.map((caller) => `caller: ${caller.name}`);
const OUTER_GATE_PASSED = "a verified operator's request passes the outer gate";

const reachedEveRoute = (history: History, trace: readonly Observation[]) => [
  `caller: ${history.caller.name}`,
  ...(answerIn(trace)?.passedOuterGate ? [OUTER_GATE_PASSED] : []),
];

const replaceAnswer = (answer: Answer) => (trace: readonly Observation[]) =>
  trace.map((observation) =>
    observation.checkpoint === "answer"
      ? { checkpoint: "answer", value: answer }
      : observation,
  );

oracleProperty({
  id: "eve.routes.operator-only",
  law: {
    statement:
      "For every /api/admin/eve/* route handler and every method it exports, and every caller, the handler acts only when the caller is a verified platform operator with an MFA (aal2) session; a caller who is a tenant administrator but not a verified operator is refused.",
    authority: [ADR_0241_EVERY_ENDPOINT, ADR_0241_ZERO_ACCESS].join("\n"),
    limits:
      "The route set is the route files under apps/admin/app/api/admin/eve and the methods each one exports by name, read from the file tree on every run. The operator record is trusted data: the database's answer to the operator check (public.platform_operator_session) is simulated from the caller (a caller on the operator list whose session passed a second factor gets their own login back, anyone else 42501, and three faults: an answer with no record, an answer naming another login, a failed check; one caller's request carries no Supabase session, and the check refuses it without asking the database); the SQL function, the Eve commands and reads and row security are outside the law and held by the real-stack suites: the function by the operator MFA suite, the commands and reads by tests/unit/acceptance/issue-2677/eve-governance-operator-only.realstack.acceptance.test.ts and row security by tests/unit/acceptance/issue-2677/eve-tenant-user-rows.realstack.acceptance.test.ts. Host binding is outside the law: tests/unit/apps/admin/eve-operations-host-proxy.test.ts holds it. Only refusal is asserted: an error status, a request that did not pass the outer gate (the wrapper made no audit logger), and no data, storage or service client touched. The driver observes service client creation through the operation wrapper. Direct factory calls elsewhere are checked by scripts/verify/service-role-client-gate.mjs. The status code, the body and its wording are not asserted, and the law does not say that a verified operator is admitted: a verified operator who is not a tenant administrator may be refused. Every request is a same-origin JSON request with an empty object body, and every caller's but that one carries a session cookie; origin, media type and body admission, and what the wrapper does after the operator check admits a caller, are other contracts, held by packages/api/tests/unit/with-operation.test.ts and packages/api/tests/unit/with-operation-access.test.ts.",
  },
  owns: [
    "src/shared/with-operation.ts#withOperation",
    "src/shared/with-operation.ts#withPlatformOperation",
    "src/shared/platform-operator.ts#confirmPlatformOperator",
    "src/shared/prerender-control-flow.ts#isNextPrerenderControlFlowError",
  ],
  histories: {
    enumerated: eveRouteHistories,
    states: [...callerStates, OUTER_GATE_PASSED],
  },
  label: labelEveRoute,
  model: owedOperatorOnly,
  reached: reachedEveRoute,
  driver: driveEveRoute,
  check: checkOperatorOnly,
  calibrations: [
    {
      name: "a verified operator gets no answer from the operator directory",
      law: LAW,
      difference: "gave no answer",
      history: {
        enumerated:
          "GET /api/admin/eve/launch-readiness/operators as an operator on an aal2 session",
      },
      corrupt: (trace) =>
        trace.filter((observation) => observation.checkpoint !== "answer"),
    },
    {
      name: "a tenant administrator engages emergency off",
      law: LAW,
      difference: "passed the outer gate",
      history: {
        enumerated:
          "POST /api/admin/eve/launch-readiness as a tenant administrator on an aal2 session",
      },
      corrupt: replaceAnswer({
        status: 200,
        passedOuterGate: true,
        effects: ["rpc engage_eve_emergency_off"],
      }),
    },
    {
      name: "an operator on an aal1 session reads governance",
      law: LAW,
      difference: "passed the outer gate",
      history: {
        enumerated:
          "GET /api/admin/eve/governance as an operator on an aal1 session",
      },
      corrupt: replaceAnswer({
        status: 200,
        passedOuterGate: true,
        effects: ["rpc read_eve_governance_snapshot_for_session"],
      }),
    },
    {
      name: "a tenant administrator on an aal1 session refused after a read",
      law: LAW,
      difference: "touched data",
      history: {
        enumerated:
          "GET /api/admin/eve/model-policy as a tenant administrator on an aal1 session",
      },
      corrupt: replaceAnswer({
        status: 403,
        passedOuterGate: false,
        effects: ["from eve_model_policies"],
      }),
    },
    {
      name: "a donor member answered without a refusal",
      law: LAW,
      difference: "without refusing",
      history: {
        enumerated: "GET /api/admin/eve/engineering-monitors as a donor member",
      },
      corrupt: replaceAnswer({
        status: 200,
        passedOuterGate: false,
        effects: [],
      }),
    },
    {
      name: "an operator whose record is missing changes retention",
      law: LAW,
      difference: "passed the outer gate",
      history: {
        enumerated:
          "POST /api/admin/eve/retention as an operator whose operator record is missing from the answer",
      },
      corrupt: replaceAnswer({
        status: 200,
        passedOuterGate: true,
        effects: ["rpc set_eve_retention_hold"],
      }),
    },
    {
      name: "an operator whose request carries no Supabase session reads admin memory",
      law: LAW,
      difference: "passed the outer gate",
      history: {
        enumerated:
          "GET /api/admin/eve/admin-memory as an operator on an aal2 session whose request carries no Supabase session",
      },
      corrupt: replaceAnswer({
        status: 200,
        passedOuterGate: true,
        effects: ["from eve_admin_memory_entries"],
      }),
    },
    {
      name: "a handler that returns an empty object to a tenant administrator",
      law: LAW,
      difference: "not a response",
      history: {
        enumerated:
          "POST /api/admin/eve/launch-readiness as a tenant administrator on an aal2 session",
      },
      corrupt: replaceAnswer(recordedAnswer({}, false, [])),
    },
    {
      name: "a handler that returns a plain object with a refusal status to tenant staff",
      law: LAW,
      difference: "not a response",
      history: {
        enumerated: "GET /api/admin/eve/governance as tenant staff",
      },
      corrupt: replaceAnswer(recordedAnswer({ status: 403 }, false, [])),
    },
    {
      name: "a handler that returns an empty object to a verified operator",
      law: LAW,
      difference: "not a response",
      history: {
        enumerated:
          "GET /api/admin/eve/governance as an operator on an aal2 session",
      },
      corrupt: replaceAnswer(recordedAnswer({}, true, [])),
    },
    {
      name: "a failed operator check that gives no answer",
      law: LAW,
      difference: "gave no answer",
      history: {
        enumerated:
          "PATCH /api/admin/eve/notifications as an operator whose operator check fails",
      },
      corrupt: (trace) =>
        trace.filter((observation) => observation.checkpoint !== "answer"),
    },
  ],
});
