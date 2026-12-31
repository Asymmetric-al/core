import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { z } from "zod";

import { createImportHandlers } from "../../../../packages/api/src/admin/imports-migration/import-handlers";
import type { PeopleCorrection } from "../../../../packages/api/src/admin/imports-migration/people-reversal";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import type { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { openImportReversal } from "../../../../packages/api/src/identity/tenant-guard";
import { clientOf } from "../issue-2547/harness";
import { memoryWorld } from "../issue-2547/memory-world";
import { dataToolsModule } from "../issue-2548/data-tools-module";
import { WORKING_OWNERS } from "../issue-2589/owners";

export const NOW = new Date("2027-03-04T09:00:00.000Z");

type JobEvent = Parameters<NonNullable<Parameters<typeof sendJob>[1]>>[0];

const people: PeopleCorrection = {
  ...WORKING_OWNERS.people,
  inspect: async () =>
    await Promise.reject(new Error("The command asked about the changes")),
};

export function reversalCommandWorld({ hasPeople = true } = {}) {
  const work = memoryWorld();
  const { A: tenantId } = work;
  const personId = identifier(randomUUID());
  const importId = randomUUID();
  const reversalId = randomUUID();
  const requestId = randomUUID();
  const operationId = randomUUID();
  const assignment = { assignmentId: randomUUID(), userId: randomUUID() };
  const permissions = dataToolsModule({ ownerGroups: {}, now: NOW });

  const steps: string[] = [];
  const calls: { name: string; args: JsonObject }[] = [];
  const sent: (() => Promise<boolean>)[] = [];
  const events: JobEvent[] = [];

  const state = {
    switches: [] as { target: string; is_on: boolean }[],
    everywhere: true,
    readable: true,
    failure: undefined as string | undefined,
    found: { outcome: "found", tenant_id: tenantId, reversals: [] } as Json,
    prepared: {
      outcome: "preparing",
      tenant_id: tenantId,
      reversal_id: reversalId,
      version: 1,
      request_id: requestId,
    } as Json,
  };

  const answerTo = (name: string): Json | undefined => {
    if (name === "read_import_reversals") {
      return state.found;
    }

    if (name === "prepare_import_reversal") {
      return state.failure === undefined ? state.prepared : undefined;
    }

    return state.readable
      ? {
          tenant_id: tenantId,
          switches: state.switches.map((each) => ({
            ...each,
            revision: 1,
            checked_gates: [],
          })),
          reversal_everywhere: { is_on: state.everywhere, revision: 1 },
        }
      : undefined;
  };

  const client = clientOf({
    ...work,
    rpc: async (name, args) => {
      steps.push(name);
      calls.push({ name, args });

      const data = answerTo(name);

      return await Promise.resolve(
        data === undefined
          ? { code: state.failure ?? "XX000", message: "The database failed." }
          : { data },
      );
    },
  });

  const handlers = createImportHandlers({
    people: hasPeople ? people : undefined,
    access: {
      ...permissions.ports,
      recordSensitiveUse: async (use) => {
        steps.push("audit");
        await permissions.ports.recordSensitiveUse(use);
      },
    },
    openReversal: (person) => openImportReversal(person, client),
    hidesValues: async () => await Promise.resolve(false),
    later: (task) => {
      sent.push(task);
    },
    dispatch: async (event) => {
      events.push(event);

      return await Promise.resolve({
        dispatched: true,
        eventIds: [randomUUID()],
        error: null,
      });
    },
  });

  const usual: Json = { operationId, expectedRevision: 7 };

  const press = async (body: Json = usual, id: string = importId) => {
    const response = await handlers.prepareReversal({
      subject: { tenantId: identifier(tenantId), personId },
      assignment,
      client,
      request: new NextRequest(
        `http://localhost/api/admin/data-tools/imports/${id}/reversal/prepare`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      ),
    });

    for (const send of sent.splice(0)) {
      await send();
    }

    return z.json().parse(await response.json());
  };

  return {
    tenantId,
    personId,
    importId,
    reversalId,
    requestId,
    operationId,
    assignment,
    permissions,
    steps,
    calls,
    events,
    state,
    press,
  };
}

export type ReversalCommandWorld = ReturnType<typeof reversalCommandWorld>;
