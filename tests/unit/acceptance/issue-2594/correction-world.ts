import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import { finishedImport } from "../issue-2555/sweep-world";
import { readImport } from "../issue-2557/harness";
import type { RealWorld } from "../issue-2557/real-world";
import { preparing, seedEffects } from "../issue-2586/stored-reversals";
import { correcting, importing } from "./people-owner";
import type { Correcting, Importing, People } from "./people-owner";

export interface Imported extends Correcting {
  readonly id: string;
  readonly revision: number;
  readonly writes: Importing;
  readonly wrote: (...effects: readonly JsonObject[]) => Promise<void>;
}

export async function importedBy(
  db: Client,
  world: RealWorld,
  people: People,
): Promise<Imported> {
  const done = await finishedImport(world);
  const { id } = done;
  const { revision } = await readImport(done, id);

  return {
    id,
    revision,
    writes: importing(people, id),
    wrote: async (...effects) => {
      await seedEffects(db, id, [{ row: 2, effects }]);
    },
    ...correcting(db, world.A, id, preparing(world, id)),
  };
}

const resultOf = (imported: Imported, reversalId: string) => ({
  planned: async (person: string) => await imported.planned(reversalId, person),
  outcomes: async (person: string) =>
    await imported.outcomes(reversalId, person),
});

export const undone = async (imported: Imported) => {
  const { reversalId, pages } = await imported.takeBack(imported.revision);

  return { pages, ...resultOf(imported, reversalId) };
};

export const preparedThen = async (
  people: People,
  imported: Imported,
  change: () => Promise<void>,
) => {
  const reversalId = await imported.prepared(imported.revision);
  await imported.confirm(reversalId);
  await change();
  const now = await people.snapshot();
  await imported.all(reversalId);

  return { now, ...resultOf(imported, reversalId) };
};
