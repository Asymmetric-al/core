import { isDeepStrictEqual } from "node:util";

import type { RpcClient } from "@asym/database/types";
import { importProfiles } from "@asym/lib/import/profiles";
import { NonRetriableError } from "inngest";
import { z } from "zod";

import { createActingPersonCarrier } from "./acting-person";
import type { ActingWork, ImportJob, JobAuthority } from "./acting-person";
import type { ActivationRegistry } from "./activation-registry";
import type { AccessPorts, AccessSubject } from "./data-tools-access";
import { lockedAmong } from "./field-rights";
import {
  giveUpHeldReview,
  openHeldReview,
  readHeldReview,
  ReviewLeaseLostError,
} from "./held-review-records";
import type {
  HeldRefusal,
  ReviewResult,
  ReviewWork,
} from "./held-review-records";
import { protectionAmong } from "./hold-rule";
import { findImportPeople, importRevisions } from "./import-matcher";
import type { Anchor } from "./import-job-records";
import type {
  BoundWrite,
  ImportOwners,
  ImportWrite,
  SharedAddress,
} from "./import-owners";
import { LIVE_IMPORT_SOURCES, openSource } from "./import-sources";
import type { ImportSources } from "./import-sources";
import { runImportsStep } from "./job-step";
import { bindingOf } from "./people-import-job";
import { confirmedAddress, reviewPlan } from "./held-review-row";
import type { ReviewPlan } from "./held-review-row";
import { applyImportRow } from "./row-writer";
import type { FillInOwners } from "./row-writer";
import { matchedIdentities, planIdentity } from "./row-writes";
import { namespaceOf } from "./source-namespaces";
import { reviewedReplacements, writtenAmong } from "./write-gate";
import type { GateOwners } from "./write-gate";
import { checkTarget, jobSwitchReader, NO_SWITCH_PAUSE } from "./switch-state";
import type { SwitchPause } from "./switch-state";
import { identifier, signalImportFailure } from "./telemetry";
import type { TelemetryPorts } from "./telemetry";

export interface ReviewBatch {
  readonly reviewId: string;
  readonly write: BoundWrite;
  readonly review: ReviewWork;
}

export interface ReviewOwners extends Pick<
  ImportOwners,
  | "staffAmong"
  | "deceasedAmong"
  | "sightOf"
  | "revisionsOf"
  | "peopleFields"
  | "mayEditFields"
  | "findPeople"
> {
  readonly reconcile: (anchor: Anchor) => Promise<void>;
  readonly lockBatch: (batch: ReviewBatch) => Promise<
    | { readonly code: HeldRefusal | "paused" }
    | {
        readonly ports: FillInOwners & GateOwners;
        readonly sharedAddress?: SharedAddress;
        readonly check: () => Promise<HeldRefusal | "paused" | undefined>;
        readonly finish: (offered: ReviewResult | undefined) => Promise<void>;
      }
  >;
}

export interface HeldReviewJobPorts {
  readonly owners?: ReviewOwners;
  readonly sources?: ImportSources;
  readonly access?: AccessPorts;
  readonly registry?: ActivationRegistry;
  readonly telemetry?: TelemetryPorts;
  readonly switchPause?: SwitchPause;
}

const MANAGE = [
  { key: "imports.view" },
  { key: "imports.prepare" },
  { key: "imports.run" },
] as const;

const factsOf = (ref: Anchor) => ({
  tenantId: identifier(ref.tenantId),
  requestId: identifier(ref.dispatchRequestId),
});

const asReviewer = (
  job: Pick<ReviewWork, "tenant_id" | "acting_profile_id" | "replaces">,
): JobAuthority => ({
  actingPerson: {
    tenantId: identifier(job.tenant_id),
    personId: identifier(job.acting_profile_id),
  },
  needs: job.replaces ? [...MANAGE, { key: "imports.replace_values" }] : MANAGE,
});

type Writing = Extract<ReviewPlan, { chunk: object }>;

const moved = z.union([
  z
    .instanceof(Error)
    .refine((failure) => failure.message === "crm_people_moved"),
  z.object({ code: z.literal("CRM01") }),
]);

type Part = Awaited<ReturnType<ImportJob["processChunk"]>>;

interface Ready {
  readonly owners: ReviewOwners;
  readonly current: ReviewWork;
  readonly plan: ReviewPlan;
  readonly source: ReturnType<typeof openSource> | undefined;
}

