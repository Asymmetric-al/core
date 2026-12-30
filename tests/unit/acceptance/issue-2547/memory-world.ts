import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { z } from "zod";

import { WORKFLOW_CHUNK_EVENT } from "../../../../packages/api/src/workflows/events";
import { LEASE_LOST, SUBJECT_TYPE, requestRowSchema } from "./harness";
import type { Answer, LeaseRow, RequestRow, World } from "./harness";

type Mutable<Row> = { -readonly [Key in keyof Row]: Row[Key] };

const anchorSchema = z.looseObject({
  p_expected_tenant_id: z.string(),
  p_dispatch_request_id: z.string(),
});

const claimSchema = anchorSchema.extend({
  p_lease_seconds: z.int().min(1).max(86_400).nullable(),
  p_held_token: z.int().nullish(),
  p_recovery_limit: z.int().min(1).nullish(),
  p_chunk_size: z.int().min(1).nullish(),
  p_stop: z.boolean().nullish(),
});

const renewSchema = anchorSchema.extend({
  p_fencing_token: z.int(),
  p_lease_seconds: z.int().min(1).max(86_400),
});

const pauseSchema = anchorSchema.extend({
  p_held_token: z.int().nullable(),
  p_pause_seconds: z.int().min(1).max(86_400),
});

const completeSchema = anchorSchema.extend({
  p_fencing_token: z.int(),
  p_result: z.record(z.string(), z.json()),
  p_has_next: z.boolean(),
});

const outcomeSchema = z.looseObject({
  p_request_id: z.string(),
  p_dispatched: z.boolean(),
  p_event_ids: z.array(z.string()).nullable(),
  p_error_code: z.string().nullable(),
  p_error_message: z.string().nullable(),
  p_retry_backoff_seconds: z.int().nullable(),
  p_attempt_already_counted: z.boolean(),
});

const placeSchema = z.object({
  planRevision: z.int(),
  chunk: z.int(),
  actorId: z.string().optional(),
});

const HAND_OVER_SECONDS = 300;

const NOT_A_CHUNK_REQUEST = {
  code: "42501",
  message: "tenant_guard: chunk request not found in entered tenant",
};

const after = (seconds: number) =>
  new Date(Date.now() + seconds * 1000).toISOString();

const isLive = (lease: LeaseRow) =>
  lease.lease_expires_at !== null &&
  Date.parse(lease.lease_expires_at) > Date.now();

const textColumn = (row: RequestRow, column: string) =>
  z.string().safeParse(z.record(z.string(), z.unknown()).parse(row)[column])
    .data ?? "";

function matches(row: RequestRow, column: string, filter: string): boolean {
  const [operator, ...rest] = filter.split(".");
  const wanted = rest.join(".");
  const value = textColumn(row, column);

  if (operator === "eq") {
    return value === wanted;
  }

  if (operator === "in") {
    return wanted.slice(1, -1).split(",").includes(value);
  }

  if (operator === "lte") {
    return value !== "" && Date.parse(value) <= Date.parse(wanted);
  }

  if (filter === "not.is.null") {
    return value !== "";
  }

  throw new Error(`Unexpected filter ${column}=${filter}`);
}

function select(rows: readonly RequestRow[], query: URLSearchParams) {
  const orders = (query.get("order") ?? "")
    .split(",")
    .filter((part) => part !== "")
    .map((part) => part.split("."));

  return rows
    .filter((row) =>
      [...query].every(
        ([column, filter]) =>
          ["select", "order", "limit"].includes(column) ||
          matches(row, column, filter),
      ),
    )
    .toSorted((first, second) => {
      for (const [column = "", direction] of orders) {
        const compared = textColumn(first, column).localeCompare(
          textColumn(second, column),
        );

        if (compared !== 0) {
          return direction === "desc" ? -compared : compared;
        }
      }

      return 0;
    })
    .slice(0, Number(query.get("limit") ?? rows.length));
}

