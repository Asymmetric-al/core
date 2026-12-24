import { z } from "zod";

import type { AccessSubject } from "./data-tools-access";
import type {
  ImportOwners,
  RecordVersion,
  RestrictedMatch,
} from "./import-owners";
import { readSights, seesMatch } from "./record-sight";
import { identifier } from "./telemetry";

export type HoldOwners = Pick<
  ImportOwners,
  "auditRestrictedMatches" | "deceasedAmong" | "sightOf" | "staffAmong"
>;

export interface MatchedRow {
  readonly row: number;
  readonly record: RecordVersion;
}

const flags = z.array(z.boolean());
const accepted = z.array(z.enum(["counted", "already_counted"]));

const answerToEach = <Answer>(
  asked: readonly unknown[],
  answers: readonly Answer[],
): readonly Answer[] => {
  if (answers.length !== asked.length) {
    throw new Error("unexpected_failure");
  }

  return answers;
};

export async function holdRows(
  owners: HoldOwners,
  question: { readonly actingPerson: AccessSubject; readonly importId: string },
  matched: readonly MatchedRow[],
): Promise<ReadonlySet<number>> {
  const { actingPerson } = question;
  const { tenantId, personId: actorId } = actingPerson;
  const importId = identifier(question.importId);
  const recordIds = [...new Set(matched.map(({ record }) => record.id))];
  const asked = { tenantId, recordIds };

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

  const guarded = new Set(
    recordIds.filter((_, index) => isStaff[index] || isDeceased[index]),
  );

  const restricted = matched.filter(
    ({ record }) => !seesMatch({ record_id: record.id }, sights),
  );

  const attempts = restricted.map(({ row, record }): RestrictedMatch => {
    const recordId = identifier(record.id);

    return {
      identity: `${importId}/${row}/${recordId}`,
      tenantId,
      actorId,
      importId,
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
