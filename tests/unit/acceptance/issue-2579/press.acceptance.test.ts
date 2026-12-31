import { randomUUID } from "node:crypto";

import { toJson, toJsonObject } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";
import { z } from "zod";

import { createHeldReview } from "../../../../packages/api/src/admin/imports-migration/held-review";
import { createReviewRecords } from "../../../../packages/api/src/admin/imports-migration/review-records";
import {
  broughtInAnswer,
  heldRowsAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { createImportHandlers } from "../../../../packages/api/src/admin/imports-migration/import-handlers";

import { openImportReview } from "../../../../packages/api/src/identity/tenant-guard";
import { clientOf } from "../issue-2547/harness";
import { change, REGISTRY } from "../issue-2552/harness";
import { turnOn } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { FIELDS, knownPeople, SINGLE_FIELDS } from "../issue-2568/known-people";
import { routesWith } from "../issue-2589/owners";
import { finishedWithHeld } from "./expiry-scenarios";
import { giveLevel, listHeld } from "./held-review";

const held = (row: number, id: string, value = "Coach") => ({
  row,
  record_id: id,
  state: "held",
  cells: [{ column: 1, field: "job", value }],
  record_revision: "r1",
  prior_request_id: null,
  open: false,
  own: false,
  review_code: null,
  effects: [{ field: "job", value }],
  household_rows: 0,
  has_source_id: false,
  withheld: [],
  withheld_restrictions: [],
  address_from_service: false,
});

async function reviewer() {
  const world = memoryWorld();
  await turnOn(world);
  const s = await finishedWithHeld(world);
  const manage = giveLevel(s);
  const people = knownPeople(s, SINGLE_FIELDS);
  const ana = people.know("Ana", { job: "Teacher" });
  const sam = people.know("Sam");
  s.answers.revision = () => "r2";
  s.validated.length = 0;

  const rows: JsonObject[] = [held(3, ana), held(5, sam, "Guide")];

  const page = {
    outcome: "found",
    tenant_id: world.A,
    use: {
      fields: [...FIELDS, ...SINGLE_FIELDS],
      fromAddressService: false,
      replace: ["job"],
    },
    required_fields: [],
    left_out_fields: [],
  };

  const { subject, client: staff } = s.caller();

  const result = await staff.rpc("read_data_import", {
    p_tenant_id: world.A,
    p_import_id: s.id,
  });

  const { import: record } = z
    .object({ import: z.looseObject({ revision: z.number() }) })
    .parse(result.data);

  const reviewId = randomUUID();
  const dispatchId = randomUUID();
  const calls: JsonObject[] = [];
  const later: (() => Promise<boolean>)[] = [];

  const receipt = {
    outcome: "recorded",
    import: record,
    tenant_id: world.A,
    request_id: dispatchId,
    review_id: reviewId,
    refused: [] as number[],
  };

  const probe: JsonObject = {
    outcome: "ready",
    tenant_id: world.A,
    pointers: { "3": null, "5": null },
  };

  const stops: JsonObject[] = [];
  const statusCalls: JsonObject[] = [];

  const options = {
    hidden: false,
    paused: false,
    older: false,
    changed: false,
  };

  const status = {
    outcome: "found",
    tenant_id: world.A,
    request_id: reviewId,
    rows: [ana, sam].map((id, index) => ({
      row: index === 0 ? 3 : 5,
      record_id: id,
      state: "held",
      code: null,
      outcome: null,
      reason_code: null,
      saved_with_kept: false,
    })),
  };

  const client = clientOf({
    ...world.work,
    rpc: async (name, args) => {
      if (name === "read_held_import_rows") {
        const selected = rows.filter(({ row }) =>
          args.p_row_number === null
            ? Number(row) > Number(args.p_after_row)
            : row === args.p_row_number,
        );

        return {
          data: toJson({
            ...page,
            ...(options.changed &&
              args.p_row_number === 5 && { left_out_fields: ["job"] }),
            rows: selected,
          }),
        };
      }

      if (name === "read_held_review_status") {
        statusCalls.push(args);

        return options.older
          ? { code: "PGRST202", message: "Not installed" }
          : { data: toJson(status) };
      }

      if (name === "stop_held_review") {
        stops.push(args);

        return {
          data: toJson({
            outcome: "recorded",
            tenant_id: world.A,
            import: record,
          }),
        };
      }

      if (name === "bring_in_held_import_row") {
        calls.push(args);

        return { data: toJson(args.p_probe === true ? probe : receipt) };
      }

      return await world.work.rpc(name, args);
    },
  });

  const ports = {
    ...s.ports,
    switchPause: async () => await Promise.resolve(options.paused),
    hidesValues: async () => await Promise.resolve(options.hidden),
    later: (task: () => Promise<boolean>) => later.push(task),
    openReview: (person: Parameters<typeof openImportReview>[0]) =>
      openImportReview(person, client),
  };

  const handlers = createImportHandlers(ports);
  const url = `http://localhost/api/admin/data-tools/imports/${s.id}/held-rows`;

  const press = async (body: JsonObject) =>
    await handlers.leaveOutHeldRow({
      ...s.caller(),
      request: new NextRequest(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });

  const items = async () => {
    const response = await handlers.heldRows({
      ...s.caller(),
      request: new NextRequest(`${url}?planRevision=1`),
    });

    return heldRowsAnswer
      .parse(await response.json())
      .rows.map(({ row, previewId }) => ({
        row,
        previewId: z.string().parse(previewId),
      }));
  };

  return {
    ...s,
    ports,
    rows,
    people,
    ana,
    sam,
    manage,
    page,
    options,
    stops,
    statusCalls,
    status,
    later,
    calls,
    press,
    items,
    receipt,
    reviewId,
    dispatchId,
    probe,
    subject,
  };
}

test("lists only seen, free previews and keeps the original target and pending plan on the server", async () => {
  const s = await reviewer();
  s.people.askNoContact("Ana");
  s.people.hide("Sam");
  const page = await listHeld(s, s.id);

  const previewId =
    page.outcome === "found" ? page.rows[0]?.previewId : undefined;

  expect(previewId).toMatch(/^[0-9a-f]{64}$/u);

  expect(page).toStrictEqual({
    outcome: "found",
    nextAfterRow: null,
    rows: [
      {
        row: 3,
        cells: [{ column: 1, label: "Job title", value: "Coach" }],
        person: {
          label: "A person",
          now: [{ label: "Job title", value: "Teacher" }],
          note: "This person asked not to be contacted. That stays as it is.",
        },
        choices: ["bring_in", "leave_out"],
        changes: [
          {
            label: "Job title",
            now: "Teacher",
            inYourFile: "Coach",
            result: "Coach",
            note: "Replaces what is in Asym now.",
          },
        ],
        notes: [],
        replaces: 1,
        previewId,
      },
    ],
  });
  expect(s.validated).toEqual([
    {
      row: 3,
      record: { id: s.ana, revision: "r1" },
      values: [{ field: "job", value: "Coach" }],
      replace: ["job"],
    },
  ]);
  expect(s.permissions.uses).toEqual([]);
});

test("open rows have no action, hidden and locked fields never reach either side of a comparison", async () => {
  const s = await reviewer();
  s.rows.push(
    ...[false, true].map((own, index) => ({
      ...held(index + 7, randomUUID()),
      own,
      open: true,
      prior_request_id: randomUUID(),
    })),
  );
  s.answers.mayEdit = (key) => key !== "job";
  const page = await listHeld(s, s.id);
  expect(page).toMatchObject({
    rows: [
      {
        choices: ["leave_out"],
        blocked: "held_row_has_closed_column",
        cells: [],
        person: { now: [] },
      },
      {
        choices: ["leave_out"],
        blocked: "held_row_has_closed_column",
        cells: [],
      },
      { open: "other", choices: [] },
      { open: "own", choices: [] },
    ],
  });

  expect(JSON.stringify(page)).not.toMatch(
    /Coach|Guide|Teacher|Job title|previewId|request_id/u,
  );
  expect(s.validated).toEqual([]);
  await expect(listHeld(s, s.id, { hidden: true })).resolves.toStrictEqual({
    outcome: "found",
    valuesHidden: true,
    nextAfterRow: null,
    rows: [],
  });
});

test("a clear cell is absent even beside a visible change, and a lost target only offers Leave out", async () => {
  const s = await reviewer();
  Object.assign(s.page.use, { clear: ["employer"] });
  s.rows[0] = {
    ...held(3, s.ana),
    cells: [
      ...held(3, s.ana).cells,
      { field: "employer", column: 2, value: "Never shown" },
    ],
  };
  s.answers.revision = (id) => (id === s.sam ? null : "r2");

  const page = await listHeld(s, s.id);
  expect(page).toMatchObject({
    rows: [
      { choices: ["bring_in", "leave_out"], cells: [{ label: "Job title" }] },
      { choices: ["leave_out"], blocked: "held_row_cannot_be_used" },
    ],
  });
  expect(JSON.stringify(page)).not.toMatch(/Never shown|Employer/u);
});

test("the handler checks the request before planning, sends only the server plan and dispatches only fresh work", async () => {
  const s = await reviewer();
  const items = await s.items();
  const operationId = randomUUID();
  const { assignment } = s.caller();
  const { tenantId, personId } = s.subject;
  s.permissions.grant(personId, "imports.replace_values", { tenantId });
  s.validated.length = 0;

  const body = {
    choice: "bring_in",
    operationId,
    planRevision: 1,
    items: items.toReversed(),
    actorId: randomUUID(),
    tenantId: s.world.B,
    importId: randomUUID(),
    reviewedAt: "2000-01-01",
  };

  const result = await s.press(body);
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toBe("no-store");

  const saved = {
    importId: s.id,
    revision: s.receipt.import.revision,
    refused: [],
  };

  await expect(result.json()).resolves.toStrictEqual(saved);

  const common = {
    p_membership_id: assignment.assignmentId,
    p_actor_user_id: assignment.userId,
    p_operation_id: operationId,
    p_import_id: s.id,
    p_plan_revision: 1,
  };

  const first = { row_number: 3, record_id: s.ana };
  const second = { row_number: 5, record_id: s.sam };
  expect(s.calls).toStrictEqual([
    { ...common, p_probe: true, p_items: [first, second] },
    {
      ...common,
      p_probe: false,
      p_items: [
        {
          ...first,
          prior_request_id: null,
          household_rows: 0,
          may_replace: true,
          changes: [
            { field: "job", kept: false, replaces: true, result: "Coach" },
          ],
        },
        {
          ...second,
          prior_request_id: null,
          household_rows: 0,
          may_replace: false,
          changes: [{ field: "job", kept: false, result: "Guide" }],
        },
      ],
    },
  ]);

  expect(s.permissions.uses).toMatchObject([
    {
      key: "imports.replace_values",
      tenantId,
      personId,
      about: { importId: s.id, operationId },
    },
  ]);
  expect(s.later).toHaveLength(1);
  expect(s.validated).toHaveLength(2);
  Object.assign(s.probe, {
    ...s.receipt,
    outcome: "existing",
    request_id: null,
    review_id: null,
  });
  s.rows[0] = {
    ...held(3, s.ana),
    state: "reviewed",
    prior_request_id: s.reviewId,
  };
  s.rows[1] = {
    ...held(5, s.sam),
    open: true,
    own: true,
    prior_request_id: s.reviewId,
  };
  s.validated.length = 0;
  const replay = await s.press(body);
  await expect(replay.json()).resolves.toStrictEqual(saved);
  expect(s.validated).toEqual([]);
  expect(s.calls).toHaveLength(3);
  expect(s.later).toHaveLength(1);
});

const denied = (code: string) => ({ safeOutcome: { code } });

test("Stop needs the latest own request, all its open rows still in storage and current sight of every one", async () => {
  const s = await reviewer();
  const { userId, assignmentId } = s.caller().assignment;
  const request = { choice: "stop", planRevision: 1, requestId: s.reviewId };
  const missing = denied("held_row_not_found");

  await expect(
    s.press({ ...request, requestId: randomUUID() }),
  ).rejects.toMatchObject(missing);
  await expect(s.press(request)).rejects.toMatchObject(missing);
  s.rows.splice(
    0,
    s.rows.length,
    ...s.rows.map((row) => ({
      ...row,
      open: true,
      own: true,
      prior_request_id: s.reviewId,
    })),
  );
  const removed = s.rows.pop();

  await expect(s.press(request)).rejects.toMatchObject(missing);

  if (!removed) {
    throw new Error("The second row was missing.");
  }

  s.rows.push({ ...removed, own: false });
  await expect(s.press(request)).rejects.toMatchObject(missing);
  s.rows[1] = removed;
  const sight = s.answers.sight;
  s.answers.sight = () => ({ sight: "alias", alias: "Hidden" });
  await expect(s.press(request)).rejects.toMatchObject(missing);
  s.answers.sight = sight;
  expect(s.stops).toEqual([]);

  const response = await s.press({
    ...request,
    importId: randomUUID(),
    userId: randomUUID(),
  });

  await expect(response.json()).resolves.toStrictEqual({
    importId: s.id,
    revision: s.receipt.import.revision,
  });

  const read = {
    p_import_id: s.id,
    p_plan_revision: 1,
    p_actor_user_id: userId,
    p_membership_id: assignmentId,
  };

  expect(s.statusCalls.at(-1)).toStrictEqual(read);
  expect(s.stops).toStrictEqual([{ ...read, p_request_id: s.reviewId }]);
  expect(s.later).toEqual([]);
});

test.each(["reviewed", "expired", "returned"])(
  "Stop reaches the remaining row when the first one was %s between the two reads",
  async (state) => {
    const s = await reviewer();
    const request = { choice: "stop", planRevision: 1, requestId: s.reviewId };
    const own = { own: true, prior_request_id: s.reviewId };
    s.rows[0] = {
      ...held(3, s.ana),
      ...own,
      ...(state === "returned" ? { review_code: "authority_lost" } : { state }),
    };
    s.rows[1] = { ...held(5, s.sam), ...own, open: true };
    await expect(s.press(request)).resolves.toMatchObject({ status: 200 });
    expect(s.stops).toHaveLength(1);
    s.rows[0] = { ...s.rows[0], prior_request_id: randomUUID() };
    await expect(s.press(request)).rejects.toMatchObject(
      denied("held_row_not_found"),
    );
    expect(s.stops).toHaveLength(1);
  },
);

test("a missing status reader omits progress and fails closed for Stop, and a foreign response is refused", async () => {
  const s = await reviewer();
  const { assignment, subject } = s.caller();

  const records = createReviewRecords(
    s.ports.openReview(assignment),
    subject.tenantId,
  );

  s.options.older = true;
  await expect(records.readHeldStatus(s.id, 1)).resolves.toStrictEqual({
    outcome: "found",
    tenant_id: s.world.A,
    request_id: null,
    rows: [],
  });
  await expect(
    s.press({ choice: "stop", planRevision: 1, requestId: s.reviewId }),
  ).rejects.toMatchObject(denied("held_row_not_found"));
  s.options.older = false;
  s.status.tenant_id = s.world.B;
  await expect(records.readHeldStatus(s.id, 1)).resolves.toStrictEqual({
    outcome: "refused",
    code: "unexpected_failure",
  });
  expect(s.stops).toEqual([]);
});

type Reviewer = Awaited<ReturnType<typeof reviewer>>;

const bringingIn = async (s: Reviewer) => ({
  choice: "bring_in",
  operationId: randomUUID(),
  planRevision: 1,
  items: await s.items(),
});

test("a request names one to a hundred distinct rows with just their preview IDs", async () => {
  const s = await reviewer();
  const body = await bringingIn(s);
  const [first] = body.items;
  const previewId = "0".repeat(64);

  for (const items of [
    [],
    [first, first],
    [{ row: 0, previewId }],
    [{ row: 1, previewId: "bad" }],
    [{ ...first, changes: [], record_id: s.ana }],
    Array.from({ length: 101 }, (_, index) => ({ row: index + 1, previewId })),
  ]) {
    await expect(
      s.press(toJsonObject({ ...body, items })),
    ).rejects.toMatchObject(denied("request_refused"));
  }

  await expect(
    s.press({ ...body, operationId: "00000000-0000-0000-0000-000000000000" }),
  ).rejects.toMatchObject(denied("request_refused"));
  expect(s.calls).toEqual([]);
  expect(s.later).toEqual([]);
});

test("only the first visible page is planned, and all 100 explicit choices reach admission", async () => {
  const s = await reviewer();

  const rows = Array.from({ length: 101 }, (_, index) =>
    held(index + 3, randomUUID()),
  );

  s.rows.splice(0, 2, ...rows);
  s.probe.pointers = Object.fromEntries(rows.map(({ row }) => [row, null]));
  const body = await bringingIn(s);
  expect(body.items).toHaveLength(100);
  expect(s.validated).toHaveLength(100);

  const result = await createHeldReview(s.ports).bringIn(s.caller(), {
    ...body,
    importId: s.id,
  });

  expect(result).toMatchObject({
    outcome: "recorded",
    job: {
      workflowName: "workflows/chunk.requested",
      tenantId: s.world.A,
      subject: { type: "import_review", id: s.reviewId },
      dispatchRequestId: s.dispatchId,
      facts: { planRevision: 1, chunk: 1, actorId: s.subject.personId },
    },
  });
  expect(s.calls[1]?.p_items).toHaveLength(100);
  expect(s.permissions.uses).toEqual([]);
});

test("a changed preview, refusal, or stale request pointer never reaches admission", async () => {
  const s = await reviewer();
  const body = await bringingIn(s);
  const changed = denied("changed_elsewhere");

  s.answers.revision = () => "r3";
  await expect(s.press(body)).rejects.toMatchObject(changed);
  s.answers.revision = () => null;
  await expect(s.press(body)).rejects.toMatchObject({
    status: 409,
    ...denied("held_row_cannot_be_used"),
  });
  s.answers.revision = () => "r2";
  s.answers.mayEdit = () => false;
  await expect(s.press(body)).rejects.toMatchObject({
    status: 403,
    ...denied("held_row_has_closed_column"),
  });
  s.answers.mayEdit = () => true;
  s.probe.pointers = { "3": randomUUID(), "5": null };
  await expect(s.press(body)).rejects.toMatchObject(changed);
  expect(s.calls.map((args) => args.p_probe)).toEqual([true, true, true, true]);
  expect(s.later).toEqual([]);
  expect(s.permissions.uses).toEqual([]);
});

test("sight and Manage are checked before probing or replaying a known receipt, including under Hide values", async () => {
  const s = await reviewer();
  const body = await bringingIn(s);
  Object.assign(s.probe, {
    ...s.receipt,
    outcome: "existing",
    request_id: null,
    review_id: null,
  });
  const stop = { choice: "stop", planRevision: 1, requestId: s.reviewId };
  s.options.hidden = true;

  for (const request of [body, stop]) {
    await expect(s.press(request)).rejects.toMatchObject(
      denied("review_hidden"),
    );
  }

  s.options.hidden = false;
  s.people.hide("Ana");
  await expect(s.press(body)).rejects.toMatchObject(
    denied("held_row_not_found"),
  );
  s.rows.pop();
  await expect(s.press(body)).rejects.toMatchObject(
    denied("held_row_not_found"),
  );
  s.manage.revoke();

  for (const request of [body, stop]) {
    await expect(s.press(request)).rejects.toMatchObject(
      denied("access_refused"),
    );
  }

  expect(s.statusCalls).toEqual([]);
  expect(s.calls).toEqual([]);
  expect(s.later).toEqual([]);
});

test("a paused or disabled kind, unknown Replace authority or lost audit never admits a row", async () => {
  const s = await reviewer();
  const body = await bringingIn(s);
  s.options.paused = true;
  await expect(s.press(body)).rejects.toMatchObject(
    denied("temporarily_unavailable"),
  );
  s.options.paused = false;
  s.permissions.grant(s.subject.personId, "imports.replace_values", {
    tenantId: s.world.A,
  });
  s.permissions.breakAudit();
  await expect(s.press(body)).rejects.toMatchObject(
    denied("temporarily_unavailable"),
  );
  await change(s.world, s.world.A, "people_import", false);
  await expect(s.press(body)).rejects.toMatchObject(denied("not_switched_on"));

  expect(s.calls.map((args) => args.p_probe)).toEqual([true, true, true]);
  expect(s.later).toEqual([]);
});

test("no row is brought in while nobody could correct a person", async () => {
  const s = await reviewer();
  const body = await bringingIn(s);
  const works = vi.fn(async () => await Promise.resolve(false));

  const review = createHeldReview({
    ...s.ports,
    registry: { ...REGISTRY, families: routesWith({ people: { works } }) },
  });

  const bring = async () =>
    await review.bringIn(s.caller(), { ...body, importId: s.id });

  await expect(bring()).resolves.toEqual({
    outcome: "refused",
    code: "correction_path_missing",
  });
  expect(works).toHaveBeenCalledExactlyOnceWith({ tenantId: s.world.A });
  expect(s.calls.map((args) => args.p_probe)).toEqual([true]);
  expect(s.later).toEqual([]);

  works.mockResolvedValue(true);
  await expect(bring()).resolves.toMatchObject({ outcome: "recorded" });
});

test("without Replace, a refused replacement stays separate from a permitted fill and a replay only names requested rows", async () => {
  const s = await reviewer();
  const body = await bringingIn(s);
  s.receipt.refused = [3];

  const result = await s.press(body);
  await expect(result.json()).resolves.toStrictEqual({
    importId: s.id,
    revision: s.receipt.import.revision,
    refused: [3],
  });

  expect(s.calls[1]?.p_items).toMatchObject([
    { row_number: 3, may_replace: false, changes: [{ replaces: true }] },
    { row_number: 5, may_replace: false, changes: [{ result: "Guide" }] },
  ]);
  Object.assign(s.probe, {
    ...s.receipt,
    outcome: "existing",
    request_id: null,
    review_id: null,
    import: { ...s.receipt.import, revision: 1 },
  });

  const response = await s.press({
    ...body,
    operationId: randomUUID(),
    items: body.items.slice(1),
  });

  await expect(response.json()).resolves.toStrictEqual({
    importId: s.id,
    revision: 1,
    refused: [],
  });
  expect(s.later).toHaveLength(1);
});

test("the caller's own work may finish between probe and admission, with no second job", async () => {
  const s = await reviewer();
  const body = await bringingIn(s);
  Object.assign(s.receipt, {
    outcome: "existing",
    request_id: null,
    review_id: null,
  });
  const result = await s.press(body);
  await expect(result.json()).resolves.toMatchObject({
    importId: s.id,
    refused: [],
  });
  expect(s.later).toEqual([]);

  Object.assign(s.receipt, { request_id: s.dispatchId, review_id: s.reviewId });
  await expect(s.press(body)).rejects.toMatchObject(
    denied("unexpected_failure"),
  );
  s.probe.tenant_id = s.world.B;
  await expect(s.press(body)).rejects.toMatchObject(
    denied("unexpected_failure"),
  );
  expect(s.later).toEqual([]);
});

test("the email proof is checked again, kept off the page and handed over with the exact pending changes", async () => {
  const s = await reviewer();
  const address = { field: "email", value: "shared@example.org" };
  const peer = randomUUID();
  const prior = randomUUID();
  s.crm
    .personOf(s.sam)
    .details.push({ field: "email", values: [address.value], isPrimary: true });

  s.rows.splice(0, 2, {
    ...held(5, s.sam),
    prior_request_id: prior,
    cells: [{ ...address, column: 1 }],
    effects: [address],
    household_rows: 2,
  });

  s.probe.pointers = { "5": prior };
  const holder = { id: s.sam, revision: "r2", firstName: "agrees" } as const;
  s.answers.find = () => ({
    found: "shared_mailbox",
    records: [holder, { ...holder, id: peer }],
  });
  const body = await bringingIn(s);
  const shown = JSON.stringify(await listHeld(s, s.id));

  for (const secret of [peer, s.sam, prior, "email_match", "pending"]) {
    expect(shown).not.toContain(secret);
  }

  s.answers.find = () => ({ found: "one_person", record: holder });
  await expect(s.press(body)).rejects.toMatchObject(
    denied("changed_elsewhere"),
  );
  s.answers.find = () => ({
    found: "shared_mailbox",
    records: [holder, { ...holder, id: peer }],
  });
  await s.press(body);
  expect(s.calls.at(-1)?.p_items).toStrictEqual([
    {
      row_number: 5,
      record_id: s.sam,
      prior_request_id: prior,
      household_rows: 2,
      email_match: { ids: [peer, s.sam].toSorted(), marked: true },
      changes: [],
      may_replace: false,
    },
  ]);
});

test("older answers keep the visible row but never offer to bring it in", async () => {
  const s = await reviewer();
  const legacy = { row: 3, cells: [], person: { label: "A person", now: [] } };

  expect(
    heldRowsAnswer.parse({ rows: [legacy], nextAfterRow: null }).rows,
  ).toStrictEqual([
    { ...legacy, choices: [], changes: [], notes: [], replaces: 0 },
  ]);
  expect(broughtInAnswer.parse({ importId: s.id, revision: 9 })).toStrictEqual({
    importId: s.id,
    revision: 9,
    refused: [],
  });

  const body = await bringingIn(s);
  s.rows.splice(
    0,
    2,
    ...[s.ana, s.sam].map((id, index) => ({
      row: index === 0 ? 3 : 5,
      record_id: id,
      state: "held",
      cells: [],
    })),
  );

  await expect(s.press(body)).rejects.toMatchObject(
    denied("changed_elsewhere"),
  );
  expect(s.calls.map((args) => args.p_probe)).toEqual([true]);
  expect(s.later).toEqual([]);
});

test("a terminal row is probed before any fresh choice and returned safely when out of time or taken", async () => {
  const s = await reviewer();
  const body = await bringingIn(s);
  s.validated.length = 0;
  s.rows[0] = { ...held(3, s.ana), state: "expired" };
  s.probe.outcome = "review_time_over";
  await expect(s.press(body)).rejects.toMatchObject(
    denied("not_reviewed_in_time"),
  );
  s.rows[0] = { ...held(3, s.ana), open: true, prior_request_id: randomUUID() };
  s.probe.outcome = "already_reviewed";
  await expect(s.press(body)).rejects.toMatchObject(
    denied("held_row_already_reviewed"),
  );
  await expect(
    s.press({
      choice: "leave_out",
      operationId: randomUUID(),
      planRevision: 1,
      row: 3,
    }),
  ).rejects.toMatchObject(denied("changed_elsewhere"));
  expect(s.validated).toEqual([]);
  expect(s.later).toEqual([]);
});

test("an admission that loses the slot or every replacement produces no work", async () => {
  const s = await reviewer();
  const body = await bringingIn(s);
  s.receipt.outcome = "other_import_running";
  await expect(s.press(body)).rejects.toMatchObject(
    denied("other_import_running"),
  );
  s.receipt.outcome = "replace_not_held";
  await expect(
    s.press({ ...body, items: body.items.slice(0, 1) }),
  ).rejects.toMatchObject(denied("replace_not_held"));
  expect(s.later).toEqual([]);
});

test("a different plan between independent row reads requires a fresh preview", async () => {
  const s = await reviewer();
  const body = await bringingIn(s);
  s.options.changed = true;
  await expect(s.press(body)).rejects.toMatchObject(
    denied("changed_elsewhere"),
  );
  expect(s.calls.some(({ p_probe }) => p_probe === false)).toBe(false);
});
