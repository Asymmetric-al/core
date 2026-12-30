import { createHash } from "node:crypto";

import { canReplace } from "./column-modes";
import type { ColumnUse } from "./column-use";
import type { AccessSubject } from "./data-tools-access";
import { findImportPeople, importRevisions } from "./import-matcher";
import type {
  FieldChange,
  ImportOwners,
  PersonFound,
  PersonToValidate,
  PersonValue,
  PlanQuestion,
  ValidationAnswer,
} from "./import-owners";
import { ADDITION_WORDS, columnsLeftOut, REASON_WORDS } from "./import-words";
import {
  bringsServiceAddress,
  inOrder,
  planForRow,
  validated,
} from "./matched-plan";
import type { Sights } from "./record-sight";
import type { HeldRow } from "./review-records";
import { hiddenFieldsIn } from "./row-cells";
import type { KnownFields } from "./row-cells";
import { changesOf, isAlone } from "./row-changes";
import type { ShownChange } from "./row-changes";
import { restrictionsOf } from "./row-writes";

export interface HeldPlanRow extends Pick<
  HeldRow,
  "row" | "record_id" | "cells"
> {
  readonly record_revision: string;
  readonly prior_request_id: string | null;
  readonly effects: readonly PersonValue[];
  readonly household_rows: number;
  readonly has_source_id: boolean;
  readonly withheld: readonly string[];
  readonly withheld_restrictions: readonly string[];
  readonly address_from_service: boolean;
}

export interface HeldReviewPage {
  readonly actingPerson: AccessSubject;
  readonly importId: string;
  readonly planRevision: number;
  readonly use: ColumnUse;
  readonly required_fields: readonly string[];
  readonly left_out_fields: readonly string[];
  readonly sights: Sights;
  readonly fields: KnownFields;
  readonly closed: ReadonlySet<number>;
  readonly locked?: ReadonlySet<string>;
  readonly rows: readonly HeldPlanRow[];
}

export type HeldReviewPlan =
  | {
      readonly eligible: false;
      readonly code: "held_row_cannot_be_used" | "held_row_has_closed_column";
    }
  | {
      readonly eligible: true;
      readonly changes: readonly ShownChange[];
      readonly notes: readonly string[];
      readonly pending: readonly FieldChange[];
      readonly replaces: number;
      readonly emailMatch?: PersonToValidate["emailMatch"];
      readonly previewId: string;
    };

type PlanOwners = Pick<ImportOwners, "findPeople" | "revisionsOf" | "validate">;

const unusable = { eligible: false, code: "held_row_cannot_be_used" } as const;

const closedColumn = {
  eligible: false,
  code: "held_row_has_closed_column",
} as const;

interface Candidate {
  readonly held: HeldPlanRow;
  readonly currentRevision: string;
  readonly person: PersonToValidate;
  readonly hidden: ReadonlySet<string>;
  readonly keys: ReadonlySet<string>;
  readonly email: string | undefined;
  readonly omitted: readonly string[];
}

function prepare(
  page: HeldReviewPage,
  held: HeldPlanRow,
  currentRevision: string,
): Candidate | Extract<HeldReviewPlan, { eligible: false }> {
  const {
    use,
    fields,
    required_fields: required,
    left_out_fields: leftOut,
  } = page;

  const hidden = new Set([
    ...hiddenFieldsIn(held.cells, page.closed),
    ...(page.locked ?? []),
  ]);

  const omitted = new Set(held.withheld);

  const values = held.effects.filter(({ field, value }) => {
    if (value.trim() === "" || use.clear?.includes(field)) {
      return false;
    }

    if (leftOut.includes(field)) {
      omitted.add(field);
    }

    return !omitted.has(field);
  });

  const keys = new Set(values.map(({ field }) => field));

  if (
    held.withheld_restrictions.length > 0 ||
    restrictionsOf(use, held.effects).some((key) => omitted.has(key)) ||
    required.some((key) => omitted.has(key)) ||
    values.some(({ field }) => hidden.has(field))
  ) {
    return closedColumn;
  }

  const replace = use.replace?.filter((key) => keys.has(key)) ?? [];

  for (const key of keys) {
    const field = fields.get(key);
    const original = use.fields.find((item) => item.key === key);

    if (
      !field ||
      field.kind !== original?.kind ||
      field.partOf !== original.partOf ||
      (replace.includes(key) && !canReplace(field))
    ) {
      return unusable;
    }
  }

  const hasSource = use.fields.some(
    ({ key, kind }) => kind === "source_id" && keys.has(key),
  );

  const emails = values.filter(
    ({ field }) => fields.get(field)?.kind === "email",
  );

  if (held.has_source_id !== hasSource || emails.length > 1) {
    return unusable;
  }

  return {
    held,
    currentRevision,
    hidden,
    keys,
    email: emails[0]?.field,
    omitted: [...omitted].filter((key) => !hidden.has(key) && fields.has(key)),
    person: {
      row: held.row,
      record: { id: held.record_id, revision: held.record_revision },
      values,
      ...(replace.length > 0 && { replace }),
    },
  };
}

