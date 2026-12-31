import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { Json } from "@asym/database/types";
import { z } from "zod";

import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { ReviewBatch } from "../../../../packages/api/src/admin/imports-migration/held-review-job";
import type { ReviewResult } from "../../../../packages/api/src/admin/imports-migration/held-review-records";
import { LEASE_LOST } from "../issue-2547/harness";
import type { Answer, RequestRow, World } from "../issue-2547/harness";
import type { Arguments } from "../issue-2552/harness";
import {
  requiredIn,
  sourceFieldsIn,
  strippedChanges,
  strippedRow,
} from "../issue-2560/memory-rights";
import type { StoredHold, StoredReview } from "./harness";
import { capturedIn } from "./memory-effects";
import type { Captured } from "./memory-effects";
import { columnUse, householdRows, visible } from "./memory-plan";
import type { Plan, StagedRow } from "./memory-plan";
import type { Stored } from "./memory-world";

const target = z.object({
  row_number: z.int32().positive(),
  record_id: z.guid(),
});

const selection = z.object({
  p_operation_id: z
    .guid()
    .refine((id) => id !== "00000000-0000-0000-0000-000000000000"),
  p_probe: z.boolean(),
  p_items: z
    .array(target)
    .min(1)
    .max(100)
    .refine(
      (items) =>
        new Set(items.map((item) => item.row_number)).size === items.length,
    ),
});

const field = z.string().min(1);

const submitted = target
  .extend({
    prior_request_id: z.guid().nullish(),
    changes: z.array(
      z.discriminatedUnion("kept", [
        z.strictObject({
          field,
          kept: z.literal(true),
          alreadyRestricted: z.literal(true).optional(),
        }),
        z.strictObject({
          field,
          kept: z.literal(false),
          result: z.string(),
          replaces: z.literal(true).optional(),
        }),
      ]),
    ),
    household_rows: z.int().min(0).max(999_999_999),
    email_match: z
      .object({ ids: z.array(z.guid()), marked: z.boolean() })
      .optional(),
    may_replace: z.boolean().optional(),
  })
  .strict();

type Submitted = z.output<typeof submitted>;

interface Receipt {
  readonly tenant: string;
  readonly importId: string;
  readonly revision: number;
  readonly plan: number;
  readonly operation: string;
  readonly actor: string;
  readonly assignment: string;
  readonly profile: string;
  readonly id: string;
  readonly askedAt: string;
  readonly rows: number[];
  readonly refused: number[];
}

export interface MemoryHold extends StoredHold {
  review?: {
    readonly request: Receipt;
    readonly changes: Submitted["changes"];
    readonly emailMatch: Submitted["email_match"] | null;
    readonly householdRows: number;
    handedOut: boolean;
    code: string | null;
  };
}

export interface MemoryReview extends StoredReview {
  readonly matched_record_id?: string;
  readonly reason_code?: string | null;
  readonly saved_with_kept?: boolean;
  readonly changed?: boolean;
  readonly left_out_fields?: string[] | null;
}

export const isOpen = (hold: MemoryHold) =>
  hold.state === "held" && hold.review?.code === null;

const replaces = (changes: Submitted["changes"]) =>
  changes.some((change) => !change.kept && change.replaces);

const holdsOf = (stored: Stored) =>
  stored.plans.get(stored.row.plan_revision ?? 0)?.held ?? [];

const openRows = (stored: Stored, request: Receipt) =>
  holdsOf(stored)
    .filter((hold) => isOpen(hold) && hold.review?.request === request)
    .toSorted((a, b) => a.row_number - b.row_number);

const bad = { code: "22023", message: "refused" };
const denied = { code: "42501", message: "refused" };

function columnPlan(stored: Stored, plan: Plan) {
  const { clear, ...use } = z
    .looseObject({ clear: z.array(z.string()).default([]) })
    .parse(columnUse(plan));

  return {
    clear,
    fields: {
      use,
      required_fields: requiredIn(plan.content),
      left_out_fields: [...stored.leftOut.keys()],
    },
  };
}

