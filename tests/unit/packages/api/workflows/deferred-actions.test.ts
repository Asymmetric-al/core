import { globSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { CHUNK_JOBS } from "../../../../../packages/api/src/workflows/chunk-jobs";
import { DEFERRED_ACTIONS } from "../../../../../packages/api/src/workflows/deferred-actions";
import type { DeferredAction } from "../../../../../packages/api/src/workflows/deferred-actions";
import * as events from "../../../../../packages/api/src/workflows/events";
import { functions } from "../../../../../packages/api/src/workflows/serve";
import {
  functionBodies,
  newestFunctionBodies,
  reaches,
} from "../../../helpers/newest-function-bodies";

const LOCK = "tenant_guard.lock_live_assignment";

const eventName = z.string();

const EVE_SCHEDULES = "packages/eve-runtime/agent/schedules";

const PUBLISH = "tenant_guard.fulfil_site_publish";

const PUBLISH_PROOF = [
  "private.share_lock_tenant(p_tenant_id)",
  "FROM authz.memberships AS m WHERE m.tenant_id = p_tenant_id AND m.id = v_intent_peek.assignment_id FOR SHARE",
  "v_tenant_status IS DISTINCT FROM 'active'",
  "v_member.user_id IS DISTINCT FROM v_intent_peek.requested_by",
  "v_member.tenant_id IS DISTINCT FROM p_tenant_id",
  "v_member.is_active IS NOT TRUE",
  "v_member.revoked_at IS NOT NULL",
  "NOT ('web_studio.publish' = ANY (authz.assignment_capabilities(v_intent_peek.assignment_id)))",
];

const eventNames = Object.entries(events).flatMap(([name, value]) =>
  name.endsWith("_EVENT") ? [eventName.parse(value)] : [],
);

function actionsOfEvent(event: string) {
  return event === events.WORKFLOW_CHUNK_EVENT
    ? CHUNK_JOBS.map(({ subjectType }) => `${event}/${subjectType}`)
    : [event];
}

interface Served {
  readonly opts: {
    readonly id: string;
    readonly triggers?: readonly {
      readonly event?: unknown;
      readonly cron?: string;
    }[];
  };
}

function actionsOfFunction({ opts: { id, triggers = [] } }: Served) {
  return triggers.length === 0
    ? [`${id} has no trigger`]
    : triggers.flatMap((trigger) =>
        trigger.event === undefined
          ? [id]
          : actionsOfEvent(eventName.parse(trigger.event)),
      );
}

interface Source {
  readonly file: string;
  readonly text: string;
}

const sourcesOf = (pattern: string): Source[] =>
  globSync(pattern, {
    exclude: (name) =>
      /(?:^|\/)(?:node_modules|\.next|\.next-[^/]*|dist)$/.test(name),
  })
    .map((file) => file.replaceAll("\\", "/"))
    .toSorted()
    .map((file) => ({ file, text: readFileSync(file, "utf-8") }));

const filesWith = (sources: readonly Source[], pattern: RegExp) =>
  sources.flatMap(({ file, text }) => (pattern.test(text) ? [file] : []));

const SERVES = /["'`]inngest\/[a-z-]+["'`]/;
const HANDS_ON = /["'`][^"'`]*workflows\/serve["'`]/;

const SENDS =
  /\b(?:client|inngest)\s*(?:\?\.|\.)\s*send\b|\bstep\s*(?:\?\.|\.)\s*sendEvent\s*\(/;

const TAKES_SEND =
  /\{[^{}]*\bsend(?:Event)?\b[^{}]*\}\s*=\s*(?:client|inngest|step)\b/;

const VERCEL_CRONS = /["']?crons["']?\s*:/;
const DATABASE_CRON = /\bcron\s*\.\s*schedule|\bpg_cron\b/i;

function namesNotListedOnce(
  list: readonly Pick<DeferredAction, "name">[],
  names: Iterable<string>,
) {
  return [...new Set([...names, ...list.map(({ name }) => name)])].filter(
    (name) => list.filter((action) => action.name === name).length !== 1,
  );
}

function functionsWithoutTheCheck(
  list: readonly DeferredAction[],
  bodies: ReadonlyMap<string, string>,
) {
  return list
    .flatMap((action) =>
      action.class === "proves_assignment" ? action.functions : [],
    )
    .filter((name) => !reaches(bodies, name, LOCK));
}

describe("the list of deferred actions", () => {
  const registered = [
    ...functions.flatMap(actionsOfFunction),
    ...eventNames.flatMap(actionsOfEvent),
    ...readdirSync(EVE_SCHEDULES).map(
      (file) => `${EVE_SCHEDULES}/${path.basename(file, ".ts")}`,
    ),
    "site-publish",
  ];

  it("names every event, every scheduled function and publishing, once, and nothing else", () => {
    expect(functions.length).toBeGreaterThan(0);
    expect(eventNames.length).toBeGreaterThan(0);
    expect(namesNotListedOnce(DEFERRED_ACTIONS, registered)).toEqual([]);

    expect(DEFERRED_ACTIONS.map(({ name }) => name).toSorted()).toEqual(
      [...new Set(registered)].toSorted(),
    );
  });

  it("notices an action that is missing or listed twice", () => {
    const [first, ...rest] = DEFERRED_ACTIONS;

    expect(namesNotListedOnce(rest, registered)).toEqual([first?.name]);
    expect(
      namesNotListedOnce(
        [...DEFERRED_ACTIONS, ...DEFERRED_ACTIONS.slice(0, 1)],
        registered,
      ),
    ).toEqual([first?.name]);
  });

  it("does not let a served function without a trigger pass without a name", () => {
    const [first] = functions;

    expect(
      namesNotListedOnce(DEFERRED_ACTIONS, [
        ...registered,
        ...actionsOfFunction({ opts: { id: "made-up", triggers: [] } }),
      ]),
    ).toEqual(["made-up has no trigger"]);
    expect(actionsOfFunction({ opts: { id: "made-up" } })).toEqual([
      "made-up has no trigger",
    ]);
    expect(first && actionsOfFunction(first)).toEqual([
      events.WORKFLOW_SMOKE_EVENT,
    ]);
  });

  it("has one place that serves workflow functions, one route that hands it on, and one place that sends an event", () => {
    const sources = sourcesOf("{apps,packages}/**/*.{ts,tsx,mts,js,mjs}");

    expect(filesWith(sources, SERVES)).toEqual([
      "packages/api/src/workflows/serve.ts",
    ]);
    expect(filesWith(sources, HANDS_ON)).toEqual([
      "apps/admin/app/api/inngest/route.ts",
    ]);
    expect(filesWith(sources, SENDS)).toEqual([
      "packages/api/src/workflows/dispatch.ts",
    ]);
    expect(filesWith(sources, TAKES_SEND)).toEqual([]);
  }, 60_000);

  it("starts no work from Vercel or from the database", () => {
    const vercel = sourcesOf("{apps/*/,packages/*/,}vercel.*");

    expect(vercel.map(({ file }) => file)).toEqual([
      "apps/admin/vercel.json",
      "apps/donor/vercel.json",
      "apps/missionary/vercel.json",
    ]);
    expect(filesWith(vercel, VERCEL_CRONS)).toEqual([]);
    expect(
      filesWith(sourcesOf("supabase/migrations/*.sql"), DATABASE_CRON),
    ).toEqual([]);
  });

  it.each([
    [SERVES, 'import { serve } from "inngest/node";'],
    [SERVES, 'const { connect } = await import("inngest/connect");'],
    [HANDS_ON, 'export { POST } from "@asym/api/workflows/serve";'],
    [SENDS, "await client.send({ name });"],
    [SENDS, "await inngest\n  .send({ name });"],
    [SENDS, "const send = inngest.send;"],
    [SENDS, "await Promise.all(sent.map(client.send));"],
    [SENDS, "await inngest.send<Payload>({ name });"],
    [SENDS, 'await step.sendEvent("x", { name });'],
    [TAKES_SEND, "const { send } = inngest;"],
    [TAKES_SEND, "const { sendEvent: later } = step;"],
    [VERCEL_CRONS, '{ "crons": [{ "path": "/api/x" }] }'],
    [DATABASE_CRON, "SELECT cron.schedule('x', '* * * * *', 'select 1');"],
    [DATABASE_CRON, "CREATE EXTENSION pg_cron;"],
  ])("notices %s in %s", (pattern, text) => {
    expect(filesWith([{ file: "made-up", text }], pattern)).toEqual([
      "made-up",
    ]);
  });

  it("holds plain data only", () => {
    expect(structuredClone(DEFERRED_ACTIONS)).toEqual(DEFERRED_ACTIONS);
  });

  it("names functions that prove the stored assignment through the one check; publishing alone holds the same proof in its own text", () => {
    const bodies = newestFunctionBodies();

    expect(functionsWithoutTheCheck(DEFERRED_ACTIONS, bodies)).toEqual([
      PUBLISH,
    ]);

    const publish = (bodies.get(PUBLISH) ?? "").replaceAll(/\s+/g, " ");

    expect(PUBLISH_PROOF.filter((part) => !publish.includes(part))).toEqual([]);
  });

  it("publishes through the function that the list names", () => {
    expect(
      readFileSync("packages/api/src/cms/publish/fulfil.ts", "utf-8"),
    ).toContain('"fulfil_site_publish"');
  });

  it("notices a function that no longer calls the check, in its newest text and outside a comment", () => {
    const create = (name: string, body: string) =>
      `CREATE OR REPLACE FUNCTION ${name}(p_id uuid) RETURNS void LANGUAGE plpgsql AS $function$ ${body} $function$;`;

    const list: DeferredAction[] = [
      {
        name: "made-up",
        class: "proves_assignment",
        functions: ["tenant_guard.work"],
      },
    ];

    const helper = create("tenant_guard.hold", `PERFORM ${LOCK}(p_id);`);

    const direct = create("tenant_guard.work", `PERFORM ${LOCK}(p_id);`);

    const through = create(
      "tenant_guard.work",
      "PERFORM tenant_guard.hold(p_id);",
    );

    const without = create("tenant_guard.work", "NULL;");
    const comment = create("tenant_guard.work", `NULL; -- ${LOCK}(p_id)\n`);

    const check = (...migrations: string[]) =>
      functionsWithoutTheCheck(list, functionBodies(migrations));

    expect(check(direct)).toEqual([]);
    expect(check(helper, through)).toEqual([]);
    expect(check(direct, without)).toEqual(["tenant_guard.work"]);
    expect(check(comment)).toEqual(["tenant_guard.work"]);
    expect(check(helper)).toEqual(["tenant_guard.work"]);
  });
});
