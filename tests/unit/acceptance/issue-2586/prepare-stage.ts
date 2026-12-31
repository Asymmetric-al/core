import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { z } from "zod";

import type { ReviewCaller } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import type {
  PeopleCorrection,
  ReversalCheck,
  ReversalQuestion,
  ReversalUnit,
} from "../../../../packages/api/src/admin/imports-migration/people-reversal";
import { createReversalCommands } from "../../../../packages/api/src/admin/imports-migration/reversal-commands";
import { createReversalPrepareJob } from "../../../../packages/api/src/admin/imports-migration/reversal-prepare-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { openImportReversal } from "../../../../packages/api/src/identity/tenant-guard";
import { recordedTelemetry } from "../issue-2545/harness";
import { clientOf, drain, outbox } from "../issue-2547/harness";
import type { World as Workflow } from "../issue-2547/harness";
import { readImport } from "../issue-2557/harness";
import { recoverImport } from "../issue-2557/job-scenarios";
import type { RealWorld } from "../issue-2557/real-world";
import type { Row } from "../issue-2575/replace-stage";
import { WORKING_OWNERS } from "../issue-2589/owners";
import { captureStage } from "./harness";
import { preparing } from "./stored-reversals";

export const REVERSE = "imports.reverse";

const eventSchema = z.object({ subject: z.object({ type: z.string() }) });

const attemptSchema = z.looseObject({
  reversal_id: z.guid(),
  state: z.string(),
  version: z.number(),
  abandon_code: z.string().nullable(),
  closed: z.string().nullable(),
  counts: z.record(z.string(), z.number()).nullable(),
  steps: z.array(z.looseObject({ step: z.string() })),
});

const attemptsSchema = z.object({
  data: z.object({ reversals: z.array(attemptSchema) }),
});

const itemsSchema = z.object({
  data: z.object({
    items: z.array(
      z.looseObject({
        target: z.string(),
        bucket: z.string(),
        reason: z.string(),
        action: z.string().nullable(),
        record_id: z.guid(),
        field_key: z.string().nullable(),
        row_number: z.number(),
        covered: z.number(),
      }),
    ),
  }),
});

interface Pressed {
  readonly operationId?: string;
  readonly expectedRevision?: number;
  readonly caller?: ReviewCaller;
}

export async function prepareStage(world: RealWorld) {
  const r = await captureStage(world);
  const { s } = r;
  const right = r.give(REVERSE);
  const box = outbox();

  const state = {
    check: (_unit: ReversalUnit): ReversalCheck => ({ answer: "passes" }),
    onInspect: async () => await Promise.resolve(),
  };

  const questions: ReversalQuestion[] = [];
  const asked: ReversalUnit[][] = [];

  const people: PeopleCorrection = {
    ...WORKING_OWNERS.people,
    inspect: async (question, units) => {
      questions.push(question);
      asked.push([...units]);
      await state.onInspect();

      return units.map(state.check);
    },
  };

  const commands = createReversalCommands({
    people,
    access: s.ports.access,
    openReversal: (person) => openImportReversal(person, clientOf(world.work)),
  });

  const reports = recordedTelemetry();

  const job = createReversalPrepareJob({
    people,
    access: s.ports.access,
    telemetry: reports.ports,
  });

  const press = async (
    importId: string,
    {
      operationId = randomUUID(),
      expectedRevision,
      caller = s.caller(),
    }: Pressed = {},
  ) =>
    await commands.prepare(caller, {
      importId,
      operationId,
      expectedRevision:
        expectedRevision ?? (await readImport(s, importId)).revision,
    });

  const begin = async (importId: string) => {
    const pressed = await press(importId);

    if ("outcome" in pressed || pressed.job === undefined) {
      throw new Error("outcome" in pressed ? pressed.code : "No job");
    }

    await sendJob(pressed.job, box.dispatcher);

    return pressed.reversalId;
  };

  const work = async (source: Workflow = world.work) =>
    await drain(source, job, box);

  return {
    ...r,
    right,
    box,
    state,
    questions,
    asked,
    reports,
    job,
    press,
    begin,
    work,
    takeUpAgain: async () => {
      await recoverImport(world, box);
      const sent = box.events.splice(0);

      box.events.push(
        ...sent.filter(
          ({ data }) =>
            eventSchema.parse(data).subject.type === job.subjectType,
        ),
      );

      return await work();
    },
    imported: async (rows: readonly Row[], more: JsonObject = {}) => {
      const { id } = await r.plan(rows, more);
      await r.run(id);

      return id;
    },
    prepare: async (importId: string) => {
      const reversalId = await begin(importId);
      const outcomes = await work();

      return { reversalId, outcomes };
    },
    attempts: async (importId: string) =>
      attemptsSchema.parse(await preparing(world, importId).summary()).data
        .reversals,
    items: async (importId: string) => {
      const reading = preparing(world, importId);

      const [attempt] = attemptsSchema.parse(await reading.summary()).data
        .reversals;

      if (attempt === undefined) {
        throw new Error("Nothing is prepared");
      }

      return itemsSchema.parse(
        await reading.items(attempt.reversal_id, attempt.version),
      ).data.items;
    },
  };
}

export type PrepareStage = Awaited<ReturnType<typeof prepareStage>>;
