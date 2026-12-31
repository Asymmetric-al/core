import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { JsonObject } from "@asym/database/types";
import { z } from "zod";

import { reviewOwner } from "./review-owner";
import { createDataToolsAccess } from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import type { SharedAddress } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import {
  createHeldReviewJob,
  stillMatches,
} from "../../../../packages/api/src/admin/imports-migration/held-review-job";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { chunkDispatchRequest } from "../../../../packages/api/src/workflows/chunk-job";
import { recordedTelemetry } from "../issue-2545/harness";
import {
  dataOf,
  deliver,
  LEASE_LOST,
  outbox,
  send,
} from "../issue-2547/harness";
import type { World } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import { stage, turnOn } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { knownPeople } from "../issue-2568/known-people";
import { boundSources } from "../issue-2569/people";
import { routesWith } from "../issue-2589/owners";

export async function reviewJobWorld() {
  const world = memoryWorld();
  const { work, A: tenantId } = world;
  await turnOn(world);
  const bindings = boundSources();
  const s = stage(world, [], bindings);
  const people = knownPeople(s);
  const target = people.know("North");
  const reviewer = identifier(randomUUID());
  const manage = s.permissions.grantLevel(reviewer, "manage", { tenantId });
  const importId = identifier(randomUUID());
  const reviewId = randomUUID();
  const operation = randomUUID();
  const planRevision = 3;
  const box = outbox();
  const reports = recordedTelemetry();
  const subject = { type: "import_review", id: reviewId };

  const request = await work.create(
    chunkDispatchRequest({
      tenantId,
      actorId: reviewer,
      productArea: "imports-migration",
      subject,
      planRevision,
    }),
  );

  if (!request) {
    throw new Error("Review request missing");
  }

  const row = {
    ordinal: 7,
    record_id: target,
    record_revision: "r1",
    fitted_record_ids: null,
    household_rows: 0,
    effects: [{ field: "first_name", value: "North" }],
    changes: [] as JsonObject[],
    has_source_id: false,
    withheld: [] as string[],
    withheld_changes: [] as string[],
    withheld_replacements: [] as string[],
    withheld_restrictions: [] as string[],
    address_from_service: false,
  };

  const metadata = {
    outcome: "found",
    tenant_id: tenantId,
    import_id: importId,
    kind: "people_import",
    acting_profile_id: reviewer,
    profile_id: "staff-import",
    profile_version: "4",
    replaces: false,
    refusal: null as string | null,
  };

  const payload = {
    plan_revision: planRevision,
    confirmed_on: "2027-03-04",
    use: {
      fields: (
        await s.owners.peopleFields({
          tenantId: identifier(tenantId),
          personId: reviewer,
        })
      ).fields.map(({ key, kind, partOf }) => ({
        key,
        kind,
        ...(partOf && { partOf }),
      })),
      fromAddressService: false,
      replace: [] as string[],
    },
    required_fields: ["first_name"],
    left_out_fields: [] as string[],
    review_email_match: null as JsonObject | null,
    namespace: null as JsonObject | null,
    source_id: null as string | null,
    row,
  };

  const state = {
    paused: false,
    isCorrectable: true,
    handedOut: false,
    more: false,
    ended: false,
    onRead: (_handOut: boolean): void => undefined,
    beforeSettle: async () => await Promise.resolve(),
    afterSettle: async () => await Promise.resolve(),
    release: null as string | null,
    address: undefined as SharedAddress | undefined,
    probeFails: false,
  };

  const lines: JsonObject[] = [];
  const settlements: JsonObject[] = [];
  const giveUps: JsonObject[] = [];
  const reads: JsonObject[] = [];

  const leaseOf = async () =>
    (await work.leases()).find(
      (item) => item.dispatch_request_id === request.id,
    );

  const workflow: World = {
    ...work,
    rpc: async (name, args) => {
      if (
        ![
          "read_held_review",
          "settle_held_review",
          "give_up_held_review",
        ].includes(name)
      ) {
        return await work.rpc(name, args);
      }

      if (
        args.p_expected_tenant_id !== tenantId ||
        args.p_dispatch_request_id !== request.id
      ) {
        return { data: { outcome: "unknown_anchor" } };
      }

      const lease = await leaseOf();

      if (name === "give_up_held_review") {
        giveUps.push(args);

        return {
          data:
            lease?.status === "completed" ||
            args.p_held_token !== (lease?.fencing_token ?? null)
              ? { outcome: "unchanged", tenant_id: tenantId }
              : {
                  outcome: "given_up",
                  tenant_id: tenantId,
                  failure: { import_id: importId, code: "repeated_failure" },
                },
        };
      }

      if (
        args.p_fencing_token !== null &&
        (lease?.status !== "leased" ||
          lease.fencing_token !== args.p_fencing_token ||
          Date.parse(lease.lease_expires_at ?? "") <= Date.now())
      ) {
        return LEASE_LOST;
      }

      if (name === "read_held_review") {
        reads.push(args);

        if (lease?.status === "completed" || state.ended) {
          return {
            data: {
              outcome: lease?.status === "completed" ? "completed" : "ended",
              tenant_id: tenantId,
              import_id: importId,
            },
          };
        }

        state.onRead(args.p_hand_out === true);

        if (args.p_fencing_token === null || metadata.refusal) {
          return { data: metadata };
        }

        const was = state.handedOut;
        state.handedOut ||= args.p_hand_out === true;

        return { data: { ...metadata, ...payload, was_handed_out: was } };
      }

      settlements.push(args);
      await state.beforeSettle();
      const code = state.release ?? args.p_code;

      const result =
        code === null
          ? z.record(z.string(), z.json()).parse(args.p_result)
          : undefined;

      if (result && (!state.handedOut || result.row_number !== row.ordinal)) {
        throw new Error("No matching hand-out");
      }

      const complete = await work.rpc("complete_workflow_chunk", {
        p_expected_tenant_id: tenantId,
        p_dispatch_request_id: request.id,
        p_fencing_token: args.p_fencing_token,
        p_result: { reviewed: result ? 1 : 0, released: result ? 0 : 1 },
        p_has_next: state.more,
      });

      if ("code" in complete) {
        return complete;
      }

      if (result) {
        lines.push({
          operation,
          importId,
          planRevision,
          reviewer,
          target,
          ...result,
        });
      }

      await state.afterSettle();

      return {
        data: {
          outcome: "recorded",
          tenant_id: tenantId,
          completion: dataOf(complete),
          code,
        },
      };
    },
  };

  await send(workflow, box, request.id);
  const event = box.events.shift();

  if (!event) {
    throw new Error("No review event");
  }

  const rights = createDataToolsAccess(s.permissions.ports);

  const owner = reviewOwner(s, {
    bindings: bindings.owners,
    guard: async ({ write, reviewId: id, review }) => {
      const lease = await leaseOf();

      if (
        !state.handedOut ||
        id !== reviewId ||
        lease?.status !== "leased" ||
        lease.tenant_id !== tenantId ||
        lease.subject_id !== reviewId ||
        lease.chunk_size !== 1 ||
        lease.fencing_token !== write.fence.fencingToken ||
        request.id !== write.fence.dispatchRequestId ||
        write.origin.importId !== importId ||
        write.origin.row !== row.ordinal ||
        write.fence.planRevision !== planRevision ||
        write.actingPerson.personId !== reviewer ||
        write.actingPerson.tenantId !== tenantId ||
        review.row.record_id !== target ||
        review.row.record_revision !== row.record_revision ||
        Date.parse(lease.lease_expires_at ?? "") <= Date.now()
      ) {
        throw new Error("Review fence mismatch");
      }

      if (state.paused) {
        return "paused";
      }

      const decision = await rights.decideManage(write.actingPerson);

      if (!decision.allowed) {
        return decision.reason === "not_held" ? "authority_lost" : "paused";
      }

      if (metadata.replaces) {
        const replace = await rights.decide(write.actingPerson, {
          key: "imports.replace_values",
        });

        if (!replace.allowed) {
          return replace.reason === "not_held" ? "replace_not_held" : "paused";
        }
      }

      if (s.answers.sight?.(target, reviewer).sight !== "seen") {
        return "person_unavailable";
      }

      const matches = await stillMatches(s.owners, write.actingPerson, review);

      if (!matches || s.crm.gone.has(target)) {
        return "held_row_cannot_be_used";
      }

      return row.effects.some(
        ({ field, value }) =>
          value.trim() !== "" && s.answers.mayEdit?.(field, reviewer) === false,
      )
        ? "held_row_has_closed_column"
        : undefined;
    },
    committed: async ({ write, reviewId: id }, offered) => {
      if (state.probeFails) {
        throw new Error("Result not known yet");
      }

      const lease = await leaseOf();

      return (
        !!offered &&
        lease?.status === "completed" &&
        lease.fencing_token === write.fence.fencingToken &&
        lease.tenant_id === tenantId &&
        lease.subject_id === id &&
        lease.chunk_key === 1 &&
        lease.plan_revision === planRevision &&
        lease.dispatch_request_id === write.fence.dispatchRequestId &&
        lines.some(
          (line) =>
            line.operation === operation &&
            line.importId === importId &&
            line.reviewer === reviewer &&
            line.target === target &&
            line.planRevision === planRevision &&
            line.row_number === offered.row &&
            line.outcome === offered.matched &&
            line.changed === offered.changed &&
            line.reason_code ===
              ("reasonCode" in offered ? (offered.reasonCode ?? null) : null) &&
            line.saved_with_kept ===
              (offered.matched === "kept"
                ? offered.savedWithKept
                : undefined) &&
            isDeepStrictEqual(
              line.left_out_fields,
              "leftOut" in offered ? offered.leftOut : undefined,
            ),
        )
      );
    },
    address: () => state.address,
  });

  const job = createHeldReviewJob({
    owners: owner.owners,
    sources: bindings.sources,
    access: s.permissions.ports,
    registry: {
      ...REGISTRY,
      families: routesWith({
        people: {
          works: async () => await Promise.resolve(state.isCorrectable),
        },
      }),
    },
    telemetry: reports.ports,
    switchPause: async () => await Promise.resolve(state.paused),
  });

  return {
    ...s,
    workflow,
    owner,
    bindings,
    box,
    reports,
    request,
    event,
    tenantId,
    reviewer,
    reviewId,
    manage,
    operation,
    importId,
    planRevision,
    target,
    metadata,
    payload,
    row,
    lines,
    reads,
    settlements,
    giveUps,
    state,
    job,
    leaseOf,
    run: async (attempt = 0) =>
      await deliver(workflow, job, box, event, attempt),
  };
}
