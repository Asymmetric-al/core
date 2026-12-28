import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { z } from "zod";

import { accessSubject } from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import { createLegalHoldCommands } from "../../../../packages/api/src/admin/imports-migration/legal-hold-commands";
import { createLegalHoldJob } from "../../../../packages/api/src/admin/imports-migration/legal-hold-job";
import { createMemberHoldRecords } from "../../../../packages/api/src/admin/imports-migration/legal-hold-records";
import type { ChangedHold } from "../../../../packages/api/src/admin/imports-migration/legal-hold-records";
import type { RetentionStorage } from "../../../../packages/api/src/admin/imports-migration/retention-ports";
import type { Refused } from "../../../../packages/api/src/admin/imports-migration/source-binding-ports";
import { send } from "../issue-2547/harness";
import { dataToolsModule } from "../issue-2548/data-tools-module";
import { clientOf as signedIn } from "../issue-2552/harness";
import type { RealWorld } from "../issue-2557/real-world";
import type { sweeping } from "./sweep-world";

export const dayFromNow = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

export const holdOf = (result: ChangedHold | Refused) => {
  if (result.outcome === "refused") {
    throw new Error(result.code);
  }

  return result.hold;
};

export function holding(
  db: Client,
  world: RealWorld,
  sweeps: ReturnType<typeof sweeping>,
  storage?: RetentionStorage,
) {
  const dataTools = dataToolsModule({ ownerGroups: {}, now: new Date() });

  const job = createLegalHoldJob(sweeps.telemetry.ports, {
    storedFiles: storage,
  });

  const as = (tenantId: string) => {
    const personId = world.personOf(tenantId);
    dataTools.grant(personId, "imports.switch", { tenantId });

    const subject = accessSubject({ tenantId, profileId: personId });

    const commands = createLegalHoldCommands({
      access: dataTools.ports,
      openRecords: async () =>
        await Promise.resolve(
          createMemberHoldRecords(
            signedIn(world.backend, { staffOf: tenantId }),
            tenantId,
          ),
        ),
    });

    const place = async (given: JsonObject = {}) =>
      await commands.place(subject, {
        operationId: randomUUID(),
        scope: "ministry",
        reason: "litigation",
        reviewOn: dayFromNow(90),
        ...given,
      });

    return {
      place,
      placeOn: async (importId: string) =>
        await place({ scope: "import", importId }),
      release: async (holdId: string, given: JsonObject = {}) =>
        await commands.release(subject, {
          operationId: randomUUID(),
          holdId,
          reason: "matter_ended",
          ...given,
        }),
      list: async () => {
        const found = await commands.list(subject);

        if (found.outcome === "refused") {
          throw new Error(found.code);
        }

        return found.holds;
      },
    };
  };

  const work = async (result: ChangedHold | Refused) => {
    if (result.outcome === "refused" || result.requestId === undefined) {
      throw new Error("No work was asked for");
    }

    await send(sweeps.work, sweeps.box, result.requestId);

    for (
      let event = sweeps.box.events.shift();
      event !== undefined;
      event = sweeps.box.events.shift()
    ) {
      await sweeps.run(event, 0, job);
    }
  };

  const asAsym = async (
    call: string,
    values: readonly unknown[],
  ): Promise<Json> => {
    await db.query("set local role tenant_guard");
    await db.query("select tenant_guard.enter($1)", [world.A]);

    const { rows } = await db.query(`select tenant_guard.${call} as answer`, [
      ...values,
    ]);

    await db.query("reset role");
    await db.query("select set_config('app.current_tenant_id', '', true)");

    return z.object({ answer: z.json() }).parse(rows[0]).answer;
  };

  return {
    ...as(world.A),
    as,
    work,
    asym: {
      place: async (importId: string | null = null) =>
        await asAsym(
          "place_legal_hold_as($1, $2, $3, $4, 'regulator', $5, 'asym_legal', $6)",
          [
            world.A,
            randomUUID(),
            importId === null ? "ministry" : "import",
            importId,
            dayFromNow(90),
            randomUUID(),
          ],
        ),
      release: async (holdId: string) =>
        await asAsym(
          "release_legal_hold_as($1, $2, $3, 'matter_ended', 'asym_legal', $4)",
          [world.A, randomUUID(), holdId, randomUUID()],
        ),
    },
  };
}
