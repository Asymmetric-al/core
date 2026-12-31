import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { z } from "zod";

import type {
  ReversalCheck,
  ReversalQuestion,
  ReversalUnit,
} from "../../../../packages/api/src/admin/imports-migration/people-reversal";
import { createReversalPrepareJob } from "../../../../packages/api/src/admin/imports-migration/reversal-prepare-job";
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
import { memoryWorld } from "../issue-2547/memory-world";
import { dataToolsModule } from "../issue-2548/data-tools-module";

const NOW = new Date("2027-03-04T09:00:00.000Z");

const decisions = z.array(
  z.strictObject({
    row_number: z.int(),
    ordinal: z.int(),
    code: z.string(),
  }),
);

export const passes: ReversalCheck = { answer: "passes" };

export async function reversalJobWorld({ hasPeople = true } = {}) {
  const work = memoryWorld();
  const { A: tenantId } = work;
  const personId = identifier(randomUUID());
  const importId = randomUUID();
  const reversalId = randomUUID();
  const permissions = dataToolsModule({ ownerGroups: {}, now: NOW });

  const right = permissions.grant(personId, "imports.reverse", { tenantId });

  const reports = recordedTelemetry();
  const box = outbox();

  const request = await work.create(
    chunkDispatchRequest({
      tenantId,
      actorId: personId,
      productArea: "imports-migration",
      subject: { type: "import_reversal", id: reversalId },
      planRevision: 1,
    }),
  );

  if (!request) {
    throw new Error("The request was not stored");
  }

  const state = {
    job: {
      outcome: "found",
      tenant_id: tenantId,
      import_id: importId,
      reversal_id: reversalId,
      acting_profile_id: personId,
      generation: 1,
      chunk: 1,
    } as JsonObject,
    refusal: null as string | null,
    pages: [[]] as JsonObject[][],
    pageOf: {} as JsonObject,
    sealsAs: null as string | null,
    switches: [] as { target: string; is_on: boolean }[],
    everywhere: true,
    readable: true,
    check: (_unit: ReversalUnit): ReversalCheck => passes,
    answer: undefined as readonly ReversalCheck[] | undefined,
    onInspect: async () => await Promise.resolve(),
    onRecord: async () => await Promise.resolve(),
    onSwitches: async (_times: number) => await Promise.resolve(),
  };

  const calls: string[] = [];

  const questions: ReversalQuestion[] = [];
  const asked: ReversalUnit[][] = [];
  const recorded: z.output<typeof decisions>[] = [];
  const sealed: string[] = [];
  const givenUp: JsonObject[] = [];

  const leaseFor = async (requestId: unknown) =>
    (await work.leases()).find(
      ({ dispatch_request_id: id }) => id === requestId,
    );

  const isHeld = async (args: JsonObject) => {
    const lease = await leaseFor(args.p_dispatch_request_id);

    return (
      lease?.status === "leased" &&
      lease.fencing_token === args.p_fencing_token &&
      Date.parse(lease.lease_expires_at ?? "") > Date.now()
    );
  };

  const switches = () => ({
    tenant_id: tenantId,
    switches: state.switches.map((each) => ({
      ...each,
      revision: 1,
      checked_gates: [],
    })),
    reversal_everywhere: { is_on: state.everywhere, revision: 1 },
  });

  const world: World = {
    ...work,
    rpc: async (name, args) => {
      calls.push(name);

      if (name === "read_job_imports_switches") {
        await state.onSwitches(calls.filter((call) => call === name).length);

        return state.readable
          ? { data: switches() }
          : { code: "XX000", message: "The switches are unavailable." };
      }

      const chunk = (await work.requests()).find(
        ({ id }) => id === args.p_dispatch_request_id,
      )?.context.chunk;

      const found = {
        ...state.job,
        chunk: state.job.chunk === 1 ? (chunk ?? 1) : state.job.chunk,
        refusal: state.refusal,
      };

      if (name === "read_reversal_job") {
        return { data: found };
      }

      if (name === "give_up_reversal") {
        givenUp.push(args);

        return {
          data: {
            outcome: "given_up",
            tenant_id: tenantId,
            failure: {
              import_id: importId,
              reversal_id: reversalId,
              code: "repeated_failure",
            },
          },
        };
      }

      if (
        ![
          "read_reversal_page",
          "record_reversal_page",
          "interrupt_reversal",
        ].includes(name)
      ) {
        return await work.rpc(name, args);
      }

      if (!(await isHeld(args))) {
        return LEASE_LOST;
      }

      const page = Number(chunk) - 1;
      const hasNext = page + 1 < state.pages.length;

      if (name === "read_reversal_page") {
        return {
          data:
            state.refusal === null
              ? {
                  ...found,
                  ...state.pageOf,
                  units: state.pages[page] ?? [],
                  has_next: hasNext,
                }
              : found,
        };
      }

      if (name === "interrupt_reversal") {
        sealed.push(z.string().parse(args.p_code));

        return {
          data: {
            outcome: "abandoned",
            tenant_id: tenantId,
            code: args.p_code ?? null,
          },
        };
      }

      await state.onRecord();

      if (state.sealsAs !== null) {
        return {
          data: {
            outcome: "abandoned",
            tenant_id: tenantId,
            code: state.sealsAs,
          },
        };
      }

      const given = decisions.parse(args.p_decisions);
      const processed = given.length;

      const completion = await work.rpc("complete_workflow_chunk", {
        p_expected_tenant_id: tenantId,
        p_dispatch_request_id: args.p_dispatch_request_id ?? null,
        p_fencing_token: args.p_fencing_token ?? null,
        p_result: { processed },
        p_has_next: hasNext,
      });

      if ("code" in completion) {
        return completion;
      }

      recorded.push(given);

      const next = z
        .object({ id: z.guid() })
        .nullable()
        .parse(dataOf(completion).next_request);

      return {
        data: {
          outcome: "recorded",
          tenant_id: tenantId,
          state: hasNext ? "preparing" : "prepared",
          processed,
          has_next: hasNext,
          request_id: next?.id ?? null,
        },
      };
    },
  };

  const job = createReversalPrepareJob({
    people: hasPeople
      ? {
          inspect: async (question, units) => {
            questions.push(question);
            asked.push([...units]);
            calls.push("inspect");
            await state.onInspect();

            return state.answer ?? units.map(state.check);
          },
        }
      : undefined,
    access: permissions.ports,
    telemetry: reports.ports,
  });

  await send(world, box, request.id);
  const event = box.events.shift();

  if (!event) {
    throw new Error("No reversal event");
  }

  return {
    world,
    tenantId,
    personId,
    importId,
    reversalId,
    permissions,
    right,
    reports,
    box,
    request,
    event,
    state,
    calls,
    questions,
    asked,
    recorded,
    sealed,
    givenUp,
    job,
    run: async (attempt = 0) => await deliver(world, job, box, event, attempt),
  };
}

export type ReversalJobWorld = Awaited<ReturnType<typeof reversalJobWorld>>;
