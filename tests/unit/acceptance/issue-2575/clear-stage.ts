import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";

import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { readImport, saved } from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { REPLACE, replaceStage, WITHOUT_REPLACE } from "./replace-stage";

export { WITHOUT_REPLACE as ORDINARY } from "./replace-stage";

export const CLEAR = "imports.clear_values";

export const EVERY_RIGHT: readonly DataToolsKey[] = [
  ...WITHOUT_REPLACE,
  REPLACE,
  CLEAR,
];

export type ClearAsked = "add" | "confirm" | "take_back";

export async function clearStage<Given extends World>(
  world: Given,
  {
    held = EVERY_RIGHT,
    bound = false,
  }: { readonly held?: readonly DataToolsKey[]; readonly bound?: boolean } = {},
) {
  const r = await replaceStage(world, { held, bound });

  const pressClear = async (
    importId: string,
    key: string,
    action: ClearAsked,
    changes: JsonObject = {},
    caller = r.s.caller(),
  ) => {
    const { plan, revision } = await readImport(r.s, importId);

    return await r.s.commands.clearColumn(caller, {
      operationId: randomUUID(),
      importId,
      expectedRevision: revision,
      planRevision: plan?.revision ?? 1,
      column: await r.columnOf(importId, key),
      action,
      ...changes,
    });
  };

  const act = async (
    importId: string,
    key: string,
    action: ClearAsked,
    changes: JsonObject = {},
  ) => saved(await pressClear(importId, key, action, changes));

  const adding = async (importId: string, ...keys: readonly string[]) => {
    for (const key of keys) {
      await act(importId, key, "add");
    }

    return await r.checkAgain(importId);
  };

  const confirming = async (importId: string, key: string, values: number) =>
    await act(importId, key, "confirm", { values });

  const give = (key: DataToolsKey) =>
    r.s.permissions.grant(world.personOf(world.A), key, { tenantId: world.A });

  return {
    ...r,
    pressClear,
    act,
    adding,
    confirming,
    give,
    clearOf: async (importId: string, key: string, caller = r.s.caller()) =>
      (await r.shown(importId, key, caller))?.clear,
    kept: async (importId: string) => {
      const found = await r.records().read(importId);

      return found.outcome === "refused" ? found : found.import.columnClears;
    },
    clearedAsked: () =>
      r.s.crm.asked.flatMap((asked) =>
        asked.port === "clearPersonField" ? [asked.request] : [],
      ),
  };
}

export type ClearStage = Awaited<ReturnType<typeof clearStage>>;
