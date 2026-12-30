import { z } from "zod";

import type { AccessSubject } from "./data-tools-access";
import type {
  ImportOwners,
  RecordSight,
  RecordVersion,
  RestrictedMatch,
} from "./import-owners";
import type { PlanSource } from "./import-plan-records";
import { readSights, seesMatch } from "./record-sight";
import type { Sights } from "./record-sight";
import { identifier } from "./telemetry";

export type HoldOwners = Pick<
  ImportOwners,
  "auditRestrictedMatches" | "deceasedAmong" | "sightOf" | "staffAmong"
>;

export type ProtectionOwners = Omit<HoldOwners, "auditRestrictedMatches">;

export interface MatchedRow {
  readonly row: number;
  readonly record: RecordVersion;
}

interface HoldQuestion {
  readonly actingPerson: AccessSubject;
  readonly importId: string;
  readonly source: PlanSource;
}

const flags = z.array(z.boolean());
const accepted = z.array(z.enum(["counted", "already_counted"]));

const identityOf = (parts: readonly (number | string)[]) =>
  parts.map((part) => encodeURIComponent(part)).join("/");

const answerToEach = <Answer>(
  asked: readonly unknown[],
  answers: readonly Answer[],
): readonly Answer[] => {
  if (answers.length !== asked.length) {
    throw new Error("unexpected_failure");
  }

  return answers;
};

async function readProtection(
  owners: ProtectionOwners,
  actingPerson: AccessSubject,
  recordIds: readonly string[],
) {
  const asked = { tenantId: actingPerson.tenantId, recordIds };

  const [sights, staff, deceased] = await Promise.all([
    readSights(
      owners,
      actingPerson,
      recordIds.map((id) => ({ record_id: id })),
    ),
    owners.staffAmong(asked),
    owners.deceasedAmong(asked),
  ]);

  const isStaff = answerToEach(recordIds, flags.parse(staff));
  const isDeceased = answerToEach(recordIds, flags.parse(deceased));

  return {
    sights,
    guarded: new Set(
      recordIds.filter((_, index) => isStaff[index] || isDeceased[index]),
    ),
  };
}

export async function protectionAmong(
  owners: ProtectionOwners,
  actingPerson: AccessSubject,
  recordIds: readonly string[],
): Promise<{
  readonly isSeen: (id: string) => boolean;
  readonly isProtected: (id: string) => boolean;
  readonly sights: Sights;
}> {
  const { sights, guarded } =
    recordIds.length === 0
      ? { sights: new Map<string, RecordSight>(), guarded: new Set<string>() }
      : await readProtection(owners, actingPerson, recordIds);

  const isSeen = (id: string) => seesMatch({ record_id: id }, sights);

  return {
    isSeen,
    isProtected: (id) => guarded.has(id) || !isSeen(id),
    sights,
  };
}

export async function protectedAmong(
  owners: ProtectionOwners,
  actingPerson: AccessSubject,
  recordIds: readonly string[],
): Promise<ReadonlySet<string>> {
  const { isProtected } = await protectionAmong(
    owners,
    actingPerson,
    recordIds,
  );

  return new Set(recordIds.filter(isProtected));
}

export async function holdRows(
  owners: HoldOwners,
  { actingPerson, source, ...asking }: HoldQuestion,
  matched: readonly MatchedRow[],
): Promise<ReadonlySet<number>> {
  const { tenantId, personId: actorId } = actingPerson;
  const importId = identifier(asking.importId);
  const fileId = identifier(source.file_id);
  const mappingVersion = source.mapping_version;
  const recordIds = [...new Set(matched.map(({ record }) => record.id))];

  const { sights, guarded } = await readProtection(
    owners,
    actingPerson,
    recordIds,
  );

  const restricted = matched.filter(
    ({ record }) => !seesMatch({ record_id: record.id }, sights),
  );

  const attempts = restricted.map(({ row, record }): RestrictedMatch => {
    const recordId = identifier(record.id);

    return {
      identity: identityOf([
        importId,
        actorId,
        fileId,
        mappingVersion,
        source.catalog_revision,
        source.policy_revision,
        row,
        recordId,
      ]),
      tenantId,
      actorId,
      importId,
      fileId,
      mappingVersion,
      row,
      recordId,
    };
  });

  answerToEach(
    attempts,
    accepted.parse(await owners.auditRestrictedMatches(attempts)),
  );

  return new Set(
    [
      ...restricted,
      ...matched.filter(({ record }) => guarded.has(record.id)),
    ].map(({ row }) => row),
  );
}
