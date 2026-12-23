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
  p_lease_seconds: z.int().min(1).max(86_400),
  p_held_token: z.int().nullish(),
  p_recovery_limit: z.int().min(1).nullish(),
});

const renewSchema = anchorSchema.extend({
  p_fencing_token: z.int(),
  p_lease_seconds: z.int().min(1).max(86_400),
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
});

const placeSchema = z.object({ planRevision: z.int(), chunk: z.int() });

const after = (seconds: number) =>
  new Date(Date.now() + seconds * 1000).toISOString();

const isLive = (lease: LeaseRow) =>
  lease.lease_expires_at !== null &&
  Date.parse(lease.lease_expires_at) > Date.now();

export function memoryWorld(): World {
  const A = randomUUID();
  const B = randomUUID();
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
      lease_expires_at: null,
      ...row,
    });

    requests.push(added);

    return added;
  };

  const anchor = (tenantId: string, id: string) => {
    const request = requests.find(
      (row) => row.tenant_id === tenantId && row.id === id,
    );

    return (
      request && {
        request,
        lease: leases.find(
          (row) =>
            row.tenant_id === tenantId &&
            row.idempotency_key === keyOf(request),
        ),
      }
    );
  };

  const finished = (
    outcome: string,
    request: RequestRow,
    lease: LeaseRow,
  ): Answer => ({
    data: structuredClone({
      outcome,
      tenant_id: request.tenant_id,
      result: lease.result,
      next_request:
        requests.find(
          (row) =>
            row.tenant_id === request.tenant_id &&
            row.idempotency_key === `workflow-chunk/${keyOf(request, 1)}`,
        ) ?? null,
    }),
  });

  const claim = (args: JsonObject): Answer => {
    const input = claimSchema.parse(args);

    const found = anchor(
      input.p_expected_tenant_id,
      input.p_dispatch_request_id,
    );

    if (!found) {
      return { data: { outcome: "unknown_anchor" } };
    }

    const { request, lease } = found;

    if (lease?.status === "completed") {
      request.lease_expires_at = null;

      return finished("completed", request, lease);
    }

    if (lease && isLive(lease) && input.p_held_token !== lease.fencing_token) {
      if (lease.dispatch_request_id !== request.id) {
        request.lease_expires_at = null;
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

    const recoveryLimit = z.number().safeParse(input.p_recovery_limit).data;

    if (recoveryLimit !== undefined) {
      if (request.dispatch_attempts >= recoveryLimit) {
        Object.assign(request, {
          status: "dead_letter",
          dead_letter_at: after(0),
          last_error_code: "workflow_chunk_abandoned",
          lease_expires_at: null,
        });

        return { data: { outcome: "abandoned", tenant_id: request.tenant_id } };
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
      status: "leased",
      lease_expires_at: null,
      result: null,
    };

    if (!lease) {
      leases.push(held);
    }

    held.dispatch_request_id = request.id;
    held.fencing_token += 1;
    held.lease_expires_at = after(input.p_lease_seconds);
    request.lease_expires_at = held.lease_expires_at;

    return {
      data: {
        outcome: "claimed",
        tenant_id: request.tenant_id,
        fencing_token: held.fencing_token,
        lease_expires_at: held.lease_expires_at,
      },
    };
  };

  const renew = (args: JsonObject): Answer => {
    const input = renewSchema.parse(args);

    const found = anchor(
      input.p_expected_tenant_id,
      input.p_dispatch_request_id,
    );

    if (!found) {
      return { data: { outcome: "unknown_anchor" } };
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

    if (!found) {
      return { data: { outcome: "unknown_anchor" } };
    }

    const { request, lease } = found;

    if (lease?.status === "completed") {
      return finished("replayed", request, lease);
    }

    if (
      !lease ||
      !isLive(lease) ||
      lease.fencing_token !== input.p_fencing_token
    ) {
      return LEASE_LOST;
    }

    Object.assign(lease, {
      status: "completed",
      lease_expires_at: null,
      result: structuredClone(input.p_result),
    });
    request.lease_expires_at = null;
    const next = `workflow-chunk/${keyOf(request, 1)}`;

    if (
      input.p_has_next &&
      !requests.some(
        (row) =>
          row.tenant_id === request.tenant_id && row.idempotency_key === next,
      )
    ) {
      const { planRevision, chunk } = placeSchema.parse(request.context);

      add({
        tenant_id: request.tenant_id,
        subject_id: request.subject_id,
        idempotency_key: next,
        context: { planRevision, chunk: chunk + 1 },
      });
    }

    return finished("completed", request, lease);
  };

  const recordOutcome = (args: JsonObject): Answer => {
    const input = outcomeSchema.parse(args);
    const request = requests.find((row) => row.id === input.p_request_id);

    if (!request) {
      return { data: { outcome: "unknown_anchor" } };
    }

    const open = request.status === "pending" || request.status === "failed";

    if (open) {
      Object.assign(request, {
        status: input.p_dispatched ? "dispatched" : "failed",
        dispatch_attempts: request.dispatch_attempts + 1,
        event_ids: input.p_event_ids ?? [],
        last_error_code: input.p_error_code,
        last_error_message: input.p_error_message,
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
    start: async ({ tenantId, subjectId, chunk = 1, planRevision = 1 }) =>
      await Promise.resolve(
        add({
          tenant_id: tenantId,
          subject_id: subjectId,
          idempotency_key: `fixture/${randomUUID()}`,
          context: { planRevision, chunk },
        }).id,
      ),
    requests: async () => await Promise.resolve(structuredClone(requests)),
    leases: async () => await Promise.resolve(structuredClone(leases)),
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