export function memoryWorld(
  A: string = randomUUID(),
  B: string = randomUUID(),
): World {
  const requests: Mutable<RequestRow>[] = [];
  const leases: Mutable<LeaseRow>[] = [];

  const keyOf = (row: RequestRow, step = 0) => {
    const { planRevision, chunk } = placeSchema.parse(row.context);

    return `${row.subject_type}/${row.subject_id}/${planRevision}/${chunk + step}`;
  };

  const add = (row: Partial<RequestRow>) => {
    const now = new Date().toISOString();

    const added = requestRowSchema.parse({
      id: randomUUID(),
      product_area: "fixtures",
      workflow_name: WORKFLOW_CHUNK_EVENT,
      subject_type: SUBJECT_TYPE,
      schema_version: 1,
      status: "pending",
      dispatch_attempts: 0,
      next_attempt_at: now,
      last_error_code: null,
      last_error_message: null,
      event_ids: [],
      dispatched_at: null,
      dead_letter_at: null,
      created_at: now,
      updated_at: now,
      lease_expires_at: after(HAND_OVER_SECONDS),
      ...row,
    });

    requests.push(added);

    return added;
  };

  const anchor = (
    tenantId: string,
    id: string,
  ):
    | { refusal: Answer }
    | {
        request: Mutable<RequestRow>;
        lease: Mutable<LeaseRow> | undefined;
      } => {
    const request = requests.find(
      (row) => row.tenant_id === tenantId && row.id === id,
    );

    if (!request) {
      return { refusal: { data: { outcome: "unknown_anchor" } } };
    }

    if (request.workflow_name !== WORKFLOW_CHUNK_EVENT) {
      return { refusal: NOT_A_CHUNK_REQUEST };
    }

    return {
      request,
      lease: leases.find(
        (row) =>
          row.tenant_id === tenantId && row.idempotency_key === keyOf(request),
      ),
    };
  };

  const byKey = (tenantId: string, idempotencyKey: string) =>
    requests.find(
      (row) =>
        row.tenant_id === tenantId && row.idempotency_key === idempotencyKey,
    );

  const finished = (
    outcome: string,
    request: RequestRow,
    lease: LeaseRow,
    next = byKey(request.tenant_id, `workflow-chunk/${keyOf(request, 1)}`),
  ): Answer => ({
    data: structuredClone({
      outcome,
      tenant_id: request.tenant_id,
      result: lease.result,
      next_request: next ?? null,
    }),
  });

  const queueNext = (request: RequestRow, idempotencyKey: string) => {
    const { chunk, ...rest } = placeSchema.parse(request.context);

    return (
      byKey(request.tenant_id, idempotencyKey) ??
      add({
        tenant_id: request.tenant_id,
        product_area: request.product_area,
        workflow_name: request.workflow_name,
        subject_type: request.subject_type,
        subject_id: request.subject_id,
        idempotency_key: idempotencyKey,
        context: { ...rest, chunk: chunk + 1 },
      })
    );
  };

  const nextForResume = (request: RequestRow) => {
    const next = byKey(
      request.tenant_id,
      `workflow-chunk/${keyOf(request, 1)}`,
    );

    const { actorId } = placeSchema.parse(request.context);

    const [suffix, ...more] = request.idempotency_key
      .replace(`workflow-chunk/${keyOf(request)}/`, "")
      .split("/");

    const isResume =
      request.status !== "dead_letter" &&
      actorId !== undefined &&
      more.length === 0 &&
      z.guid().safeParse(suffix).success;

    return next &&
      isResume &&
      (next.lease_expires_at === null ||
        next.status === "dead_letter" ||
        placeSchema.parse(next.context).actorId !== actorId)
      ? queueNext(request, `${next.idempotency_key}/${request.id}`)
      : next;
  };

  const claim = (args: JsonObject): Answer => {
    const input = claimSchema.parse(args);

    const found = anchor(
      input.p_expected_tenant_id,
      input.p_dispatch_request_id,
    );

    if ("refusal" in found) {
      return found.refusal;
    }

    const { request, lease } = found;

    const heldElsewhere =
      lease !== undefined &&
      isLive(lease) &&
      input.p_held_token !== lease.fencing_token;

    if (input.p_stop) {
      if (!heldElsewhere && lease && isLive(lease)) {
        lease.lease_expires_at = after(0);
      }

      if (!heldElsewhere || lease.dispatch_request_id !== request.id) {
        request.lease_expires_at = null;
      }

      return { data: { outcome: "stopped", tenant_id: request.tenant_id } };
    }

    const leaseSeconds = z.number().parse(input.p_lease_seconds);

    if (lease?.status === "completed") {
      request.lease_expires_at = null;

      return finished("completed", request, lease, nextForResume(request));
    }

    const abandoned = {
      data: { outcome: "abandoned", tenant_id: request.tenant_id },
    };

    if (request.status === "dead_letter") {
      request.lease_expires_at = null;

      return abandoned;
    }

    const recoveryLimit = input.p_recovery_limit ?? undefined;

    if (heldElsewhere) {
      if (recoveryLimit !== undefined) {
        request.lease_expires_at = lease.lease_expires_at;
      }

      return {
        data: {
          outcome: "not_acquired",
          tenant_id: request.tenant_id,
          retry_after_seconds: Math.ceil(
            (Date.parse(lease.lease_expires_at ?? "") - Date.now()) / 1000,
          ),
        },
      };
    }

    if (recoveryLimit !== undefined) {
      if (request.dispatch_attempts >= recoveryLimit) {
        Object.assign(request, {
          status: "dead_letter",
          dead_letter_at: after(0),
          last_error_code: "workflow_chunk_abandoned",
          last_error_message: null,
          lease_expires_at: null,
        });

        return abandoned;
      }

      request.dispatch_attempts += 1;
    }

    const place = placeSchema.parse(request.context);

    const held: Mutable<LeaseRow> = lease ?? {
      tenant_id: request.tenant_id,
      subject_type: request.subject_type,
      subject_id: request.subject_id,
      plan_revision: place.planRevision,
      chunk_key: place.chunk,
      idempotency_key: keyOf(request),
      dispatch_request_id: request.id,
      fencing_token: 0,
      chunk_size: null,
      status: "leased",
      lease_expires_at: null,
      result: null,
      actor_id: null,
    };

    if (!lease) {
      leases.push(held);
    }

    const sized = leases.find(
      (row) =>
        row.tenant_id === held.tenant_id &&
        row.subject_type === held.subject_type &&
        row.subject_id === held.subject_id &&
        row.plan_revision === held.plan_revision &&
        (row.chunk_size ?? 0) > 0,
    );

    held.chunk_size = sized?.chunk_size ?? input.p_chunk_size ?? null;
    held.dispatch_request_id = request.id;
    held.fencing_token += 1;
    held.lease_expires_at = after(leaseSeconds);
    request.lease_expires_at = held.lease_expires_at;

    return {
      data: {
        outcome: "claimed",
        tenant_id: request.tenant_id,
        fencing_token: held.fencing_token,
        chunk_size: held.chunk_size,
        lease_expires_at: held.lease_expires_at,
      },
    };
  };

  const pause = (args: JsonObject): Answer => {
    const input = pauseSchema.parse(args);

    const found = anchor(
      input.p_expected_tenant_id,
      input.p_dispatch_request_id,
    );

    if ("refusal" in found) {
      return found.refusal;
    }

    const { request, lease } = found;

    const heldElsewhere =
      lease !== undefined &&
      isLive(lease) &&
      lease.fencing_token !== input.p_held_token;

    if (
      request.status !== "dead_letter" &&
      lease?.status !== "completed" &&
      !heldElsewhere
    ) {
      if (lease && isLive(lease)) {
        lease.lease_expires_at = after(0);
      }

      if (request.lease_expires_at !== null) {
        request.lease_expires_at = after(input.p_pause_seconds);
        request.dispatch_attempts = Math.max(request.dispatch_attempts - 1, 0);
      }
    }

    return { data: { outcome: "paused", tenant_id: request.tenant_id } };
  };

  const renew = (args: JsonObject): Answer => {
    const input = renewSchema.parse(args);

    const found = anchor(
      input.p_expected_tenant_id,
      input.p_dispatch_request_id,
    );

    if ("refusal" in found) {
      return found.refusal;
    }

    const { request, lease } = found;

    if (
      lease?.status !== "leased" ||
      !isLive(lease) ||
      lease.fencing_token !== input.p_fencing_token
    ) {
      return LEASE_LOST;
    }

    const wanted = after(input.p_lease_seconds);

    if (Date.parse(wanted) > Date.parse(lease.lease_expires_at ?? "")) {
      lease.lease_expires_at = wanted;
      request.lease_expires_at = wanted;
    }

    return {
      data: {
        outcome: "renewed",
        tenant_id: request.tenant_id,
        lease_expires_at: lease.lease_expires_at,
      },
    };
  };

  const complete = (args: JsonObject): Answer => {
    const input = completeSchema.parse(args);

    const found = anchor(
      input.p_expected_tenant_id,
      input.p_dispatch_request_id,
    );

    if ("refusal" in found) {
      return found.refusal;
    }

    const { request, lease } = found;

    if (
      lease?.status === "completed" &&
      lease.fencing_token === input.p_fencing_token
    ) {
      request.lease_expires_at = null;

      return finished("replayed", request, lease);
    }

    if (
      !lease ||
      !isLive(lease) ||
      lease.dispatch_request_id !== request.id ||
      lease.fencing_token !== input.p_fencing_token
    ) {
      return LEASE_LOST;
    }

    Object.assign(lease, {
      status: "completed",
      lease_expires_at: null,
      result: structuredClone(input.p_result),
      actor_id: placeSchema.parse(request.context).actorId ?? null,
    });
    request.lease_expires_at = null;

    if (input.p_has_next) {
      queueNext(request, `workflow-chunk/${keyOf(request, 1)}`);
    }

    return finished("completed", request, lease);
  };

  const recordOutcome = (args: JsonObject): Answer => {
    const input = outcomeSchema.parse(args);
    const request = requests.find((row) => row.id === input.p_request_id);

    if (!request) {
      return { data: { outcome: "unknown_anchor" } };
    }

    const open =
      request.status === "pending" ||
      request.status === "failed" ||
      (input.p_dispatched && request.status === "dead_letter");

    if (open) {
      const now = after(0);

      Object.assign(request, {
        status: input.p_dispatched ? "dispatched" : "failed",
        dispatch_attempts:
          request.dispatch_attempts + (input.p_attempt_already_counted ? 0 : 1),
        next_attempt_at: input.p_dispatched
          ? request.next_attempt_at
          : after(input.p_retry_backoff_seconds ?? 0),
        event_ids: input.p_event_ids ?? [],
        last_error_code: input.p_error_code,
        last_error_message: input.p_error_message,
        dispatched_at: input.p_dispatched ? now : request.dispatched_at,
        dead_letter_at: input.p_dispatched ? null : request.dead_letter_at,
      });
    }

    return {
      data: {
        outcome: open ? "recorded" : "unchanged",
        request: structuredClone(request),
        tenant_id: request.tenant_id,
      },
    };
  };

  const commands = new Map([
    ["claim_workflow_chunk", claim],
    ["pause_workflow_chunk", pause],
    ["renew_workflow_chunk", renew],
    ["complete_workflow_chunk", complete],
    ["record_workflow_dispatch_outcome", recordOutcome],
  ]);

  return {
    A,
    B,
    rpc: async (name, args) => {
      const command = commands.get(name);

      if (command === undefined) {
        throw new Error(`Unexpected command ${name}`);
      }

      return await Promise.resolve(command(args));
    },
    create: async (input) =>
      await Promise.resolve(
        requests.some(
          (row) =>
            row.tenant_id === input.tenantId &&
            row.idempotency_key === input.idempotencyKey,
        )
          ? undefined
          : structuredClone(
              add({
                tenant_id: input.tenantId,
                product_area: input.productArea,
                workflow_name: input.workflowName,
                subject_type: input.subject.type,
                subject_id: input.subject.id,
                idempotency_key: input.idempotencyKey,
                context: input.context ?? {},
              }),
            ),
      ),
    requests: async () => await Promise.resolve(structuredClone(requests)),
    leases: async () => await Promise.resolve(structuredClone(leases)),
    read: async (query) =>
      await Promise.resolve(structuredClone(select(requests, query))),
    setDeadline: async (requestId, secondsAgo) => {
      for (const row of requests) {
        if (row.id === requestId) {
          row.lease_expires_at = after(-secondsAgo);
        }
      }

      await Promise.resolve();
    },
    setRequest: async (requestId, change) => {
      Object.assign(requests.find(({ id }) => id === requestId) ?? {}, change);
      await Promise.resolve();
    },
    expireLeases: async () => {
      for (const row of [...leases, ...requests]) {
        if (row.lease_expires_at !== null) {
          row.lease_expires_at = after(-1);
        }
      }

      await Promise.resolve();
    },
  };
}