function values(
  stored: Stored,
  plan: Plan,
  staged: StagedRow,
  clear: string[],
) {
  const { effects, withheld, withheld_restrictions } = strippedRow(
    plan.content,
    stored.leftOut,
    staged.content,
  );

  return {
    effects: effects.filter((item) => !clear.includes(item.field)),
    withheld: withheld.filter((key) => !clear.includes(key)),
    withheld_restrictions: withheld_restrictions.filter(
      (key) => !clear.includes(key),
    ),
    has_source_id: staged.source_id !== null,
    address_from_service: staged.content.address_from_service,
  };
}

export function heldIn(
  stored: Stored,
  args: Arguments,
  user: string,
  beforeDeadline: boolean,
): Json {
  const { row, plans, edits } = stored;
  const plan = plans.get(row.plan_revision ?? 0);

  if (row.confirmed_at === null || row.plan_revision !== args.p_plan_revision) {
    return { outcome: "changed_elsewhere" };
  }

  const requested = args.p_row_number ?? null;

  const after = z
    .int()
    .nonnegative()
    .parse(args.p_after_row ?? 0);

  const limit = z.int().min(1).max(1000).parse(args.p_limit);

  const wanted = (plan?.held ?? [])
    .filter(({ row_number: number, state }) =>
      requested === null
        ? beforeDeadline && state === "held" && number > after
        : number === requested,
    )
    .toSorted((a, b) => a.row_number - b.row_number)
    .slice(0, limit);

  const { clear, fields } = plan
    ? columnPlan(stored, plan)
    : { clear: new Array<string>(), fields: {} };

  return z.json().parse({
    outcome: "found",
    tenant_id: row.tenant_id,
    ...fields,
    rows: wanted.flatMap((hold) => {
      const {
        row_number: number,
        record_id,
        record_revision,
        state,
        review,
      } = hold;

      const staged = plan?.rows.get(number);

      if (!plan || !staged) {
        return [];
      }

      const own = review?.request.actor === user;
      const open = isOpen(hold);

      return [
        {
          row: number,
          record_id,
          record_revision,
          state,
          open,
          own,
          prior_request_id: review?.request.id ?? null,
          review_code: own ? review.code : null,
          cells: visible(staged, edits).cells.filter(
            (cell) => !cell.field || !clear.includes(cell.field),
          ),
          ...(beforeDeadline &&
            state === "held" &&
            !open && {
              ...values(stored, plan, staged, clear),
              household_rows: householdRows(plan, staged, plan.held),
            }),
        },
      ];
    }),
  });
}

interface ReviewStore {
  readonly imports: ReadonlyMap<string, Stored>;
  readonly workflows: World;
  readonly rights: (assignment: string) => readonly DataToolsKey[];
  readonly profile: (
    tenant: string,
    assignment: string,
    user: string,
  ) => string | undefined;
  readonly endsAt: (stored: Stored) => number;
  readonly busy: (tenant: string) => Promise<boolean>;
  readonly isOn: (tenant: string, kind: string) => Promise<boolean>;
  readonly next: (tenant: string) => Promise<RequestRow | undefined>;
  readonly file: (
    id: string | null,
  ) => { profile_id: string; profile_version: string } | null;
  readonly namespace: (id: string) => Json;
  readonly effectsFail: () => boolean;
}

export const hasManage = (rights: readonly DataToolsKey[]) =>
  rights.includes("imports.view") &&
  rights.includes("imports.prepare") &&
  rights.includes("imports.run");

function answerFor(
  stored: Stored,
  request: Receipt,
  dispatch?: RequestRow,
): Answer {
  return {
    data: {
      outcome: dispatch ? "recorded" : "existing",
      tenant_id: request.tenant,
      import: { ...stored.row, revision: request.revision },
      refused: [...request.refused],
      request_id: dispatch?.id ?? null,
      review_id: dispatch ? request.id : null,
    },
  };
}

