import { randomUUID } from "node:crypto";

import { expect } from "vitest";

import { createHeldReview } from "../../../../packages/api/src/admin/imports-migration/held-review";
import { createHeldReviewJob } from "../../../../packages/api/src/admin/imports-migration/held-review-job";
import type { ReviewBatch } from "../../../../packages/api/src/admin/imports-migration/held-review-job";
import type { ReviewResult } from "../../../../packages/api/src/admin/imports-migration/held-review-records";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { recordedTelemetry } from "../issue-2545/harness";
import { deliver, drain as drainWorkflow, outbox } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import type { Stage, World } from "../issue-2557/harness";
import { nextEvent } from "../issue-2557/job-scenarios";
import { boundSources } from "../issue-2569/people";
import { giveLevel, listHeld } from "./held-review";
import { guardReview, reviewOwner } from "./review-owner";

export type Committed<Given extends World> = (
  world: Given,
  batch: ReviewBatch,
  offered: ReviewResult | undefined,
) => Promise<boolean>;

export async function reviewStage<
  Given extends World,
  Import extends Stage & { id: string },
>(world: Given, s: Import, committed: Committed<Given>, planRevision = 1) {
  await s.seat("Ada Moss");
  giveLevel(s);
  const bindings = boundSources();

  const owner = reviewOwner(s, {
    bindings: bindings.owners,
    guard: async (batch) => await guardReview(s, batch),
    committed: async (batch, offered) => await committed(world, batch, offered),
  });

  const telemetry = recordedTelemetry();

  const job = createHeldReviewJob({
    owners: owner.owners,
    sources: bindings.sources,
    access: s.permissions.ports,
    registry: REGISTRY,
    telemetry: telemetry.ports,
  });

  const box = outbox();
  const commands = createHeldReview(s.ports);

  const select = async (...numbers: number[]) => {
    const page = await listHeld(s, s.id, { changes: { planRevision } });

    if (page.outcome === "refused") {
      throw new Error(page.code);
    }

    const items = numbers.map((row) => {
      const shown = page.rows.find((item) => item.row === row);
      expect(shown?.choices).toEqual(["bring_in", "leave_out"]);

      if (!shown?.previewId) {
        throw new Error("Missing preview");
      }

      return { row, previewId: shown.previewId };
    });

    return {
      importId: s.id,
      operationId: randomUUID(),
      planRevision,
      choice: "bring_in",
      items,
    };
  };

  const press = async (
    request: Awaited<ReturnType<typeof select>>,
    caller = s.caller(),
  ) => await commands.bringIn(caller, request, {});

  const start = async (request: Awaited<ReturnType<typeof select>>) => {
    const answer = await press(request);
    expect(answer).toMatchObject({ outcome: "recorded", refused: [] });

    if (answer.outcome === "refused" || !answer.job) {
      throw new Error("A new review must dispatch work");
    }

    await sendJob(answer.job, box.dispatcher);

    return answer.job;
  };

  return {
    world,
    s,
    select,
    press,
    start,
    commands,
    owner,
    telemetry,
    box,
    run: async (event = nextEvent({ box }), work = world.work) =>
      await deliver(work, job, box, event),
    drain: async () => await drainWorkflow(world.work, job, box),
  };
}
