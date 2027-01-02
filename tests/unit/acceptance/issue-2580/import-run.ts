import { randomUUID } from "node:crypto";

import { expect } from "vitest";

import type { JsonObject } from "@asym/database/types";

import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { workflowChunkEvent } from "../../../../packages/api/src/workflows/events";
import { deliver, drain, recover } from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  pressConfirm,
  readImport,
  saved,
  target,
  toColumns,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { scan } from "../issue-2557/job-scenarios";
import { csv, idOf } from "../issue-2568/known-people";

export type Row = Readonly<Record<string, string>>;

export const LAST_ATTEMPT = 4;

interface Prepared {
  readonly file: string;
  readonly columns: readonly JsonObject[];
}

export function importRun(world: World, s: Stage, rowsAtOnce?: number) {
  const jobOf = () => {
    const job = createPeopleImportJob({
      owners: s.owners,
      access: s.ports.access,
      registry: REGISTRY,
    });

    const { limits } = job;

    return rowsAtOnce === undefined || limits === undefined
      ? job
      : {
          ...job,
          limits: async (...asked: Parameters<typeof limits>) => ({
            ...(await limits(...asked)),
            chunkSize: rowsAtOnce,
          }),
        };
  };

  const plannedFrom = async ({ file, columns }: Prepared, source?: string) =>
    await checkRows(
      s,
      target(
        saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(await toColumns(s, file, 1)),
            columns: [...columns],
            ...(source !== undefined && { source: { name: source } }),
          }),
        ),
      ),
    );

  const planned = async (rows: readonly Row[], source?: string) =>
    await plannedFrom(csv(rows), source);

  const confirm = async (
    importId: string,
    notWritten: readonly string[] = [],
  ) => {
    const confirmed = await pressConfirm(s, importId, {
      ...(notWritten.length > 0 && { notWritten: [...notWritten] }),
    });

    if (confirmed.outcome === "refused" || confirmed.job === undefined) {
      throw new Error(`Confirm gave no job: ${JSON.stringify(confirmed)}`);
    }

    await sendJob(confirmed.job, s.planBox.dispatcher);
  };

  const drainAll = async (job = jobOf(), work = world.work) =>
    await drain(work, job, s.planBox);

  const imported = async (rows: readonly Row[]) => {
    const { id } = await planned(rows);
    await confirm(id);
    await drainAll();

    return id;
  };

  const refuseWrite = (
    port: string,
    code: "changed_since_check" | "restriction_not_saved" | "email_taken",
    about: (asked: {
      readonly personId: string;
      readonly restriction: string | undefined;
    }) => boolean,
  ) => {
    s.crm.hooks.answer = ({ port: called, request }) =>
      called === port &&
      about({
        personId: "record" in request ? request.record.id : request.personId,
        restriction: "restriction" in request ? request.restriction : undefined,
      })
        ? { outcome: "refused", code }
        : undefined;
  };

  const failingAt = (...failing: readonly string[]): WorkflowWorld => ({
    ...world.work,
    rpc: async (name, args) => {
      if (failing.includes(name)) {
        throw new Error("The worker died");
      }

      return await world.work.rpc(name, args);
    },
  });

  const nextEvent = () => {
    const event = s.planBox.events.shift();

    if (event === undefined) {
      throw new Error("No event was sent");
    }

    return event;
  };

  const die = async (work = world.work, attempt = 0) => {
    await expect(
      deliver(work, jobOf(), s.planBox, nextEvent(), attempt),
    ).rejects.toThrow();
  };

  const takeUpAgain = async () => {
    await scan(world, s.planBox);
    await world.work.expireLeases();
    await recover(world.work, s.planBox, { jobs: [jobOf()] });

    const events = s.planBox.events
      .splice(0)
      .filter(
        ({ data }) => workflowChunkEvent.parse(data).subject.type === "import",
      );

    s.planBox.events.push(...events);
  };

  const stop = async (importId: string) => {
    const answer = await s.commands.end(s.caller(), {
      operationId: randomUUID(),
      importId,
      wish: "stop",
    });

    if (answer.outcome === "refused") {
      throw new Error(answer.code);
    }

    if (answer.job !== undefined) {
      await sendJob(answer.job, s.planBox.dispatcher);
    }
  };

  const goOn = async (importId: string) => {
    const answer = await s.commands.resume(
      s.caller(),
      target(await readImport(s, importId)),
    );

    if (answer.outcome === "refused" || answer.job === undefined) {
      throw new Error("The import did not go on");
    }

    await sendJob(answer.job, s.planBox.dispatcher);
  };

  const expectStopped = async (importId: string, reason?: string) => {
    const { status, stopped } = await readImport(s, importId);

    expect(status).toMatch(/^(?:failed|needs_attention|stopped)$/u);

    if (reason !== undefined) {
      expect(stopped).toBe(reason);
    }
  };

  const failFillIn = (name?: string) => {
    s.crm.hooks.answer = ({ port, request }) => {
      if (
        port === "fillInPerson" &&
        (name === undefined ||
          ("record" in request && request.record.id === idOf(name)))
      ) {
        throw new Error("The worker died");
      }
    };
  };

  return {
    jobOf,
    plannedFrom,
    planned,
    confirm,
    drainAll,
    imported,
    refuseWrite,
    failingAt,
    nextEvent,
    die,
    takeUpAgain,
    stop,
    goOn,
    expectStopped,
    failFillIn,
  };
}

export type ImportRun = ReturnType<typeof importRun>;
