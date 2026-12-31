import { beforeEach, describe, expect, it } from "vitest";

import { createRegistry } from "../../../../packages/api/src/admin/imports-migration/activation-registry";
import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import { createImportFileJob } from "../../../../packages/api/src/admin/imports-migration/import-file-job";
import { createImportPlanJob } from "../../../../packages/api/src/admin/imports-migration/import-plan-job";
import { createImportQueries } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import type { CorrectionOwners } from "../../../../packages/api/src/admin/imports-migration/reversal-families";
import { checkTarget } from "../../../../packages/api/src/admin/imports-migration/switch-state";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { deliver, drain } from "../issue-2547/harness";
import {
  change,
  job as jobReader,
  PORTS,
  REGISTRY,
  satisfyAll,
  staff,
  WITHOUT_RECURRING,
} from "../issue-2552/harness";
import {
  confirmHeader,
  MATCHES,
  pressConfirm,
  readImport,
  saved,
  sendFile,
  stage,
  start,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import {
  nextEvent,
  peopleFile,
  recoverImport,
} from "../issue-2557/job-scenarios";
import { memoryWorld } from "../issue-2557/memory-world";
import { routesWith, WORKING_OWNERS } from "./owners";

const LAST_ATTEMPT = 4;
const NO_WAY = "correction_path_missing";

const noWay = { outcome: "refused", code: NO_WAY };

const missing = (...names: string[]) => ({ ...noWay, missing: names });

const registryWith = (owners: CorrectionOwners) =>
  createRegistry({ families: routesWith(owners) });

const portsWith = (owners: CorrectionOwners) => ({
  ...PORTS,
  registry: registryWith(owners),
});

const NOBODY: CorrectionOwners = {
  people: undefined,
  website_content: undefined,
  gift_batches: undefined,
  giving_history: undefined,
  recurring_gifts: undefined,
  notes: undefined,
  interactions: undefined,
  files: undefined,
  applications: undefined,
  care: undefined,
  switch_fields: undefined,
};

const TARGETS: readonly (readonly [string, readonly string[]])[] = [
  ["people_import", ["people"]],
  ["gift_file", ["gift_batches"]],
  ["switch_history_money", ["giving_history"]],
  ["backfill_money", ["giving_history"]],
  ["notes_and_interactions", ["notes", "interactions"]],
  ["missionary_notes", ["notes"]],
  ["files_and_photos", ["files"]],
  ["applications", ["applications"]],
  ["care", ["care"]],
];

let world: World;

beforeEach(() => {
  world = memoryWorld();
});

describe("#2589 switching a kind on", () => {
  it.each(TARGETS)("refuses %s and names %j", async (name, families) => {
    await satisfyAll(world, world.A, name);
    const before = await world.trail();

    await expect(
      change(world, world.A, name, true, { ports: portsWith(NOBODY) }),
    ).resolves.toEqual(missing(...families));
    await expect(world.trail()).resolves.toEqual(before);
    await expect(change(world, world.A, name, true)).resolves.toMatchObject({
      outcome: "changed",
    });
  });

  it("names only the owner whose way is broken", async () => {
    await satisfyAll(world, world.A, "notes_and_interactions");

    await expect(
      change(world, world.A, "notes_and_interactions", true, {
        ports: portsWith({ interactions: undefined }),
      }),
    ).resolves.toEqual(missing("interactions"));
  });

  it("asks for the organization that is switched on", async () => {
    await satisfyAll(world, world.A, "people_import");
    await satisfyAll(world, world.B, "people_import");

    const ports = portsWith({
      people: {
        works: async ({ tenantId }) =>
          await Promise.resolve(tenantId === world.B),
      },
    });

    await expect(
      change(world, world.A, "people_import", true, { ports }),
    ).resolves.toEqual(missing("people"));
    await expect(
      change(world, world.B, "people_import", true, { ports }),
    ).resolves.toMatchObject({ outcome: "changed" });
  });

  it("never refuses the Switch kind for a family", async () => {
    await satisfyAll(world, world.A, "switch");

    await expect(
      change(world, world.A, "switch", true, {
        ports: { ...WITHOUT_RECURRING, registry: registryWith(NOBODY) },
      }),
    ).resolves.toMatchObject({ outcome: "changed" });
  });

  it("switches a kind off while its way is broken", async () => {
    await turnOn(world);

    await expect(
      change(world, world.A, "people_import", false, {
        ports: portsWith(NOBODY),
      }),
    ).resolves.toMatchObject({ outcome: "changed" });
  });

  it("knows the families of every kind and unlock", () => {
    const families = [...REGISTRY.targets.values()].flatMap((rule) =>
      rule.families.length === 0
        ? []
        : [
            [
              rule.target,
              rule.families.map(({ family, records }) => records ?? family),
            ],
          ],
    );

    expect(families).toEqual(TARGETS);
  });
});

describe("#2589 the check that every plan and every write asks", () => {
  it("is off for people and jobs while the way is broken, and on again after", async () => {
    await turnOn(world);
    await turnOn(world, world.B);

    const registry = registryWith({
      people: {
        works: async ({ tenantId }) =>
          await Promise.resolve(tenantId === world.B),
      },
    });

    for (const read of [staff, jobReader]) {
      await expect(
        checkTarget(read(world, world.A), world.A, "people_import", registry),
      ).resolves.toEqual({ on: false, code: NO_WAY });
      await expect(
        checkTarget(read(world, world.B), world.B, "people_import", registry),
      ).resolves.toMatchObject({ on: true });
    }
  });

  it("says that the kind is off before it asks an owner", async () => {
    const asked: string[] = [];

    const registry = registryWith({
      people: {
        works: async ({ tenantId }) => {
          asked.push(tenantId);

          return await Promise.resolve(false);
        },
      },
    });

    await expect(
      checkTarget(staff(world, world.A), world.A, "people_import", registry),
    ).resolves.toEqual({ on: false, code: "not_switched_on" });
    expect(asked).toEqual([]);
  });
});

describe("#2589 a People import whose results nobody could correct", () => {
  const way = { works: true };
  let s: Stage;
  let job: ReturnType<typeof createPeopleImportJob>;

  beforeEach(async () => {
    way.works = true;
    await turnOn(world);
    const base = stage(world);

    const registry = registryWith({
      people: {
        ...WORKING_OWNERS.people,
        works: async () => await Promise.resolve(way.works),
      },
    });

    const ports = { ...base.ports, registry };

    const jobPorts = {
      owners: base.owners,
      access: base.ports.access,
      registry,
    };

    s = {
      ...base,
      ports,
      commands: createImportCommands(ports),
      queries: createImportQueries(ports),
      fileJob: createImportFileJob(jobPorts),
      planJob: createImportPlanJob({ ...jobPorts, match: base.match }),
    };

    job = createPeopleImportJob(jobPorts);
  });

  const runImport = async (id: string) => {
    const confirmed = await pressConfirm(s, id);

    if (confirmed.outcome === "refused" || confirmed.job === undefined) {
      throw new Error("Confirm gave no job");
    }

    await sendJob(confirmed.job, s.planBox.dispatcher);
  };

  const savedRows = async (id: string) => (await world.outcomes(id)).length;

  it("isn't offered and can't be started", async () => {
    way.works = false;

    await expect(s.queries.offeredKinds(s.caller())).resolves.toEqual([]);
    await expect(start(s)).rejects.toThrow(NO_WAY);

    way.works = true;

    await expect(s.queries.offeredKinds(s.caller())).resolves.toMatchObject([
      { kind: "people_import" },
    ]);
  });

  it("isn't checked, and the draft stays as it was", async () => {
    const mapped = await toColumns(s);

    const draft = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(mapped),
        columns: MATCHES,
      }),
    );

    way.works = false;

    await expect(
      s.commands.buildPlan(s.caller(), target(draft)),
    ).resolves.toMatchObject(noWay);
    await expect(readImport(s, draft.id)).resolves.toEqual(draft);
  });

  it("isn't confirmed, and the review stays open", async () => {
    const reviewed = await toReview(s);
    way.works = false;

    await expect(pressConfirm(s, reviewed.id)).resolves.toMatchObject(noWay);
    await expect(readImport(s, reviewed.id)).resolves.toEqual(reviewed);

    way.works = true;

    await expect(pressConfirm(s, reviewed.id)).resolves.toMatchObject({
      outcome: "recorded",
    });
  });

  const goOnWith = async (work: Parameters<typeof drain>[1]) => {
    way.works = true;
    await recoverImport(world, s.planBox);
    await drain(world.work, work, s.planBox);
  };

  it("waits with an uploaded file, and reads it when the way works again", async () => {
    const sent = await sendFile(s, target(await start(s)), peopleFile(2));

    if (sent.outcome === "refused" || sent.job === undefined) {
      throw new Error("The upload gave no job");
    }

    await sendJob(sent.job, s.planBox.dispatcher);
    const { id } = sent.import;
    const waiting = await readImport(s, id);
    way.works = false;

    const event = nextEvent({ box: s.planBox });

    await expect(
      deliver(world.work, s.fileJob, s.planBox, event, LAST_ATTEMPT),
    ).resolves.toEqual({ outcome: "paused" });
    await expect(readImport(s, id)).resolves.toEqual(waiting);

    await goOnWith(s.fileJob);

    await expect(
      confirmHeader(s, await readImport(s, id), 1),
    ).resolves.toMatchObject({ outcome: "recorded" });
  });

  it("waits with a check, and goes on when the way works again", async () => {
    const mapped = await toColumns(s);

    const draft = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(mapped),
        columns: MATCHES,
      }),
    );

    const { id } = await startCheck(s, target(draft));
    way.works = false;
    const event = nextEvent({ box: s.planBox });

    await expect(
      deliver(world.work, s.planJob, s.planBox, event, LAST_ATTEMPT),
    ).resolves.toEqual({ outcome: "paused" });
    await expect(readImport(s, id)).resolves.toMatchObject({
      status: "checking_file",
    });

    await goOnWith(s.planJob);

    await expect(readImport(s, id)).resolves.toMatchObject({
      status: "ready_to_review",
    });
  });

  it("writes nobody while the way is broken, and goes on where it stood", async () => {
    const reviewed = await toReview(s, peopleFile(150), 1);
    await runImport(reviewed.id);

    await deliver(world.work, job, s.planBox, nextEvent({ box: s.planBox }));
    await expect(savedRows(reviewed.id)).resolves.toBe(100);

    way.works = false;
    const event = nextEvent({ box: s.planBox });

    await expect(
      deliver(world.work, job, s.planBox, event, LAST_ATTEMPT),
    ).resolves.toEqual({ outcome: "paused" });
    await expect(savedRows(reviewed.id)).resolves.toBe(100);
    await expect(readImport(s, reviewed.id)).resolves.toMatchObject({
      status: "importing",
    });

    await goOnWith(job);

    await expect(savedRows(reviewed.id)).resolves.toBe(150);
  });

  it("doesn't go on after a stop, and does when the way works again", async () => {
    const reviewed = await toReview(s, peopleFile(150), 1);
    await runImport(reviewed.id);
    await deliver(world.work, job, s.planBox, nextEvent({ box: s.planBox }));

    const ended = await s.commands.end(s.caller(), {
      ...target(await readImport(s, reviewed.id)),
      wish: "stop",
    });

    expect(ended).toMatchObject({ outcome: "recorded" });
    s.planBox.events.splice(0);

    const stopped = await readImport(s, reviewed.id);
    way.works = false;

    await expect(
      s.commands.resume(s.caller(), target(stopped)),
    ).resolves.toMatchObject(noWay);
    await expect(readImport(s, reviewed.id)).resolves.toEqual(stopped);

    way.works = true;
    const resumed = await s.commands.resume(s.caller(), target(stopped));

    if (resumed.outcome === "refused" || resumed.job === undefined) {
      throw new Error("Going on gave no job");
    }

    await sendJob(resumed.job, s.planBox.dispatcher);
    await drain(world.work, job, s.planBox);
    await expect(savedRows(reviewed.id)).resolves.toBe(150);
  });
});
