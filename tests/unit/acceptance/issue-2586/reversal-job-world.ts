import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { z } from "zod";

import type {
  ReversalCheck,
  ReversalQuestion,
  ReversalUnit,
} from "../../../../packages/api/src/admin/imports-migration/people-reversal";
import { createReversalJob } from "../../../../packages/api/src/admin/imports-migration/reversal-job";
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
import type { Answer, World } from "../issue-2547/harness";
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

interface Batch {
  readonly applied: number;
  readonly skipped: number;
}

const NOTHING_LEFT: Batch = { applied: 0, skipped: 0 };

export async function reversalJobWorld({
  hasPeople = true,
  generation = 1,
} = {}) {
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
      planRevision: generation,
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
      generation,
      chunk: 1,
    } as JsonObject,
    refusal: null as string | null,
    pages: [[]] as JsonObject[][],
    pageOf: {} as JsonObject,
    sealsAs: null as string | null,
    batches: [{ applied: 2, skipped: 1 }] as readonly Batch[],
    starts: { outcome: "started" } as JsonObject,
    applies: undefined as JsonObject | undefined,
    interrupts: undefined as JsonObject | undefined,
    givesUpAs: "repeated_failure",
    switches: [] as { target: string; is_on: boolean }[],
    everywhere: true,
    readable: true,
    works: async () => await Promise.resolve(true),
    check: (_unit: ReversalUnit): ReversalCheck => passes,
    answer: undefined as readonly ReversalCheck[] | undefined,
    onInspect: async () => await Promise.resolve(),
    onRecord: async () => await Promise.resolve(),
    onStart: async () => await Promise.resolve(),
    onApply: async () => await Promise.resolve(),
    onSwitches: async (_times: number) => await Promise.resolve(),
  };

  const calls: string[] = [];
  const asks: { name: string; args: JsonObject }[] = [];

  const questions: ReversalQuestion[] = [];
  const asked: ReversalUnit[][] = [];
  const recorded: z.output<typeof decisions>[] = [];
  const sealed: string[] = [];
  const givenUp: JsonObject[] = [];

  const leaseFor = async (requestId: unknown) =>
    (await work.leases()).find(
      ({ dispatch_request_id: id }) => id === requestId,
    );

  const holds = async (args: JsonObject, token: unknown) => {
    const lease = await leaseFor(args.p_dispatch_request_id);

    return (
      lease?.status === "leased" &&
      lease.fencing_token === token &&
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

  const chunkOf = async (args: JsonObject) => {
    const chunk = (await work.requests()).find(
      ({ id }) => id === args.p_dispatch_request_id,
    )?.context.chunk;

    return Number(chunk ?? 1);
  };

  const foundFor = async (args: JsonObject): Promise<JsonObject> => ({
    ...state.job,
    chunk: state.job.chunk === 1 ? await chunkOf(args) : state.job.chunk,
    refusal: state.refusal,
  });

  const ours = (answer: JsonObject): Answer => ({
    data: { tenant_id: tenantId, ...answer },
  });

  const complete = async (
    args: JsonObject,
    result: JsonObject,
    hasNext: boolean,
  ) =>
    await work.rpc("complete_workflow_chunk", {
      p_expected_tenant_id: tenantId,
      p_dispatch_request_id: args.p_dispatch_request_id ?? null,
      p_fencing_token: args.p_fencing_token ?? null,
      p_result: result,
      p_has_next: hasNext,
    });

  const nextIn = (completion: Answer) =>
    z.object({ id: z.guid() }).nullable().parse(dataOf(completion).next_request)
      ?.id ?? null;

  const fenced = new Map<string, (args: JsonObject) => Promise<Answer>>([
    [
      "read_reversal_page",
      async (args) => {
        const page = (await chunkOf(args)) - 1;
        const found = await foundFor(args);

        return {
          data:
            state.refusal === null
              ? {
                  ...found,
                  ...state.pageOf,
                  units: state.pages[page] ?? [],
                  has_next: page + 1 < state.pages.length,
                }
              : found,
        };
      },
    ],
    [
      "interrupt_reversal",
      async (args) => {
        const code = z.string().parse(state.refusal ?? args.p_code);
        sealed.push(z.string().parse(args.p_code));

        if (state.interrupts !== undefined) {
          return ours(state.interrupts);
        }

        if (generation === 1) {
          return ours({ outcome: "abandoned", code });
        }

        if (code === "owner_unavailable") {
          return ours({ outcome: "paused", code });
        }

        const completion = await complete(args, { code }, false);

        return "code" in completion
          ? completion
          : ours({ outcome: "stopped", code });
      },
    ],
    [
      "record_reversal_page",
      async (args) => {
        await state.onRecord();

        if (state.sealsAs !== null) {
          return ours({ outcome: "abandoned", code: state.sealsAs });
        }

        const given = decisions.parse(args.p_decisions);
        const processed = given.length;
        const hasNext = (await chunkOf(args)) < state.pages.length;
        const completion = await complete(args, { processed }, hasNext);

        if ("code" in completion) {
          return completion;
        }

        recorded.push(given);

        return ours({
          outcome: "recorded",
          state: hasNext ? "preparing" : "prepared",
          processed,
          has_next: hasNext,
          request_id: nextIn(completion),
        });
      },
    ],
    [
      "apply_reversal_chunk",
      async (args) => {
        await state.onApply();

        if (state.applies !== undefined) {
          return ours(state.applies);
        }

        const chunk = await chunkOf(args);
        const { applied, skipped } = state.batches[chunk - 1] ?? NOTHING_LEFT;
        const hasNext = chunk < state.batches.length;

        const result = {
          processed: applied + skipped,
          applied,
          skipped,
          ended: !hasNext,
        };

        const completion = await complete(args, result, hasNext);

        return "code" in completion
          ? completion
          : ours({
              outcome: "recorded",
              state: hasNext ? "running" : "finished_left",
              ...result,
              has_next: hasNext,
              request_id: nextIn(completion),
            });
      },
    ],
  ]);

  const answers = new Map<string, (args: JsonObject) => Promise<Answer>>([
    [
      "read_job_imports_switches",
      async () => {
        await state.onSwitches(
          calls.filter((call) => call === "read_job_imports_switches").length,
        );

        return state.readable
          ? { data: switches() }
          : { code: "XX000", message: "The switches are unavailable." };
      },
    ],
    ["read_reversal_job", async (args) => ({ data: await foundFor(args) })],
    [
      "start_waiting_reversal",
      async (args) => {
        await state.onStart();

        return (await holds(args, args.p_held_token))
          ? ours(state.starts)
          : ours({ outcome: "busy" });
      },
    ],
    [
      "give_up_reversal",
      async (args) => {
        givenUp.push(args);

        return await Promise.resolve(
          ours({
            outcome: "given_up",
            failure: {
              import_id: importId,
              reversal_id: reversalId,
              code: state.givesUpAs,
            },
          }),
        );
      },
    ],
  ]);

  const world: World = {
    ...work,
    rpc: async (name, args) => {
      calls.push(name);
      asks.push({ name, args });

      const answer = answers.get(name);

      if (answer !== undefined) {
        return await answer(args);
      }

      const underLease = fenced.get(name);

      if (underLease === undefined) {
        return await work.rpc(name, args);
      }

      return (await holds(args, args.p_fencing_token))
        ? await underLease(args)
        : LEASE_LOST;
    },
  };

  const job = createReversalJob({
    people: hasPeople
      ? {
          works: async (scope) => {
            calls.push(`works in ${scope.tenantId}`);

            return await state.works();
          },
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
    asks,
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