function prepareItems(
  stored: Stored,
  plan: Plan,
  raw: Json | undefined,
  mayReplace: boolean,
) {
  const items = z.array(submitted).safeParse(raw).data;

  if (!items) {
    return null;
  }

  const accepted: Submitted[] = [];
  const refused: number[] = [];

  for (const item of items.toSorted((a, b) => a.row_number - b.row_number)) {
    const number = item.row_number;

    if (
      plan.rows.get(number)?.planned !== "held" ||
      stored.outcomes.has(number)
    ) {
      return null;
    }

    if (replaces(item.changes) && !(item.may_replace && mayReplace)) {
      refused.push(number);
    } else {
      accepted.push(item);
    }
  }

  return { items, accepted, refused };
}

const releaseAll = new Set([
  "authority_lost",
  "organization_suspended",
  "not_switched_on",
]);

const refusals = z.enum([
  "authority_lost",
  "organization_suspended",
  "not_switched_on",
  "replace_not_held",
  "person_unavailable",
  "held_row_has_closed_column",
  "held_row_cannot_be_used",
]);

const partlySaved = new Set(["restriction_partly_saved", "row_unfinished"]);

const resultSchema = z.strictObject({
  row_number: z.int32().positive(),
  added_record_id: z.null(),
  outcome: z.enum(["filled_in", "not_filled_in", "no_change", "kept"]),
  reason_code: z
    .enum([
      "value_not_accepted",
      "changed_since_check",
      "email_taken",
      "restriction_not_saved",
      "owner_refused",
      "restriction_partly_saved",
      "row_unfinished",
      "nothing_written",
      "same_person_in_file",
      "fields_not_editable",
    ])
    .nullable(),
  changed: z.boolean(),
  saved_with_kept: z.boolean().optional(),
  left_out_fields: z.tuple([z.literal("email")]).optional(),
  effects: z.json().optional(),
});

function lineFor(
  stored: Stored,
  hold: MemoryHold,
  request: Receipt,
  result: Json | undefined,
): { readonly line: MemoryReview; readonly captured: Captured } | null {
  const parsed = resultSchema.safeParse(result).data;

  if (
    !parsed ||
    !hold.review?.handedOut ||
    hold.row_number !== parsed.row_number ||
    stored.outcomes.has(hold.row_number) ||
    stored.reviews.some(
      (line) =>
        line.plan_revision === request.plan &&
        line.row_number === hold.row_number,
    )
  ) {
    return null;
  }

  const {
    outcome,
    changed,
    reason_code: reason,
    saved_with_kept: saved,
    left_out_fields: left,
  } = parsed;

  const writes = hold.review.changes.some((item) => !item.kept);

  const keeps = hold.review.changes.some(
    (item) => item.kept && !item.alreadyRestricted,
  );

  if (
    (outcome !== "kept" && saved !== undefined) ||
    (left && outcome !== "kept" && outcome !== "filled_in") ||
    (outcome === "no_change" && (writes || keeps || changed || reason)) ||
    (outcome === "filled_in" && (!writes || keeps)) ||
    (outcome === "kept" &&
      ((!keeps && !writes) || (saved && !writes) || (changed && !saved))) ||
    (outcome === "not_filled_in" &&
      (!writes || !reason || (changed && !partlySaved.has(reason))))
  ) {
    return null;
  }

  const line = {
    decision: "bring_in",
    outcome,
    reason_code: reason,
    changed: outcome === "filled_in" || changed,
    saved_with_kept: saved ?? false,
    left_out_fields: left ?? null,
    matched_record_id: hold.record_id,
    plan_revision: request.plan,
    row_number: hold.row_number,
    operation_id: request.operation,
    import_revision: request.revision,
    actor_id: request.actor,
    reviewed_at: new Date().toISOString(),
  };

  const captured = capturedIn(
    {
      ...line,
      record_id: hold.record_id,
      changes: hold.review.changes,
      effects: parsed.effects,
    },
    "held_review",
    request.actor,
  );

  return (
    captured && {
      line,
      captured: {
        ...captured,
        captured_effects: captured.captured_effects ?? (writes ? null : 0),
      },
    }
  );
}