export async function stillMatches(
  owners: Pick<ReviewOwners, "findPeople" | "revisionsOf">,
  actingPerson: AccessSubject,
  review: ReviewWork,
) {
  const { row, review_email_match: expected } = review;

  const [revision] = await importRevisions(owners, {
    tenantId: actingPerson.tenantId,
    recordIds: [row.record_id],
  });

  if (!revision) {
    return false;
  }

  const values = row.effects.filter(({ value }) => value.trim() !== "");

  const emails = values.filter(({ field }) =>
    review.use.fields.some(
      ({ key, kind }) => key === field && kind === "email",
    ),
  );

  if (!expected || emails.length !== 1) {
    return !expected && emails.length === 0;
  }

  const [match] = await findImportPeople(owners, {
    actingPerson,
    importId: review.import_id,
    people: [{ row: row.ordinal, values }],
  });

  if (!match || expected.marked !== (match.found === "shared_mailbox")) {
    return false;
  }

  if (match.found === "nobody") {
    return expected.ids.length === 0;
  }

  const records = match.found === "one_person" ? [match.record] : match.records;

  return (
    records.some(
      ({ id, revision: now }) => id === row.record_id && now === revision,
    ) &&
    isDeepStrictEqual(
      records.map(({ id }) => id).sort(),
      [...expected.ids].sort(),
    )
  );
}

async function applyReviewedRow(
  owners: ReviewOwners,
  source: ReturnType<typeof openSource> | undefined,
  work: ActingWork,
  actingPerson: AccessSubject,
  review: ReviewWork,
  { chunk, row }: Writing,
  records: ReturnType<typeof openHeldReview>,
  authority: () => Promise<HeldRefusal | "paused" | undefined>,
) {
  const importId = identifier(review.import_id);
  const identity = planIdentity(importId, work.planRevision, row.ordinal);

  const binding =
    review.source_id === null
      ? undefined
      : await bindingOf(importId, actingPerson, source, review.source_id);

  const write: ImportWrite = {
    identity,
    actingPerson,
    reviewedHeldRow: true,
    origin: { kind: "import", importId, row: row.ordinal },
    fence: {
      dispatchRequestId: work.dispatchRequestId,
      fencingToken: work.fencingToken,
      planRevision: work.planRevision,
    },
  };

  let batch: Awaited<ReturnType<ReviewOwners["lockBatch"]>>;

  try {
    batch = await owners.lockBatch({
      reviewId: work.subject.id,
      write: { ...write, binding, chosen: true },
      review,
    });
  } catch (error) {
    if (moved.safeParse(error).success) {
      return await records.settle({ code: "held_row_cannot_be_used" });
    }

    throw error;
  }

  const release = async (code: HeldRefusal | "paused") =>
    code === "paused"
      ? { paused: true as const }
      : await records.settle({ code });

  if ("code" in batch) {
    return await release(batch.code);
  }

  let offered: ReviewResult | undefined;

  try {
    const { ports, sharedAddress } = batch;

    if (!confirmedAddress(review, sharedAddress)) {
      return await release("held_row_cannot_be_used");
    }

    const question = { actingPerson, importId };
    const reviewed = reviewedReplacements(chunk, row, identity);

    const known = await writtenAmong(
      ports,
      question,
      matchedIdentities(chunk.use, identity),
      reviewed,
    );

    if (known.size > 0) {
      throw new Error("temporarily_unavailable");
    }

    const result = await applyImportRow(ports, {
      write: { ...write, ...(sharedAddress && { sharedAddress }) },
      chosen: true,
      chunk,
      row,
      known,
      reviewed,
      isProtected: false,
      prepared: async () => ({ binding, separateFrom: [] }),
    });

    const denied = (await authority()) ?? (await batch.check());

    if (denied || result.isLost) {
      return await release(denied ?? "authority_lost");
    }

    if (result.locked) {
      return await release("held_row_has_closed_column");
    }

    const { outcome } = result;

    if (!outcome || !("matched" in outcome)) {
      throw new Error("unexpected_failure");
    }

    offered = outcome;

    return await records.settle(outcome);
  } catch (error) {
    if (!offered && moved.safeParse(error).success) {
      return await release("held_row_cannot_be_used");
    }

    throw error;
  } finally {
    await batch.finish(offered);
  }
}

