import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { createRegistry } from "../../../../packages/api/src/admin/imports-migration/activation-registry";
import type { createHeldReview } from "../../../../packages/api/src/admin/imports-migration/held-review";
import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import type { ReviewCaller } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import { clientOf } from "../issue-2552/harness";
import {
  pressConfirm,
  stage,
  target,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { requestsOf } from "../issue-2557/import-scenarios";
import type { CommandName } from "../issue-2557/import-scenarios";
import { memoryWorld } from "../issue-2557/memory-world";
import { giveLevel } from "../issue-2579/held-review";
import { resultsOf } from "../issue-2584/results-file";
import { routesWith } from "./owners";

const READS = new Set(["read_imports_switches", "read_data_import"]);

const REFUSED = { outcome: "refused", code: "correction_path_missing" };

const HELD_ROWS = {
  bringIn: "writes a person",
  leaveOut: "writes no person",
  list: "reads",
  stop: "writes no person",
} as const satisfies Readonly<
  Record<keyof ReturnType<typeof createHeldReview>, string>
>;

const registry = createRegistry({
  families: routesWith({ people: undefined }),
});

let world: World;

beforeEach(async () => {
  world = memoryWorld();
  await turnOn(world);
});

const withoutWay = () => {
  const s = stage(world);
  const stored: string[] = [];
  giveLevel(s);
  s.permissions.grant(world.personOf(world.A), "export_records", {
    tenantId: world.A,
  });

  const caller: ReviewCaller = {
    ...s.caller(),
    client: clientOf(
      async (by, name, args) => {
        if (!READS.has(name)) {
          stored.push(name);
        }

        return await world.backend(by, name, args);
      },
      { staffOf: world.A },
    ),
  };

  return {
    s: { ...s, commands: createImportCommands({ ...s.ports, registry }) },
    caller,
    stored,
  };
};

describe("#2589 the commands of an import while nobody could correct a person", () => {
  it("are all refused before anything is stored, and only the end isn't", async () => {
    const { s, caller, stored } = withoutWay();
    const requests = requestsOf(randomUUID(), 1);
    const names = Object.keys(s.commands);

    const isAsked = (name: string): name is Exclude<CommandName, "end"> =>
      name !== "end" && name in requests;

    expect(names.filter((name) => !isAsked(name))).toEqual([
      "downloadResults",
      "end",
    ]);

    for (const name of names.filter(isAsked)) {
      await expect(
        s.commands[name](caller, requests[name]),
        name,
      ).resolves.toEqual(REFUSED);
    }

    expect(stored).toEqual([]);
  });

  it("give no results file either", async () => {
    const { s, caller, stored } = withoutWay();
    const results = resultsOf(world, async () => await Promise.resolve([]));

    await expect(results.ask(s, randomUUID(), { caller })).resolves.toEqual(
      REFUSED,
    );
    expect(stored).toEqual([]);
  });

  it("still end a running import", async () => {
    const running = stage(world);
    const reviewed = await toReview(running);

    await expect(pressConfirm(running, reviewed.id)).resolves.toMatchObject({
      outcome: "recorded",
    });

    const { s } = withoutWay();

    await expect(
      s.commands.end(s.caller(), { ...target(reviewed), wish: "stop" }),
    ).resolves.toMatchObject({ outcome: "recorded" });
  });

  it("are known for held rows too, where only one writes a person", () => {
    expect(
      Object.entries(HELD_ROWS).flatMap(([name, does]) =>
        does === "writes a person" ? [name] : [],
      ),
    ).toEqual(["bringIn"]);
  });
});
