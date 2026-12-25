import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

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
  name.endsWith("_EVENT") ? [String(value)] : [],
);

function actionsOfEvent(event: string) {
  return event === events.WORKFLOW_CHUNK_EVENT
    ? CHUNK_JOBS.map(({ subjectType }) => `${event}/${subjectType}`)
    : [event];
}

function actionsOfFunction({ opts }: (typeof functions)[number]) {
  return (opts.triggers ?? []).flatMap((trigger) =>
    "event" in trigger && trigger.event !== undefined
      ? actionsOfEvent(String(trigger.event))
      : [opts.id],
  );
}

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
      (file) => `eve/${path.basename(file, ".ts")}`,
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