export function createHeldReviewJob({
  owners,
  sources = LIVE_IMPORT_SOURCES,
  access,
  registry,
  telemetry,
  switchPause = NO_SWITCH_PAUSE,
}: HeldReviewJobPorts = {}): ImportJob {
  const switchState = async (client: RpcClient, ref: Anchor) => {
    if (await switchPause(ref.tenantId)) {
      return "paused";
    }

    const state = await checkTarget(
      jobSwitchReader(client, ref.dispatchRequestId),
      ref.tenantId,
      "people_import",
      registry,
    );

    if (state.on) {
      return "on";
    }

    return state.code === "not_switched_on" ? "not_switched_on" : "paused";
  };

  const openRecords = (
    client: RpcClient,
    anchor: Anchor & { fencingToken: number },
  ) => ({
    ...openHeldReview(client, anchor),
    switchState: async () => await switchState(client, anchor),
  });

  const carrier = createActingPersonCarrier({
    access,
    telemetry,
    openRecords,
    readAuthority: async (
      ref,
      client,
    ): Promise<JobAuthority | "paused" | undefined> => {
      const job = await readHeldReview(client, ref);

      if (!ref.actorId || ref.subject.type !== "import_review") {
        return undefined;
      }

      if (job?.outcome === "completed") {
        return {
          actingPerson: {
            tenantId: identifier(ref.tenantId),
            personId: identifier(ref.actorId),
          },
          needs: MANAGE,
          isStopping: true,
        };
      }

      if (job?.outcome !== "found" || job.acting_profile_id !== ref.actorId) {
        return undefined;
      }

      const state = await switchState(client, ref);

      if (!owners || state === "paused") {
        return "paused";
      }

      const reviewer = asReviewer(job);

      if (job.refusal || state === "not_switched_on") {
        return { ...reviewer, isStopping: true };
      }

      const { authority: held } = await carrier.checkAuthority(
        ref.tenantId,
        reviewer,
      );

      return held === "unknown"
        ? "paused"
        : { ...reviewer, isStopping: held === "lost" };
    },
  });

  const authority = async (
    actingPerson: AccessSubject,
    replaces: boolean,
  ): Promise<HeldRefusal | "paused" | undefined> => {
    const check = async (needs: JobAuthority["needs"]) =>
      (
        await carrier.checkAuthority(actingPerson.tenantId, {
          actingPerson,
          needs,
        })
      ).authority;

    const manage = await check(MANAGE);

    if (manage !== "intact") {
      return manage === "unknown" ? "paused" : "authority_lost";
    }

    if (replaces) {
      const replace = await check([{ key: "imports.replace_values" }]);

      if (replace !== "intact") {
        return replace === "unknown" ? "paused" : "replace_not_held";
      }
    }

    return undefined;
  };

  const prepare = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    records: ReturnType<typeof openRecords>,
  ): Promise<Part | Ready> => {
    if (!owners) {
      return { paused: true };
    }

    const current = await records.read();

    if (
      current?.outcome !== "found" ||
      current.acting_profile_id !== actingPerson.personId ||
      work.chunkSize !== 1 ||
      work.subject.type !== "import_review"
    ) {
      return { stopped: "job_request_refused" };
    }

    if (current.refusal !== null) {
      return await records.settle({ code: current.refusal });
    }

    if (current.plan_revision !== work.planRevision) {
      return { stopped: "job_request_refused" };
    }

    const state = await records.switchState();

    if (state !== "on") {
      return state === "paused"
        ? { paused: true }
        : await records.settle({ code: state });
    }

    const denied = await authority(actingPerson, current.replaces);

    if (denied) {
      return denied === "paused"
        ? { paused: true }
        : await records.settle({ code: denied });
    }

    const { row } = current;

    const sight = await protectionAmong(owners, actingPerson, [row.record_id]);

    if (!sight.isSeen(row.record_id)) {
      return await records.settle({ code: "person_unavailable" });
    }

    const locked = await lockedAmong(
      owners,
      actingPerson,
      row.effects
        .filter(({ value }) => value.trim() !== "")
        .map(({ field }) => ({ key: field })),
    );

    if (
      locked.length > 0 ||
      row.withheld_restrictions.length > 0 ||
      current.required_fields.some((key) => row.withheld.includes(key))
    ) {
      return await records.settle({ code: "held_row_has_closed_column" });
    }

    const { fields } = await owners.peopleFields(actingPerson);
    const plan = reviewPlan(current, fields);

    try {
      if (!plan || !(await stillMatches(owners, actingPerson, current))) {
        return await records.settle({ code: "held_row_cannot_be_used" });
      }
    } catch (error) {
      if (moved.safeParse(error).success) {
        return await records.settle({ code: "held_row_cannot_be_used" });
      }

      throw error;
    }

    const source = current.namespace
      ? openSource(sources, {
          id: current.namespace.id,
          namespace: namespaceOf(current.namespace),
        })
      : undefined;

    if (source && current.source_id !== null) {
      const binding = await source.lookUp(
        { tenantId: actingPerson.tenantId, actorId: actingPerson.personId },
        current.source_id,
      );

      if (binding.outcome === "refused") {
        return { paused: true };
      }

      if (
        binding.outcome === "erased" ||
        (binding.outcome === "bound" &&
          !binding.targets.some(
            ({ target }) =>
              target.kind === "person" && target.id === row.record_id,
          ))
      ) {
        return await records.settle({ code: "held_row_cannot_be_used" });
      }
    }

    return { owners, current, plan, source };
  };

  const apply = async (
    work: ActingWork,
    actingPerson: AccessSubject,
    records: ReturnType<typeof openRecords>,
    ready: Ready,
  ): Promise<Part> => {
    const { current, plan, source } = ready;
    const handed = await records.handOut();

    if (
      handed?.outcome !== "found" ||
      handed.acting_profile_id !== actingPerson.personId
    ) {
      return { stopped: "job_request_refused" };
    }

    if (handed.refusal !== null) {
      return await records.settle({ code: handed.refusal });
    }

    if (!isDeepStrictEqual(current, handed)) {
      return await records.settle({ code: "held_row_cannot_be_used" });
    }

    const permitted = async () => {
      const state = await records.switchState();

      return state === "on"
        ? await authority(actingPerson, current.replaces)
        : state;
    };

    const accessNow = await permitted();

    if (accessNow) {
      return accessNow === "paused"
        ? { paused: true }
        : await records.settle({ code: accessNow });
    }

    if ("result" in plan) {
      return await records.settle(plan.result);
    }

    return await applyReviewedRow(
      ready.owners,
      source,
      work,
      actingPerson,
      current,
      plan,
      records,
      permitted,
    );
  };

  return {
    subjectType: "import_review",
    mismatchReason: carrier.mismatchReason,
    sendsWaiting: true,
    waitingSubject: { type: "import" },
    onGivenUp: async (ref, client, token) => {
      const failure = await giveUpHeldReview(client, ref, token);

      if (failure) {
        signalImportFailure(
          telemetry,
          ref.tenantId,
          failure.import_id,
          failure.code,
        );
      }
    },
    boundaryCheck: async (ref, client) => {
      await runImportsStep(
        factsOf(ref),
        async () => await owners?.reconcile(ref),
        telemetry,
      );

      const boundary = await carrier.boundaryCheck(ref, client);

      return "reason" in boundary && boundary.reason === "authority_lost"
        ? await carrier.boundaryCheck(ref, client)
        : boundary;
    },
    limits: async (ref, client) => {
      const job = await runImportsStep(
        factsOf(ref),
        async () => await readHeldReview(client, ref),
        telemetry,
      );

      if (job?.outcome === "completed") {
        return {
          chunkSize: 1,
          leaseSeconds: importProfiles.current("staff-import").leaseSeconds,
        };
      }

      if (job?.outcome !== "found" || job.acting_profile_id !== ref.actorId) {
        throw new NonRetriableError("job_request_refused");
      }

      const { leaseSeconds } = importProfiles.exact(
        job.profile_id,
        job.profile_version,
      );

      return { chunkSize: 1, leaseSeconds };
    },
    processChunk: carrier.actingStep(async (work, actingPerson, records) => {
      const step = async <Answer>(run: () => Promise<Answer>) => {
        const answer = await runImportsStep(
          factsOf(work),
          async () => {
            try {
              return await run();
            } catch (error) {
              if (error instanceof ReviewLeaseLostError) {
                return error;
              }

              throw error;
            }
          },
          telemetry,
        );

        if (answer instanceof ReviewLeaseLostError) {
          await work.renew();

          throw new Error("unexpected_failure");
        }

        return answer;
      };

      const ready = await step(
        async () => await prepare(work, actingPerson, records),
      );

      if (!("plan" in ready)) {
        return ready;
      }

      await work.renew();

      return await step(
        async () => await apply(work, actingPerson, records, ready),
      );
    }),
  };
}
