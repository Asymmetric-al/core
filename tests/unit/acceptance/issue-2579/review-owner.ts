import { randomUUID } from "node:crypto";

import { clientOf } from "../issue-2547/harness";
import { stillMatches } from "../../../../packages/api/src/admin/imports-migration/held-review-job";
import { openHeldReview } from "../../../../packages/api/src/admin/imports-migration/held-review-records";
import { createDataToolsAccess } from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import { isDeepStrictEqual } from "node:util";

import type {
  ReviewBatch,
  ReviewOwners,
} from "../../../../packages/api/src/admin/imports-migration/held-review-job";
import type {
  HeldRefusal,
  ReviewResult,
} from "../../../../packages/api/src/admin/imports-migration/held-review-records";
import type { Anchor } from "../../../../packages/api/src/admin/imports-migration/import-job-records";
import type {
  FoundWrite,
  ImportOwners,
  SharedAddress,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type {
  OwnerPorts,
  SourceRecordBinding,
} from "../../../../packages/api/src/admin/imports-migration/source-binding-ports";
import type { Stage } from "../issue-2557/harness";
import { createPeopleOwner } from "../issue-2568/people-owner";
import type { Asked } from "../issue-2568/people-owner";

export async function guardReview(
  s: Stage,
  { write, review, reviewId }: ReviewBatch,
): Promise<HeldRefusal | "paused" | undefined> {
  const { actingPerson, fence, origin } = write;
  const { tenantId, personId } = actingPerson;
  const { work } = s.world;

  const dispatch = (await work.requests()).find(
    ({ id }) => id === fence.dispatchRequestId,
  );

  const current = await openHeldReview(clientOf(work), {
    tenantId,
    ...fence,
  }).read();

  if (current?.outcome !== "found") {
    throw new Error("The reviewed row is no longer leased");
  }

  if (current.refusal) {
    return current.refusal;
  }

  if (
    dispatch?.subject_type !== "import_review" ||
    dispatch.subject_id !== reviewId ||
    dispatch.tenant_id !== tenantId ||
    current.acting_profile_id !== personId ||
    current.import_id !== origin.importId ||
    current.row.ordinal !== origin.row ||
    current.plan_revision !== fence.planRevision ||
    !isDeepStrictEqual(current, { ...review, was_handed_out: true })
  ) {
    throw new Error("The reviewer, hand-out or target changed");
  }

  const rights = createDataToolsAccess(s.permissions.ports);
  const manage = await rights.decideManage(actingPerson);

  if (!manage.allowed) {
    return manage.reason === "not_held" ? "authority_lost" : "paused";
  }

  if (current.replaces) {
    const replace = await rights.decide(actingPerson, {
      key: "imports.replace_values",
    });

    if (!replace.allowed) {
      return replace.reason === "not_held" ? "replace_not_held" : "paused";
    }
  }

  const id = current.row.record_id;
  const [sight] = await s.owners.sightOf(actingPerson, [id]);

  if (sight?.sight !== "seen") {
    return "person_unavailable";
  }

  if (
    s.crm.gone.has(id) ||
    !(await stillMatches(s.owners, actingPerson, current))
  ) {
    return "held_row_cannot_be_used";
  }

  const fields = current.row.effects
    .filter(({ value }) => value.trim())
    .map(({ field }) => field);

  const editable = await s.owners.mayEditFields({ actingPerson, fields });

  return fields.some((_, index) => !editable[index])
    ? "held_row_has_closed_column"
    : undefined;
}

interface Proof {
  readonly bindings: OwnerPorts;
  readonly guard: (
    batch: ReviewBatch,
  ) => Promise<HeldRefusal | "paused" | undefined>;
  readonly committed: (
    batch: ReviewBatch,
    offered: ReviewResult | undefined,
  ) => Promise<boolean>;
  readonly address?: (batch: ReviewBatch) => SharedAddress | undefined;
}

interface Pending {
  readonly anchor: Anchor;
  readonly importId: string;
  readonly verify: () => Promise<void>;
  checking?: Promise<void> | undefined;
}

async function currentTarget(
  { write, review }: ReviewBatch,
  bindings: OwnerPorts,
) {
  const {
    binding,
    actingPerson: { tenantId },
  } = write;

  const id = review.row.record_id;

  const target = await bindings.survivors.survivorOf(tenantId, {
    kind: "person",
    id,
  });

  if (target.kind !== "person" || target.id !== id) {
    return false;
  }

  if (!binding) {
    return true;
  }

  if (await bindings.tombstones.isErased(binding)) {
    return false;
  }

  const found = await bindings.bindingLookup.bySource(binding);

  if (!found.length) {
    return true;
  }

  const owners = await Promise.all(
    found.map(
      async (item) =>
        await bindings.survivors.survivorOf(tenantId, item.target),
    ),
  );

  return owners.some((person) => person.kind === "person" && person.id === id);
}

export function reviewOwner(s: Pick<Stage, "owners" | "crm">, proof: Proof) {
  const { crm } = s;
  const pending = new Map<string, Pending>();
  const writing = new Set<string>();
  const saved = new Map<string, FoundWrite>();
  const audits: Asked[] = [];
  const locks: ReviewBatch[] = [];
  const shared: SharedAddress[] = [];

  const writesOf: ImportOwners["writesOf"] = async (question) => {
    const known = await s.owners.writesOf(question);

    const {
      actingPerson: { tenantId },
      identities,
    } = question;

    return known.map(
      (answer, index) =>
        saved.get(`${tenantId}/${identities[index]}`) ?? answer,
    );
  };

  const reconcile = async (anchor: Anchor, importId?: string) => {
    for (const [key, item] of pending) {
      if (
        anchor.tenantId !== item.anchor.tenantId ||
        (item.anchor.dispatchRequestId !== anchor.dispatchRequestId &&
          item.importId !== importId)
      ) {
        continue;
      }

      try {
        item.checking ??= item.verify();
        await item.checking;
        pending.delete(key);
      } finally {
        item.checking = undefined;
      }
    }
  };

  const lockBatch: ReviewOwners["lockBatch"] = async (batch) => {
    const { review, write } = batch;
    const { origin, actingPerson, fence } = write;
    const { tenantId } = actingPerson;
    const target = review.row.record_id;
    const anchor = { tenantId, dispatchRequestId: fence.dispatchRequestId };
    const slot = `${tenantId}/${origin.importId}`;
    const fenceKey = `${slot}/${fence.planRevision}/${fence.dispatchRequestId}/${fence.fencingToken}`;
    const { bindings } = proof;

    await reconcile(anchor, origin.importId);

    const address = structuredClone(proof.address?.(batch));

    const check = async () =>
      (await proof.guard(batch)) ??
      (isDeepStrictEqual(address, proof.address?.(batch)) &&
      (await currentTarget(batch, bindings))
        ? undefined
        : "held_row_cannot_be_used");

    const code = await check();

    if (code) {
      return { code };
    }

    if (writing.has(slot)) {
      return { code: "paused" };
    }

    locks.push(batch);
    writing.add(slot);
    const staged: SourceRecordBinding[] = [];

    const copy = createPeopleOwner(
      {
        ...bindings,
        bindingCommand: {
          record: async (binding) => {
            staged.push(binding);

            return await Promise.resolve({ outcome: "recorded", binding });
          },
        },
        bindingLookup: {
          ...bindings.bindingLookup,
          bySource: async (source) => [
            ...(await bindings.bindingLookup.bySource(source)),
            ...staged.filter((binding) => binding.sourceId === source.sourceId),
          ],
        },
      },
      () => false,
      crm.kindOf,
      crm.known,
    );

    const live = crm.personOf(target);
    copy.people.set(target, structuredClone(live));
    let version = live.version;
    let detailCount = live.details.length;

    const retainEdits = () => {
      if (version === live.version) {
        return;
      }

      const stagedPerson = copy.personOf(target);

      for (const [field, value] of live.fields) {
        if (value.changedIn > version) {
          stagedPerson.fields.set(field, value);
          stagedPerson.marks.set(
            `field/${field}`,
            live.marks.get(`field/${field}`) ?? randomUUID(),
          );
        }
      }

      for (const [key, changedIn] of live.staffChangedIn) {
        if (changedIn <= version) {
          continue;
        }

        stagedPerson.staffChangedIn.set(key, changedIn);

        if (key === "household") {
          stagedPerson.households.clear();

          for (const household of live.households) {
            stagedPerson.households.add(household);
          }
        } else {
          for (const [index, detail] of stagedPerson.details.entries()) {
            if (detail.isPrimary && key === `main/${detail.field}`) {
              stagedPerson.details[index] = { ...detail, isPrimary: false };
            }
          }
        }
      }

      stagedPerson.details.push(...live.details.slice(detailCount));
      stagedPerson.version = Math.max(stagedPerson.version, live.version);
      detailCount = live.details.length;
      version = live.version;
    };

    for (const [email, holder] of crm.emails) {
      copy.emails.set(email, holder);
    }

    const portCalls: Asked[] = [];
    let lost: HeldRefusal | "paused" | undefined;

    copy.hooks.before = (asked) => {
      crm.asked.push(asked);
      portCalls.push(asked);
      crm.hooks.before?.(asked);
    };

    copy.hooks.after = (asked) => crm.hooks.after?.(asked);
    copy.hooks.answer = (asked) => crm.hooks.answer?.(asked);
    copy.hooks.mayWrite = async (request) => {
      const asked = portCalls.at(-1);
      const input = asked?.request;

      const id =
        input && ("record" in input ? input.record.id : input.personId);

      if (
        !input ||
        request.reviewedHeldRow !== true ||
        id !== target ||
        !isDeepStrictEqual(request.actingPerson, actingPerson) ||
        !isDeepStrictEqual(request.origin, origin) ||
        !isDeepStrictEqual(request.fence, fence) ||
        ("record" in input &&
          input.record.revision !== review.row.record_revision) ||
        ("revision" in input &&
          input.revision !== review.row.record_revision) ||
        ("binding" in input &&
          (!input.chosen || !isDeepStrictEqual(input.binding, write.binding)))
      ) {
        throw new Error(
          "The owner did not receive the reviewed target and fence",
        );
      }

      retainEdits();
      lost = await check();

      return !lost;
    };

    const finish = async (offered: ReviewResult | undefined) => {
      const verify = async () => {
        const committed = await proof.committed(batch, offered);

        if (!committed || !offered) {
          return;
        }

        for (const binding of staged) {
          const answer = await bindings.bindingCommand.record(binding);

          if (answer.outcome !== "recorded" && answer.outcome !== "existing") {
            throw new Error("A reviewed binding was no longer available");
          }
        }

        retainEdits();
        Object.assign(crm.personOf(target), copy.personOf(target));

        for (const [place, id] of copy.known) {
          crm.known.set(place, id);
        }

        for (const call of portCalls) {
          const { identity } = call.request;
          const found = copy.wrote(`${tenantId}/${identity}`);

          if (found.outcome === "written") {
            saved.set(`${tenantId}/${identity}`, {
              ...found,
              ...(identity === write.identity &&
                "leftOut" in offered &&
                offered.leftOut && { leftOut: offered.leftOut }),
            });
            audits.push(call);
          }
        }

        if (
          address?.keeps === false &&
          "leftOut" in offered &&
          offered.leftOut?.includes("email")
        ) {
          shared.push(address);
        }

        crm.outbox.push(...copy.outbox);
      };

      pending.set(fenceKey, { anchor, importId: origin.importId, verify });

      try {
        await reconcile(anchor);
      } finally {
        writing.delete(slot);
      }
    };

    return {
      ports: { ...s.owners, ...copy.ports, writesOf },
      ...(address && { sharedAddress: address }),
      finish,
      check: async () => lost ?? (await check()),
    };
  };

  const owners: ReviewOwners = { ...s.owners, lockBatch, reconcile };

  return { owners, locks, pending, saved, audits, shared, writesOf };
}