function proofFor(
  { held, currentRevision }: Candidate,
  found: PersonFound,
): PersonToValidate["emailMatch"] {
  if (found.found === "nobody") {
    return { ids: [], marked: false };
  }

  const records = found.found === "one_person" ? [found.record] : found.records;
  const target = records.find(({ id }) => id === held.record_id);

  if (target?.revision !== currentRevision) {
    return undefined;
  }

  return {
    ids: records.map(({ id }) => id).sort(),
    marked: found.found === "shared_mailbox",
  };
}

async function checkedPeople(
  owners: PlanOwners,
  { actingPerson, importId, people }: PlanQuestion<PersonToValidate>,
): Promise<ReadonlyMap<number, ValidationAnswer>> {
  try {
    return await validated(owners, { actingPerson, importId, people });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "crm_people_moved") {
      throw error;
    }

    if (people.length === 1) {
      return new Map();
    }

    const middle = Math.floor(people.length / 2);

    const check = (part: readonly PersonToValidate[]) =>
      checkedPeople(owners, { actingPerson, importId, people: part });

    return new Map([
      ...(await check(people.slice(0, middle))),
      ...(await check(people.slice(middle))),
    ]);
  }
}

function preview(
  { use, fields, sights, importId, planRevision, actingPerson }: HeldReviewPage,
  { held, currentRevision, person, hidden, keys, omitted, email }: Candidate,
  checked: ValidationAnswer | undefined,
): HeldReviewPlan {
  const sight = sights.get(held.record_id);

  if (
    sight?.sight !== "seen" ||
    checked?.outcome !== "accepted" ||
    checked.leftOut !== undefined ||
    checked.changes.some(
      ({ field, kept }) =>
        !keys.has(field) ||
        (field === email && !kept && person.emailMatch?.ids.length !== 0),
    )
  ) {
    return unusable;
  }

  const answer = planForRow(use, {
    effects: person.values,
    householdRows: held.household_rows,
  }).asMatch(checked);

  if (answer?.outcome !== "accepted") {
    return unusable;
  }

  const pending = answer.changes;

  const cells = held.cells.filter(
    ({ field, value }) =>
      field !== null && keys.has(field) && value.trim() !== "",
  );

  const row = { ...held, cells, changes: pending };
  const changes = changesOf(row, sights, fields, hidden, false, hidden);

  if (changes === undefined) {
    return unusable;
  }

  const service = bringsServiceAddress(
    {
      ...use,
      fromAddressService: held.address_from_service || use.fromAddressService,
    },
    person.values,
  );

  const notes = [
    ...(service ? [REASON_WORDS.address_from_service.happened] : []),
    ...(isAlone(row, fields, hidden) ? [ADDITION_WORDS.householdAlone] : []),
    ...(omitted.length > 0 ? [columnsLeftOut(omitted.length)] : []),
  ];

  const previewId = createHash("sha256")
    .update(
      JSON.stringify([
        actingPerson.tenantId,
        actingPerson.personId,
        importId,
        planRevision,
        held.prior_request_id,
        held.household_rows,
        person,
        cells,
        currentRevision,
        sight.label,
        sight.doNotContact === true,
        sight.now.filter(({ field }) => keys.has(field)),
        omitted,
        changes,
        notes,
        pending,
      ]),
    )
    .digest("hex");

  return {
    eligible: true,
    changes,
    notes,
    pending,
    replaces: pending.filter((change) => !change.kept && change.replaces)
      .length,
    ...(person.emailMatch && { emailMatch: person.emailMatch }),
    previewId,
  };
}

export async function planHeldRows(
  owners: PlanOwners,
  page: HeldReviewPage,
): Promise<ReadonlyMap<number, HeldReviewPlan>> {
  const { actingPerson, importId, sights } = page;
  const plans = new Map<number, HeldReviewPlan>();

  const rows = page.rows.filter(
    (row) => sights.get(row.record_id)?.sight === "seen",
  );

  if (rows.length === 0) {
    return plans;
  }

  const revisions = inOrder(
    rows,
    await importRevisions(owners, {
      tenantId: actingPerson.tenantId,
      recordIds: rows.map(({ record_id }) => record_id),
    }),
  );

  const candidates: Candidate[] = [];

  for (const held of rows) {
    const revision = revisions.get(held.row);
    const candidate = revision ? prepare(page, held, revision) : unusable;

    if ("eligible" in candidate) {
      plans.set(held.row, candidate);
    } else {
      candidates.push(candidate);
    }
  }

  const people = candidates.flatMap(({ email, person: { row, values } }) =>
    email === undefined ? [] : [{ row, values }],
  );

  const found = inOrder(
    people,
    await findImportPeople(owners, { actingPerson, importId, people }),
  );

  const ready = candidates.flatMap((candidate) => {
    if (candidate.email === undefined) {
      return [candidate];
    }

    const { person } = candidate;
    const match = found.get(person.row);
    const emailMatch = match && proofFor(candidate, match);

    if (!emailMatch) {
      plans.set(person.row, unusable);

      return [];
    }

    return [{ ...candidate, person: { ...person, emailMatch } }];
  });

  const answers = await checkedPeople(owners, {
    actingPerson,
    importId,
    people: ready.map(({ person }) => person),
  });

  for (const candidate of ready) {
    const { row } = candidate.held;
    plans.set(row, preview(page, candidate, answers.get(row)));
  }

  return plans;
}
