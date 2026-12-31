import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";

import { canReplace } from "../../../../packages/api/src/admin/imports-migration/column-modes";
import { createImportCommands } from "../../../../packages/api/src/admin/imports-migration/import-commands";
import type {
  ImportCommandPorts,
  ReviewCaller,
} from "../../../../packages/api/src/admin/imports-migration/import-commands";
import type { UploadResult } from "../../../../packages/api/src/admin/imports-migration/import-file-commands";
import { createImportFileJob } from "../../../../packages/api/src/admin/imports-migration/import-file-job";
import type { JobResult } from "../../../../packages/api/src/admin/imports-migration/import-job-request";
import type {
  DuplicateAnswer,
  DuplicateQuestion,
  FilePart,
  FoundWrite,
  ImportedPerson,
  ImportOwners,
  MatchAnswer,
  PersonAnswer,
  PersonEffect,
  PersonFound,
  PersonToFind,
  PersonToMatch,
  PersonToValidate,
  PeopleField,
  RecordSight,
  RestrictedMatch,
  SeenLink,
  ValidationAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { ImportMatch } from "../../../../packages/api/src/admin/imports-migration/import-matcher";
import { createImportQueries } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import { createImportPlanJob } from "../../../../packages/api/src/admin/imports-migration/import-plan-job";
import { readFileValues } from "../../../../packages/api/src/admin/imports-migration/import-file-records";
import { createImportRecords } from "../../../../packages/api/src/admin/imports-migration/import-records";
import type { Saved } from "../../../../packages/api/src/admin/imports-migration/import-records";
import type { ImportSources } from "../../../../packages/api/src/admin/imports-migration/import-sources";
import { createDataToolsAccess } from "../../../../packages/api/src/admin/imports-migration/data-tools-access";
import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type {
  OwnerPorts,
  Refused,
  SourceRecord,
} from "../../../../packages/api/src/admin/imports-migration/source-binding-ports";
import {
  identifier,
  sendJob,
} from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { openImportReview } from "../../../../packages/api/src/identity/tenant-guard";
import {
  clientOf as serviceClient,
  drain,
  outbox,
} from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { dataToolsModule } from "../issue-2548/data-tools-module";
import { createPeopleOwner } from "../issue-2568/people-owner";
import { keepAll, keepMap, pendingWrites } from "../issue-2586/pending-writes";
import type { Snapshot } from "../issue-2586/pending-writes";
import { clientOf, REGISTRY, switchOn } from "../issue-2552/harness";
import type { World as SwitchWorld } from "../issue-2552/harness";
import { memoryCustody } from "../issue-2558/memory-custody";

const NOW = new Date("2027-05-01T09:00:00.000Z");

export const FILE = [
  "Export of 1 May",
  "First name,Last Name,Email,Shoe size,",
  "Ana,Reyes,ana@example.org,38,",
  "Ben,Okoro,,41,",
  "",
  'Cy,"Lindqvist, Jr",cy@example.org,,',
].join("\n");

export const PEOPLE_FIELDS: readonly PeopleField[] = [
  {
    key: "first_name",
    label: "First name",
    cardinality: "single",
    kind: "text",
    required: true,
  },
  {
    key: "last_name",
    label: "Last name",
    cardinality: "single",
    kind: "text",
    required: true,
  },
  {
    key: "email",
    label: "Email",
    cardinality: "multiple",
    kind: "email",
    required: false,
  },
];

export interface StoredOutcome {
  readonly row_number: number;
  readonly outcome:
    | "added"
    | "not_added"
    | "filled_in"
    | "not_filled_in"
    | "kept";
  readonly reason_code: string | null;
  readonly added_record_id: string | null;
  readonly changed_record_id: string | null;
  readonly left_out_fields: readonly string[] | null;
}

export interface StoredCount {
  readonly row_number: number;
  readonly captured_effects: number | null;
}

export interface StoredEffect {
  readonly row_number: number;
  readonly ordinal: number;
  readonly part: string;
  readonly kind: string;
  readonly stays: boolean;
  readonly record_id: string;
  readonly write_id: string | null;
  readonly field_key: string | null;
  readonly item_id: string | null;
  readonly parent_id: string | null;
  readonly written_in: string;
  readonly written_by: string;
  readonly before: {
    readonly state: string;
    readonly type: string | null;
    readonly value: string | null;
    readonly write_id: string | null;
  } | null;
}

export interface StoredCapture {
  readonly counts: readonly StoredCount[];
  readonly effects: readonly StoredEffect[];
}

export interface StoredHold {
  readonly plan_revision: number;
  readonly row_number: number;
  readonly record_id: string;
  readonly record_revision: string;
  state: string;
  readonly prepared_by: string;
}

export interface StoredReview {
  readonly plan_revision: number;
  readonly row_number: number;
  readonly operation_id: string;
  readonly import_revision: number;
  readonly decision: string;
  readonly outcome: string;
  readonly actor_id: string;
  readonly reviewed_at: string;
}

export interface StoredDuplicate {
  readonly row_number: number;
  readonly duplicate_id: string | null;
  readonly duplicate_kind: string | null;
  readonly other_record_id: string | null;
}

export interface StoredActivity {
  readonly sequence: number;
  readonly activity: string;
  readonly operation_id: string;
  readonly actor_id: string;
  readonly import_revision: number | null;
}

export interface StoredAudit {
  readonly id: string;
  readonly action: string;
  readonly actor: string;
  readonly facts: Json;
  readonly ip_address: string | null;
  readonly user_agent: string | null;
}

export const FOLLOWED_IMPORT = [
  "checking_revision",
  "checking_started_at",
  "checking_stopped",
  "confirmed_at",
  "edited_plan_revision",
  "expired_count",
  "fill_in_count",
  "filled_in_count",
  "finished_at",
  "handed_out_to",
  "held_count",
  "id",
  "importing_stopped",
  "kept_count",
  "kept_outcome_count",
  "kept_saved_count",
  "kind",
  "left_out_count",
  "moved_to_kept_count",
  "name",
  "needs_decision_count",
  "needs_fixing_count",
  "new_count",
  "no_change_count",
  "not_filled_in_count",
  "not_written_count",
  "part_saved",
  "plan_revision",
  "prepares",
  "replaced_counts",
  "review_filled_in_count",
  "review_kept_count",
  "review_left_out_count",
  "review_no_change_count",
  "review_not_filled_in_count",
  "review_saved",
  "reviewed_count",
  "revision",
  "row_count",
  "saved_before_resume",
  "status",
  "tenant_id",
  "update_count",
  "updated_at",
  "written_count",
];

export interface World extends SwitchWorld {
  readonly audited: (importId: string) => Promise<readonly StoredAudit[]>;
  readonly activity: (importId: string) => Promise<readonly StoredActivity[]>;
  readonly work: WorkflowWorld;
  readonly receiving: (part: FilePart) => Promise<boolean>;
  readonly needsOf: (importId: string) => Promise<readonly DataToolsKey[]>;
  readonly outcomes: (importId: string) => Promise<readonly StoredOutcome[]>;
  readonly captured: (importId: string) => Promise<StoredCapture>;
  readonly failEffects: (fails: boolean) => Promise<void>;
  readonly personOf: (tenantId: string) => string;
  readonly assignmentOf: (tenantId: string) => ReviewCaller["assignment"];
  readonly addColleague: (
    tenantId: string,
  ) => Promise<ReviewCaller["assignment"]>;
  readonly replaceStaff: (tenantId: string) => Promise<void>;
  readonly addStaff: (
    tenantId: string,
    name: string | null,
  ) => Promise<() => void>;
  readonly endAssignment: (tenantId: string) => Promise<void>;
  readonly limitAssignment: (
    tenantId: string,
    rights: readonly DataToolsKey[],
  ) => Promise<void>;
  readonly heldRows: (importId: string) => Promise<readonly StoredHold[]>;
  readonly heldReviews: (importId: string) => Promise<readonly StoredReview[]>;
  readonly finishAt: (importId: string, moment: Date) => Promise<void>;
  readonly agePlan: (importId: string, hours: number) => Promise<void>;
  readonly loseUpload: (importId: string) => Promise<void>;
  readonly sweepRows: (importId: string, upToRow?: number) => Promise<void>;
  readonly loseRows: (importId: string) => Promise<void>;
  readonly duplicates: (
    importId: string,
  ) => Promise<readonly StoredDuplicate[]>;
  readonly storedPlan: (
    importId: string,
    revision: number,
  ) => Promise<string | undefined>;
  readonly recorded: () => Promise<Json>;
  readonly startFirstImporter: (tenantId: string) => Promise<void>;
  readonly endFirstImporter: (tenantId: string) => Promise<void>;
}

export async function* bodyOf(content: string | Uint8Array) {
  const bytes =
    content instanceof Uint8Array ? content : new TextEncoder().encode(content);

  for (let start = 0; start < bytes.length; start += 7) {
    yield await Promise.resolve(bytes.slice(start, start + 7));
  }
}

interface OwnerAnswers {
  next?: ((person: ImportedPerson) => PersonAnswer | undefined) | undefined;
  matchesNow?: ((person: ImportedPerson) => readonly string[]) | undefined;
  holdersNow?: ((person: ImportedPerson) => readonly string[]) | undefined;
  match?: ((person: PersonToMatch) => MatchAnswer) | undefined;
  find?: ((person: PersonToFind) => PersonFound) | undefined;
  revision?: ((recordId: string) => string | null) | undefined;
  file?:
    | ((
        person: DuplicateQuestion["people"][number],
      ) => DuplicateAnswer | undefined)
    | undefined;
  link?: ((duplicateId: string, viewer: string) => SeenLink) | undefined;
  peopleOf?: ((importId: string, viewer: string) => SeenLink) | undefined;
  personLink?: ((personId: string, viewer: string) => SeenLink) | undefined;
  validate?: ((person: PersonToValidate) => ValidationAnswer) | undefined;
  sight?: ((recordId: string, viewer: string) => RecordSight) | undefined;
  staff?: ((recordId: string) => boolean) | undefined;
  deceased?: ((recordId: string) => boolean) | undefined;
  audit?: ((matches: readonly RestrictedMatch[]) => void) | undefined;
  mayEdit?: ((field: string, person: string) => boolean) | undefined;
  mayRestore?: ((person: string) => boolean) | undefined;
  wrote?: ((identity: string) => FoundWrite | undefined) | undefined;
}

const CHANGED = {
  outcome: "refused",
  code: "changed_since_check",
} as const;

export function ownerDoubles(
  bound?: OwnerPorts,
  storeOrigin?: string,
  receiving?: World["receiving"],
) {
  const { custody, calls, files, put, storeUnchecked, say } = memoryCustody(
    storeOrigin,
    receiving,
  );

  let fields = PEOPLE_FIELDS;
  let policyRevision = "policy-1";
  let catalogRevision = "catalog-1";
  const asked: ImportedPerson[] = [];
  const people = new Map<string, string>();
  const cameFrom = new Map<string, ImportedPerson>();
  const addedWithout = new Map<string, readonly string[]>();
  const addedWith = new Map<string, readonly PersonEffect[]>();
  const broken: boolean[] = [];
  const unrestricted: boolean[] = [];
  const erased = new Set<string>();
  let writing: Promise<unknown> = Promise.resolve();
  const matched: PersonToMatch[] = [];
  const searched: PersonToFind[] = [];
  const filed: DuplicateQuestion[] = [];
  const duplicates = new Map<string, DuplicateAnswer>();
  const validated: PersonToValidate[] = [];
  const reported: RestrictedMatch[] = [];
  const counted = new Map<string, RestrictedMatch>();

  const answers: OwnerAnswers = {};

  const crm = createPeopleOwner(
    bound,
    ({ field, actingPerson }) => {
      const current = fields.find(({ key }) => key === field);

      return (
        current !== undefined &&
        !current.required &&
        canReplace(current) &&
        (answers.mayEdit?.(field, actingPerson.personId) ?? true)
      );
    },
    (field) => fields.find(({ key }) => key === field)?.kind,
  );

  crm.hooks.isProtected = (id, viewer) =>
    !cameFrom.has(id) &&
    (answers.staff?.(id) === true ||
      answers.deceased?.(id) === true ||
      answers.sight?.(id, viewer).sight === "hidden");

  const matchDouble: ImportMatch = async ({ people: wanted }) => {
    matched.push(...wanted);
    await Promise.resolve();

    return wanted.map((person) => answers.match?.(person) ?? { match: "none" });
  };

  const isTaken = async (source: SourceRecord) =>
    bound !== undefined &&
    ((await bound.tombstones.isErased(source)) ||
      (await bound.bindingLookup.bySource(source)).length > 0);

  const isAnotherRow = (person: ImportedPerson, id: string) => {
    const other = cameFrom.get(id);

    return (
      (person.sharedAddress !== undefined || addedWithout.has(id)) &&
      other?.origin.importId === person.origin.importId
    );
  };

  const knownHolderIds = async ({
    sharedAddress,
    binding,
    actingPerson,
  }: ImportedPerson) => {
    const ids = new Set<string>();

    if (!sharedAddress) {
      return ids;
    }

    const { holder } = sharedAddress;

    if (holder.recordId) {
      ids.add(holder.recordId);
    }

    const receipt = people.get(`${actingPerson.tenantId}/${holder.identity}`);

    if (receipt) {
      ids.add(receipt);
    }

    if (bound && binding && holder.sourceId) {
      const matches = await bound.bindingLookup.bySource({
        namespace: binding.namespace,
        recordFamily: binding.recordFamily,
        sourceId: holder.sourceId,
      });

      for (const { target, bindingRole } of matches) {
        if (target.kind === "person" && bindingRole === "person_1") {
          ids.add(target.id);
        }
      }
    }

    return ids;
  };

  const isKnownNow = (person: ImportedPerson, expected: ReadonlySet<string>) =>
    (answers.matchesNow?.(person) ?? []).some(
      (id) =>
        !expected.has(id) &&
        !person.separateFrom.includes(id) &&
        !isAnotherRow(person, id),
    );

  const addedAs = (personId: string): PersonAnswer => {
    const leftOut = addedWithout.get(personId);

    return {
      outcome: "added",
      personId,
      ...(leftOut !== undefined && { leftOut }),
      effects: addedWith.get(personId) ?? [],
    };
  };

  const writePerson = async (person: ImportedPerson): Promise<PersonAnswer> => {
    asked.push(person);

    const given = answers.next?.(person);

    if (given !== undefined) {
      return given;
    }

    const { actingPerson, identity, binding } = person;
    const known = `${actingPerson.tenantId}/${identity}`;
    const before = people.get(known);

    if (before !== undefined) {
      return erased.has(before) ? CHANGED : addedAs(before);
    }

    if ((await crm.hooks.mayWrite?.(person)) === false) {
      return { outcome: "authority_lost" };
    }

    const expected = await knownHolderIds(person);

    if (
      (binding !== undefined && (await isTaken(binding))) ||
      isKnownNow(person, expected)
    ) {
      return CHANGED;
    }

    if (broken.shift() === true) {
      throw new Error("cannot write the person");
    }

    if (person.restrictions.length > 0 && unrestricted.shift() === true) {
      return { outcome: "refused", code: "restriction_not_saved" };
    }

    const shared = person.sharedAddress;

    const holders = answers.holdersNow?.(person) ?? [];

    if (shared) {
      const { holder } = shared;

      if (
        holders.some((id) => !expected.has(id)) ||
        shared.keeps !==
          (holder.identity === identity ||
            (binding !== undefined && holder.sourceId === binding.sourceId))
      ) {
        return CHANGED;
      }
    } else if (
      holders.some(
        (id) => !isAnotherRow(person, id) && !person.separateFrom.includes(id),
      )
    ) {
      return { outcome: "refused", code: "email_taken" };
    }

    const personId = randomUUID();

    if (binding !== undefined) {
      if (bound === undefined) {
        throw new Error("No owner of bindings");
      }

      await bound.bindingCommand.record({
        ...binding,
        target: { kind: "person", id: personId },
      });
    }

    people.set(known, personId);
    cameFrom.set(personId, person);
    addedWith.set(personId, crm.add(personId, person));

    if ((!shared && holders.length > 0) || shared?.keeps === false) {
      addedWithout.set(personId, ["email"]);
    }

    return addedAs(personId);
  };

  const owners: ImportOwners = {
    custody,
    peopleFields: async () =>
      await Promise.resolve({
        catalogRevision,
        policyRevision,
        fields,
      }),
    mayEditFields: async ({ actingPerson, fields: wanted }) => {
      await Promise.resolve();

      return wanted.map(
        (field) => answers.mayEdit?.(field, actingPerson.personId) ?? true,
      );
    },
    findPeople: async ({ people: wanted }) => {
      searched.push(...wanted);
      await Promise.resolve();

      return wanted.map(
        (person) => answers.find?.(person) ?? { found: "nobody" },
      );
    },
    revisionsOf: async ({ recordIds }) => {
      await Promise.resolve();

      return recordIds.map((id) => {
        if (crm.archived.has(id)) {
          return null;
        }

        return answers.revision === undefined ? "r1" : answers.revision(id);
      });
    },
    restorableAmong: async ({ actingPerson, people: wanted }) => {
      await Promise.resolve();

      return wanted.map((id) =>
        answers.mayRestore?.(actingPerson.personId) === false
          ? null
          : crm.restorable(id),
      );
    },
    validate: async ({ people: wanted }) => {
      validated.push(...wanted);
      await Promise.resolve();

      return wanted.map(
        (person) =>
          answers.validate?.(person) ?? { outcome: "accepted", changes: [] },
      );
    },
    sightOf: async ({ personId }, recordIds) => {
      await Promise.resolve();

      return recordIds.map(
        (id) => answers.sight?.(id, personId) ?? { sight: "hidden" },
      );
    },
    staffAmong: async ({ recordIds }) => {
      await Promise.resolve();

      return recordIds.map((id) => answers.staff?.(id) ?? false);
    },
    deceasedAmong: async ({ recordIds }) => {
      await Promise.resolve();

      return recordIds.map((id) => answers.deceased?.(id) ?? false);
    },
    auditRestrictedMatches: async (matches) => {
      await Promise.resolve();
      answers.audit?.(matches);
      reported.push(...matches);

      return matches.map((match) => {
        const isKnown = counted.has(match.identity);

        if (!isKnown) {
          counted.set(match.identity, match);
        }

        return isKnown ? "already_counted" : "counted";
      });
    },
    addPerson: async (person) => {
      const answer = writing.then(async () => await writePerson(person));
      writing = answer.catch(() => undefined);

      return await answer;
    },
    fileDuplicates: async (question) => {
      filed.push(question);
      await Promise.resolve();

      return question.people.map((person) => {
        const known = duplicates.get(person.identity);

        if (known !== undefined) {
          return known;
        }

        const answer =
          answers.file?.(person) ??
          (person.matchedId === undefined
            ? { outcome: "nothing_to_file" }
            : {
                outcome: "filed",
                duplicateId: randomUUID(),
                kind: "possible_duplicate",
                otherId: person.matchedId,
              });

        duplicates.set(person.identity, answer);

        return answer;
      });
    },
    duplicateLinks: async ({ personId }, duplicateIds) => {
      await Promise.resolve();

      return duplicateIds.map(
        (id) =>
          answers.link?.(id, personId) ?? {
            sight: "seen",
            path: `/duplicates/${id}`,
          },
      );
    },
    peopleOf: async ({ personId }, importId) =>
      await Promise.resolve(
        answers.peopleOf?.(importId, personId) ?? {
          sight: "seen",
          path: `/crm/people?import=${importId}`,
        },
      ),
    personLinks: async ({ personId }, personIds) => {
      await Promise.resolve();

      return personIds.map(
        (id) =>
          answers.personLink?.(id, personId) ?? {
            sight: "seen",
            path: `/crm/people/${id}`,
          },
      );
    },
    ...crm.ports,
    writesOf: async ({ actingPerson: { tenantId }, identities }) => {
      await Promise.resolve();

      return identities.map((identity): FoundWrite => {
        const added = people.get(`${tenantId}/${identity}`);

        return (
          answers.wrote?.(identity) ??
          (added === undefined
            ? crm.wrote(`${tenantId}/${identity}`)
            : {
                outcome: "written",
                personId: added,
                leftOut: addedWithout.get(added),
                requested: 1,
                did: ["added"],
                effects: addedWith.get(added) ?? [],
              })
        );
      });
    },
  };

  return {
    owners,
    match: matchDouble,
    calls,
    asked,
    addedWithout,
    matched,
    searched,
    filed,
    duplicates,
    validated,
    reported,
    counted,
    people,
    crm,
    answers,
    files,
    put,
    storeUnchecked,
    say,
    snapshot: keepAll(
      keepMap(people),
      keepMap(cameFrom),
      keepMap(addedWithout),
      keepMap(addedWith),
      crm.snapshot,
    ),
    isErased: (personId: string) => erased.has(personId),
    living: () => [...people.values()].filter((id) => !erased.has(id)),
    erase(personId: string) {
      erased.add(personId);
      crm.gone.add(personId);
    },
    breakNextPerson() {
      broken.push(true);
    },
    breakNextRestriction() {
      unrestricted.push(true);
    },
    offer(next: readonly PeopleField[]) {
      fields = next;
    },
    changeCatalog() {
      catalogRevision = "catalog-2";
    },
    changePolicy() {
      policyRevision = "policy-2";
    },
  };
}

const EVERY_KEY: readonly DataToolsKey[] = [
  "imports.view",
  "imports.prepare",
  "imports.run",
];

export function stage(
  given: World,
  held: readonly DataToolsKey[] = EVERY_KEY,
  bound?: {
    readonly sources: ImportSources;
    readonly owners: OwnerPorts;
    readonly snapshot: Snapshot;
  },
  storeOrigin?: string,
  { transactional = false }: { readonly transactional?: boolean } = {},
) {
  const module12 = dataToolsModule({ ownerGroups: {}, now: NOW });
  const doubles = ownerDoubles(bound?.owners, storeOrigin, given.receiving);

  const pending = pendingWrites(
    doubles.owners,
    bound === undefined
      ? doubles.snapshot
      : keepAll(doubles.snapshot, bound.snapshot),
    async (importId) =>
      new Set(
        (await given.outcomes(importId)).map(({ row_number: row }) => row),
      ),
  );

  const { owners } = transactional ? pending : doubles;

  const world = transactional
    ? { ...given, work: pending.around(given.work) }
    : given;

  const { A } = world;
  const rights = createDataToolsAccess({ ...module12.ports });

  doubles.crm.hooks.mayWrite = async ({ actingPerson, origin }) => {
    const { allowed } = await rights.decideNeeds(
      actingPerson,
      await world.needsOf(origin.importId),
    );

    return allowed;
  };

  const subjectOf = (tenantId: string) => ({
    tenantId: identifier(tenantId),
    personId: identifier(world.personOf(tenantId)),
  });

  const ports: ImportCommandPorts = {
    owners,
    access: module12.ports,
    registry: REGISTRY,
    openReview: (person) => openImportReview(person, serviceClient(world.work)),
  };

  const caller = (tenantId = A): ReviewCaller => ({
    subject: subjectOf(tenantId),
    assignment: world.assignmentOf(tenantId),
    client: clientOf(world.backend, { staffOf: tenantId }),
  });

  const grantAll = () =>
    [A, world.B].flatMap((tenantId) =>
      held.map((key) => ({
        key,
        grant: module12.grant(world.personOf(tenantId), key, { tenantId }),
      })),
    );

  const grants = grantAll();

  const handToColleague = async () => {
    await world.replaceStaff(A);
    grants.push(...grantAll());
  };

  const seat = async (name: string | null) => {
    const sitDown = await world.addStaff(A, name);
    sitDown();
    grants.push(...grantAll());

    return sitDown;
  };

  const take = (taken: DataToolsKey) => {
    for (const { key, grant } of grants) {
      if (key === taken) {
        grant.revoke();
      }
    }
  };

  const limit = (key: DataToolsKey, endsAt: Date) => {
    const tenantId = A;
    take(key);
    grants.push({
      key,
      grant: module12.grant(world.personOf(tenantId), key, {
        tenantId,
        endsAt,
      }),
    });
  };

  const commands = createImportCommands(ports);
  const box = outbox();

  const fileJob = createImportFileJob({
    owners,
    access: module12.ports,
    registry: REGISTRY,
  });

  const planJob = createImportPlanJob({
    owners,
    ...(bound === undefined
      ? { match: doubles.match }
      : { sources: bound.sources }),
    access: module12.ports,
    registry: REGISTRY,
  });

  return {
    world,
    ...doubles,
    owners,
    settle: pending.settle,
    ports,
    planBox: box,
    fileJob,
    planJob,
    commands,
    queries: createImportQueries(ports),
    caller,
    permissions: module12,
    take,
    limit,
    handToColleague,
    seat,
  };
}

export type Stage = ReturnType<typeof stage>;

export function saved(result: Saved | Refused): Saved["import"] {
  if (result.outcome === "refused") {
    throw new Error(result.code);
  }

  return result.import;
}

export async function readImport(
  { caller }: Pick<Stage, "caller">,
  importId: string,
  tenantId?: string,
): Promise<Saved["import"]> {
  const { client, subject } = caller(tenantId);

  const found = await createImportRecords(client, subject.tenantId).read(
    importId,
  );

  if (found.outcome === "refused") {
    throw new Error(found.code);
  }

  return found.import;
}

export async function storedMapping(
  world: World,
  s: Pick<Stage, "caller">,
  importId: string,
) {
  const record = await readImport(s, importId);

  if (record.file === undefined) {
    throw new Error("The import has no file");
  }

  const { assignment, subject } = s.caller();

  const file = await readFileValues(
    openImportReview(assignment, serviceClient(world.work)),
    subject.tenantId,
    importId,
    record.file.id,
  );

  if (file.outcome === "refused" || file.mapping === null) {
    throw new Error("The import has no stored columns");
  }

  return { record, mapping: file.mapping };
}

export async function startCheck(
  { commands, caller, planBox }: Stage,
  request: Json,
) {
  const requested = await commands.buildPlan(caller(), request);
  const record = saved(requested);

  if (!("job" in requested) || requested.job === undefined) {
    throw new Error("The request gave no job");
  }

  await sendJob(requested.job, planBox.dispatcher);

  return record;
}

export async function checkRows(world: Stage, request: Json) {
  const { id } = await startCheck(world, request);
  await drain(world.world.work, world.planJob, world.planBox);

  return await readImport(world, id);
}

export const previewOf = (record: Saved["import"]) => {
  if (!record.file) {
    throw new Error("Missing file");
  }

  return {
    importId: record.id,
    expectedRevision: record.revision,
    fileId: record.file.id,
  };
};

export const target = (record: Saved["import"]) => ({
  operationId: randomUUID(),
  importId: record.id,
  expectedRevision: record.revision,
});

export const start = async ({ commands, caller }: Stage) =>
  saved(
    await commands.start(caller(), {
      operationId: randomUUID(),
      kind: "people_import",
    }),
  );

type Sender = Pick<Stage, "commands" | "caller" | "put">;

export const sendRest = async (
  { commands, caller, put }: Sender,
  place: { readonly importId: string; readonly uploadId: string },
  bytes: Uint8Array,
): Promise<UploadResult> => {
  for (;;) {
    const sent = await commands.nextPart(caller(), place);

    if (sent.outcome === "refused" || sent.upload.finished) {
      return sent;
    }

    const { receivedBytes: from, nextPart } = sent.upload;

    if (
      nextPart === undefined ||
      (await put(
        nextPart.address,
        bytes.slice(from, from + nextPart.byteLength),
      )) !== 200
    ) {
      throw new Error(`No place for the bytes from ${from} on`);
    }
  }
};

export const sendFile = async (
  sender: Sender,
  request: ReturnType<typeof target> & {
    readonly fileName?: string;
    readonly fileType?: string;
  },
  content: string | Uint8Array,
): Promise<UploadResult> => {
  const bytes =
    content instanceof Uint8Array ? content : new TextEncoder().encode(content);

  const begun = await sender.commands.startUpload(sender.caller(), {
    fileName: "people of may.csv",
    fileType: "csv",
    ...request,
    sizeBytes: bytes.length,
  });

  return begun.outcome === "refused" || begun.upload.finished
    ? begun
    : await sendRest(
        sender,
        { importId: request.importId, uploadId: begun.upload.id },
        bytes,
      );
};

export async function readSentFile(
  { world, fileJob, planBox }: Stage,
  sent: UploadResult | JobResult,
) {
  if (sent.outcome !== "refused" && sent.job !== undefined) {
    const others = planBox.events.splice(0);
    await sendJob(sent.job, planBox.dispatcher);
    const read = await drain(world.work, fileJob, planBox);
    planBox.events.push(...others);

    return read;
  }

  return [];
}

export const upload = async (
  world: Stage,
  record: Saved["import"],
  content: string | Uint8Array = FILE,
): Promise<UploadResult> => {
  const sent = await sendFile(world, target(record), content);
  await readSentFile(world, sent);

  return sent;
};

export const readWith = async (
  world: Stage,
  record: Saved["import"],
  separator?: string,
): Promise<JobResult> => {
  const view = await world.queries.readImport(world.caller(), record.id);

  if (view.outcome === "refused") {
    return view;
  }

  const asked = await world.commands.readAgain(world.caller(), {
    readRevision: view.prepared?.file?.readRevision,
    ...target(record),
    uploadId: record.file?.id ?? "",
    ...(separator !== undefined && { separator }),
  });

  await readSentFile(world, asked);

  return asked;
};

export const confirmHeader = async (
  { commands, caller }: Stage,
  record: Saved["import"],
  headerRow = 2,
) =>
  await commands.confirmHeader(caller(), {
    ...target(record),
    headerRow,
    separator: ",",
  });

export const MATCHES = [
  { column: 1, field: "first_name" },
  { column: 2, field: "last_name" },
  { column: 3, field: "email" },
  { column: 4, field: null, reason: "not_needed" },
];

export async function toColumns(
  world: Stage,
  content: string = FILE,
  headerRow = 2,
) {
  const uploaded = saved(await upload(world, await start(world), content));
  const named = await confirmHeader(world, uploaded, headerRow);

  return named.outcome === "refused" && named.code === "separator_needed"
    ? saved(
        await confirmHeader(
          world,
          saved(await readWith(world, uploaded, ",")),
          headerRow,
        ),
      )
    : saved(named);
}

export async function toReview(
  world: Stage,
  content: string = FILE,
  headerRow = 2,
  columns: Json[] = MATCHES,
  source?: Json,
) {
  const mapped = await toColumns(world, content, headerRow);

  const confirmed = saved(
    await world.commands.confirmColumns(world.caller(), {
      ...target(mapped),
      columns,
      ...(source !== undefined && { source }),
    }),
  );

  return await checkRows(world, target(confirmed));
}

export const turnOn = async (world: World, tenantId = world.A) => {
  await switchOn(world, tenantId, "people_import");
};

export async function pressConfirm(
  world: Stage,
  importId: string,
  changes: JsonObject = {},
) {
  const { plan, revision } = await readImport(world, importId);

  return await world.commands.confirm(world.caller(), {
    operationId: randomUUID(),
    importId,
    planRevision: plan?.revision ?? 1,
    expectedRevision: revision,
    ...changes,
  });
}