function recordLine(stored: Stored, hold: MemoryHold, line: MemoryReview) {
  const { row } = stored;
  const { outcome } = line;

  hold.state = "reviewed";
  stored.reviews.push(line);

  const saved =
    outcome === "filled_in" ||
    line.saved_with_kept ||
    (outcome === "not_filled_in" && partlySaved.has(line.reason_code ?? ""));

  if (saved) {
    stored.reviewSavedAt ??= line.reviewed_at;
  }

  stored.row = {
    ...row,
    reviewed_count: row.reviewed_count + 1,
    review_filled_in_count:
      row.review_filled_in_count + Number(outcome === "filled_in"),
    review_not_filled_in_count:
      row.review_not_filled_in_count + Number(outcome === "not_filled_in"),
    review_kept_count: row.review_kept_count + Number(outcome === "kept"),
    review_no_change_count:
      row.review_no_change_count + Number(outcome === "no_change"),
    review_saved: stored.reviewSavedAt !== undefined,
  };
}

export function memoryReviews(store: ReviewStore) {
  const { imports, workflows, rights, profile, endsAt } = store;
  const receipts = new Map<string, Receipt>();

  const forOperation = (tenant: string, operation: string) =>
    [...receipts.values()].find(
      (q) => q.tenant === tenant && q.operation === operation,
    );

  const active = (tenant: string) =>
    [...imports.values()].some(
      (stored) =>
        stored.row.tenant_id === tenant && holdsOf(stored).some(isOpen),
    );

  const bringIn = async (
    stored: Stored,
    args: Arguments,
    actor: string,
  ): Promise<Answer> => {
    const { row } = stored;
    const { tenant_id: tenant, plan_revision: revision } = row;
    const plan = stored.plans.get(revision ?? 0);

    if (
      !plan ||
      row.kind !== "people_import" ||
      row.confirmed_at === null ||
      revision === null ||
      revision !== args.p_plan_revision
    ) {
      return { data: { outcome: "changed_elsewhere" } };
    }

    const input = selection.safeParse(args).data;

    if (!input) {
      return bad;
    }

    const { p_operation_id: operation, p_items: items, p_probe: probe } = input;

    const asked = items
      .map((item) => item.row_number)
      .toSorted((a, b) => a - b);

    const prior = forOperation(tenant, operation);

    if (
      prior
        ? prior.actor !== actor ||
          prior.importId !== row.id ||
          prior.plan !== revision ||
          !isDeepStrictEqual(
            asked,
            [...prior.rows, ...prior.refused].toSorted((a, b) => a - b),
          )
        : [...imports.values()].some(
            (other) =>
              other.row.tenant_id === tenant &&
              other.reviews.some((line) => line.operation_id === operation),
          )
    ) {
      return bad;
    }

    const pointers = new Map<number, string | null>();
    let existing: Receipt | undefined;
    let expired = false;

    for (const item of items) {
      const hold = plan.held.find(
        (h) =>
          h.row_number === item.row_number && h.record_id === item.record_id,
      );

      if (!hold) {
        return { data: { outcome: "held_row_not_found" } };
      }

      if (prior) {
        continue;
      }

      const { review } = hold;

      if (hold.state === "reviewed" || isOpen(hold)) {
        if (!review || review.code || review.request.actor !== actor) {
          return { data: { outcome: "already_reviewed" } };
        }

        if (existing && existing !== review.request) {
          return { data: { outcome: "changed_elsewhere" } };
        }

        existing = review.request;
      } else {
        expired ||= hold.state === "expired";
        pointers.set(item.row_number, review?.request.id ?? null);
      }
    }

    if (existing && pointers.size) {
      return { data: { outcome: "changed_elsewhere" } };
    }

    const replay = prior ?? existing;

    if (replay) {
      return answerFor(stored, replay);
    }

    const deadline = endsAt(stored);

    if (expired || Date.now() >= deadline) {
      return { data: { outcome: "review_time_over" } };
    }

    if (!Number.isFinite(deadline)) {
      return { data: { outcome: "changed_elsewhere" } };
    }

    if (probe) {
      return {
        data: {
          outcome: "ready",
          tenant_id: tenant,
          pointers: Object.fromEntries(pointers),
        },
      };
    }

    const assignment = z.guid().parse(args.p_membership_id);
    const reviewer = profile(tenant, assignment, actor);

    if (!reviewer) {
      return denied;
    }

    const prepared = prepareItems(
      stored,
      plan,
      args.p_items,
      rights(assignment).includes("imports.replace_values"),
    );

    if (!prepared) {
      return bad;
    }

    const { accepted, refused } = prepared;

    if (
      prepared.items.some(
        (item) =>
          pointers.get(item.row_number) !== (item.prior_request_id ?? null),
      )
    ) {
      return { data: { outcome: "changed_elsewhere" } };
    }

    if (!accepted.length) {
      return { data: { outcome: "replace_not_held" } };
    }

    const busy = await store.busy(tenant);

    if (Date.now() >= endsAt(stored)) {
      return { data: { outcome: "review_time_over" } };
    }

    if (busy) {
      return { data: { outcome: "other_import_running" } };
    }

    const request: Receipt = {
      id: randomUUID(),
      tenant,
      actor,
      profile: reviewer,
      assignment,
      importId: row.id,
      operation,
      revision: row.revision,
      plan: revision,
      rows: accepted.map((item) => item.row_number),
      refused,
      askedAt: new Date().toISOString(),
    };

    const dispatch = await workflows.create({
      tenantId: tenant,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import_review", id: request.id },
      idempotencyKey: `workflow-chunk/import_review/${request.id}/${revision}/1`,
      context: { planRevision: revision, chunk: 1, actorId: reviewer },
    });

    if (!dispatch) {
      throw new Error("Missing review dispatch");
    }

    receipts.set(request.id, request);

    for (const item of accepted) {
      const hold = plan.held.find((h) => h.row_number === item.row_number);

      if (!hold) {
        throw new Error("Missing held row");
      }

      hold.review = {
        request,
        changes: item.changes,
        emailMatch: item.email_match ?? null,
        householdRows: item.household_rows,
        code: null,
        handedOut: false,
      };
    }

    return answerFor(stored, request, dispatch);
  };

  const status = (stored: Stored, actor: string): Answer => {
    const { row } = stored;

    const request = [...receipts.values()].findLast(
      (q) =>
        q.tenant === row.tenant_id &&
        q.importId === row.id &&
        q.plan === row.plan_revision &&
        q.actor === actor,
    );

    const rows = holdsOf(stored).flatMap(
      ({ row_number: number, record_id, state, review }) => {
        if (!request || review?.request !== request) {
          return [];
        }

        const line = stored.reviews.find(
          (r) =>
            r.plan_revision === request.plan &&
            r.row_number === number &&
            r.operation_id === request.operation &&
            r.decision === "bring_in",
        );

        return state === "reviewed" && !line
          ? []
          : [
              {
                row: number,
                record_id,
                state,
                code: review.code,
                outcome: line?.outcome ?? null,
                reason_code: line?.reason_code ?? null,
                saved_with_kept: line?.saved_with_kept ?? false,
              },
            ];
      },
    );

    return {
      data: {
        outcome: "found",
        tenant_id: row.tenant_id,
        request_id: request?.id ?? null,
        rows,
      },
    };
  };

  const release = (stored: Stored, rows: MemoryHold[], code: string) => {
    const expired = Date.now() >= endsAt(stored);

    for (const hold of rows) {
      if (!hold.review || !isOpen(hold)) {
        throw new Error("The held row is no longer open");
      }

      hold.review.handedOut = false;
      hold.review.code = code;

      if (expired) {
        hold.state = "expired";
      }
    }

    if (expired) {
      stored.row = {
        ...stored.row,
        expired_count: stored.row.expired_count + rows.length,
      };
    }
  };

  const stop = async (
    stored: Stored,
    args: Arguments,
    actor: string,
  ): Promise<Answer> => {
    const { row } = stored;
    const request = receipts.get(z.guid().parse(args.p_request_id));

    if (
      !request ||
      request.tenant !== row.tenant_id ||
      request.actor !== actor ||
      request.importId !== row.id ||
      request.plan !== row.plan_revision
    ) {
      return { data: { outcome: "held_row_not_found" } };
    }

    const released = openRows(stored, request).filter(
      (hold) => !hold.review?.handedOut,
    );

    if (released.length) {
      release(stored, released, "stopped_by_person");

      if (!active(request.tenant)) {
        await store.next(request.tenant);
      }
    }

    return {
      data: {
        outcome: released.length ? "recorded" : "existing",
        tenant_id: request.tenant,
        import: { ...row, revision: request.revision },
      },
    };
  };

  const find = async (dispatch: RequestRow) => {
    const { tenant_id: tenant, subject_id: id, context } = dispatch;
    const request = receipts.get(id);
    const chunk = z.int().positive().safeParse(context.chunk).data;

    if (
      !request ||
      request.tenant !== tenant ||
      chunk === undefined ||
      request.rows[chunk - 1] === undefined ||
      dispatch.subject_type !== "import_review" ||
      dispatch.product_area !== "imports-migration" ||
      dispatch.workflow_name !== "workflows/chunk.requested" ||
      dispatch.idempotency_key !==
        `workflow-chunk/import_review/${id}/${request.plan}/${chunk}` ||
      !isDeepStrictEqual(context, {
        chunk,
        actorId: request.profile,
        planRevision: request.plan,
      })
    ) {
      return null;
    }

    const stored = imports.get(`${tenant}/${request.importId}`);

    if (
      !stored ||
      !stored.row.confirmed_at ||
      stored.row.plan_revision !== request.plan ||
      stored.row.kind !== "people_import"
    ) {
      return null;
    }

    const lease = (await workflows.leases()).find(
      (l) =>
        l.tenant_id === tenant &&
        l.subject_type === "import_review" &&
        l.subject_id === id &&
        l.plan_revision === request.plan &&
        l.chunk_key === chunk,
    );

    return {
      dispatch,
      request,
      stored,
      lease,
      number: request.rows[chunk - 1],
    };
  };

  type Work = NonNullable<Awaited<ReturnType<typeof find>>>;

  const reviewCommitted = async (
    { write, review, reviewId }: ReviewBatch,
    offered: ReviewResult | undefined,
  ) => {
    const { fence, actingPerson, origin } = write;

    const dispatch = (await workflows.requests()).find(
      (d) => d.id === fence.dispatchRequestId,
    );

    const work = dispatch && (await find(dispatch));

    if (!offered || !work) {
      return false;
    }

    const { request, stored, lease, number } = work;

    return (
      request.id === reviewId &&
      request.tenant === actingPerson.tenantId &&
      request.profile === actingPerson.personId &&
      request.importId === origin.importId &&
      request.plan === fence.planRevision &&
      review.tenant_id === request.tenant &&
      review.import_id === request.importId &&
      review.acting_profile_id === request.profile &&
      review.plan_revision === request.plan &&
      review.row.ordinal === number &&
      origin.row === number &&
      offered.row === number &&
      lease?.dispatch_request_id === fence.dispatchRequestId &&
      lease.status === "completed" &&
      lease.chunk_size === 1 &&
      lease.fencing_token === fence.fencingToken &&
      lease.actor_id === request.profile &&
      stored.reviews.some(
        (line) =>
          line.decision === "bring_in" &&
          line.plan_revision === request.plan &&
          line.row_number === number &&
          line.actor_id === request.actor &&
          line.operation_id === request.operation &&
          line.import_revision === request.revision &&
          line.matched_record_id === review.row.record_id &&
          line.outcome === offered.matched &&
          line.changed ===
            (offered.matched === "filled_in" || offered.changed) &&
          line.reason_code ===
            ("reasonCode" in offered ? (offered.reasonCode ?? null) : null) &&
          line.saved_with_kept ===
            (offered.matched === "kept" && offered.savedWithKept) &&
          isDeepStrictEqual(
            line.left_out_fields,
            "leftOut" in offered ? (offered.leftOut ?? null) : null,
          ),
      )
    );
  };

  const read = (
    work: Work,
    hold: MemoryHold,
    refusal: string | null,
    args: Arguments,
  ): Answer => {
    const { stored, request } = work;
    const { review } = hold;
    const plan = stored.plans.get(request.plan);
    const staged = plan?.rows.get(hold.row_number);

    if (!review || !plan) {
      throw new Error("Missing held review plan");
    }

    const file = store.file(stored.row.file_id);

    const metadata = {
      outcome: "found",
      tenant_id: request.tenant,
      import_id: request.importId,
      kind: stored.row.kind,
      acting_profile_id: request.profile,
      profile_id: file?.profile_id,
      profile_version: file?.profile_version,
      refusal,
      replaces: replaces(review.changes),
    };

    if (args.p_fencing_token === null || refusal) {
      return { data: metadata };
    }

    if (!staged || staged.planned !== "held") {
      return { code: "P0002", message: "missing staging" };
    }

    const { clear, fields } = columnPlan(stored, plan);
    const was = review.handedOut;
    review.handedOut ||= args.p_hand_out === true;

    const omitted = sourceFieldsIn(plan.content).some(
      (key) =>
        stored.leftOut.has(key) &&
        staged.content.effects.some((e) => e.field === key),
    );

    return {
      data: z.json().parse({
        ...metadata,
        ...fields,
        was_handed_out: was,
        plan_revision: request.plan,
        confirmed_on: request.askedAt.slice(0, 10),
        review_email_match: review.emailMatch ?? null,
        namespace: store.namespace(stored.row.source_namespace_id ?? ""),
        source_id: omitted ? null : staged.source_id,
        row: {
          ordinal: hold.row_number,
          record_id: hold.record_id,
          record_revision: hold.record_revision,
          fitted_record_ids: null,
          household_rows: review.householdRows,
          ...values(stored, plan, staged, clear),
          ...strippedChanges(stored.leftOut, review.changes),
          changes: review.changes,
        },
      }),
    };
  };

  const settle = async (
    work: Work,
    rows: MemoryHold[],
    hold: MemoryHold,
    refusal: string | null,
    args: Arguments,
  ): Promise<Answer> => {
    const { request, stored, dispatch } = work;
    const { tenant } = request;

    if (
      (args.p_result === null) === (args.p_code === null) ||
      !refusals.nullable().safeParse(args.p_code).success
    ) {
      return bad;
    }

    const code = refusal ?? refusals.nullable().parse(args.p_code);

    const settled = code
      ? undefined
      : lineFor(stored, hold, request, args.p_result);

    if (!code && !settled) {
      return bad;
    }

    if (settled && store.effectsFail()) {
      return { code: "XX000", message: "effects" };
    }

    const affected = code && releaseAll.has(code) ? rows : [hold];
    const released = code ? affected : [];
    const more = rows.length > (settled ? 1 : released.length);

    const completion = await workflows.rpc("complete_workflow_chunk", {
      p_expected_tenant_id: tenant,
      p_dispatch_request_id: dispatch.id,
      p_fencing_token: args.p_fencing_token,
      p_result: { reviewed: settled ? 1 : 0, released: released.length },
      p_has_next: more,
    });

    if ("code" in completion) {
      return completion;
    }

    if (settled) {
      recordLine(stored, hold, settled.line);
      stored.captured.push(settled.captured);
    } else if (code) {
      release(stored, released, code);
    }

    if (!more) {
      await store.next(tenant);
    }

    return {
      data: {
        outcome: "recorded",
        tenant_id: tenant,
        completion: completion.data,
        code,
      },
    };
  };

  const giveUp = async (
    { dispatch, stored, request, lease }: Work,
    rows: MemoryHold[],
    token: Json | undefined,
    scan: boolean,
  ): Promise<Answer> => {
    const { tenant } = request;

    const unchanged = {
      data: {
        outcome: scan ? "nothing_to_request" : "unchanged",
        tenant_id: tenant,
      },
    };

    if (
      dispatch.status === "processing" ||
      lease?.status === "completed" ||
      (lease && lease.dispatch_request_id !== dispatch.id) ||
      (token === null
        ? lease &&
          (dispatch.status !== "dead_letter" ||
            Date.parse(lease.lease_expires_at ?? "") > Date.now())
        : lease?.fencing_token !== token)
    ) {
      return unchanged;
    }

    if (["pending", "failed"].includes(dispatch.status)) {
      await workflows.setRequest(dispatch.id, { status: "dispatched" });
    }

    await workflows.rpc("claim_workflow_chunk", {
      p_expected_tenant_id: tenant,
      p_dispatch_request_id: dispatch.id,
      p_lease_seconds: null,
      p_held_token: token,
      p_stop: true,
    });

    release(stored, rows, "repeated_failure");
    const next = await store.next(tenant);
    const failure = { import_id: request.importId, code: "repeated_failure" };

    return {
      data: z.json().parse({
        tenant_id: tenant,
        failure,
        ...(scan
          ? {
              outcome: next ? "requested" : "nothing_to_request",
              ...(next && { request: next }),
            }
          : { outcome: "given_up", next_id: next?.id ?? null }),
      }),
    };
  };

  const worker = async (name: string, args: Arguments): Promise<Answer> => {
    const dispatch = (await workflows.requests()).find(
      (d) =>
        d.id === args.p_dispatch_request_id &&
        d.tenant_id === args.p_expected_tenant_id,
    );

    if (!dispatch) {
      return { data: { outcome: "unknown_anchor" } };
    }

    const tenant = dispatch.tenant_id;
    const scan = name === "request_waiting_import";
    const givingUp = name === "give_up_held_review" || scan;
    const reading = name === "read_held_review";
    const needsLease = !givingUp && (!reading || args.p_fencing_token !== null);

    if (
      reading &&
      (!z.boolean().safeParse(args.p_hand_out).success ||
        (args.p_hand_out === true && !needsLease))
    ) {
      return bad;
    }

    const work = await find(dispatch);
    const unchanged = scan ? "nothing_to_request" : "unchanged";

    const ended = (outcome: string): Answer => ({
      data: {
        tenant_id: tenant,
        import_id: work?.request.importId ?? null,
        outcome: givingUp ? unchanged : outcome,
      },
    });

    if (!work || (scan && dispatch.status !== "dead_letter")) {
      return ended("not_found");
    }

    const { request, stored, lease } = work;

    const live = () =>
      lease?.dispatch_request_id === dispatch.id &&
      lease.fencing_token === args.p_fencing_token &&
      lease.chunk_size === 1 &&
      lease.status === "leased" &&
      Date.parse(lease.lease_expires_at ?? "") > Date.now();

    if (needsLease && !live()) {
      return LEASE_LOST;
    }

    if (
      lease?.status === "completed" &&
      lease.dispatch_request_id === dispatch.id
    ) {
      return ended("completed");
    }

    const rows = openRows(stored, request);
    const [hold] = rows;

    if (
      !hold?.review ||
      hold.row_number !== work.number ||
      (dispatch.status === "dead_letter" && !givingUp)
    ) {
      return ended("ended");
    }

    if (givingUp) {
      return await giveUp(work, rows, scan ? null : args.p_held_token, scan);
    }

    const grants = rights(request.assignment);
    let refusal: string | null = null;

    if (
      profile(tenant, request.assignment, request.actor) !== request.profile ||
      !hasManage(grants)
    ) {
      refusal = "authority_lost";
    } else if (!(await store.isOn(tenant, stored.row.kind))) {
      refusal = "not_switched_on";
    } else if (
      replaces(hold.review.changes) &&
      !grants.includes("imports.replace_values")
    ) {
      refusal = "replace_not_held";
    }

    if (needsLease && !live()) {
      return LEASE_LOST;
    }

    return reading
      ? read(work, hold, refusal, args)
      : await settle(work, rows, hold, refusal, args);
  };

  return {
    active,
    forOperation,
    bringIn,
    status,
    stop,
    reviewCommitted,
    worker,
    receipts,
  };
}
