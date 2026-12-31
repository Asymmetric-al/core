import { createHash } from "node:crypto";

import type {
  MatchAnswer,
  PersonValue,
  RecordSight,
  ValidationAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { ReviewGroup } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import type { Stage } from "../issue-2557/harness";

export const HEADER = "First name,Last Name,Email,Shoe size";

interface Kind {
  readonly group: ReviewGroup;
  readonly match: MatchAnswer["match"];
  readonly line?: (name: string) => string;
}

export const KINDS = {
  Fresh: { group: "new", match: "none" },
  Bare: { group: "needs_fixing", match: "none", line: (name) => `${name},,,` },
  Sum: { group: "needs_fixing", match: "none", line: () => "Total,,,120" },
  Refused: { group: "needs_fixing", match: "none" },
  Wrong: { group: "needs_fixing", match: "matched" },
  Same: { group: "no_change", match: "matched" },
  Filled: { group: "fill_in", match: "matched" },
  Edited: { group: "kept", match: "matched" },
  Mailbox: { group: "needs_decision", match: "uncertain" },
  Taken: { group: "needs_decision", match: "uncertain" },
  Loose: { group: "needs_decision", match: "uncertain" },
  Held: { group: "held", match: "matched" },
  Unfit: { group: "needs_decision", match: "uncertain" },
  Stuck: { group: "needs_decision", match: "uncertain" },
  Neither: { group: "needs_fixing", match: "uncertain" },
  Alone: { group: "needs_fixing", match: "uncertain" },
  Gone: { group: "left_out", match: "left_out" },
} as const satisfies Readonly<Record<string, Kind>>;

export type KindName = keyof typeof KINDS;

export const KIND_NAMES = [
  "Fresh",
  "Bare",
  "Sum",
  "Refused",
  "Wrong",
  "Same",
  "Filled",
  "Edited",
  "Mailbox",
  "Taken",
  "Loose",
  "Held",
  "Unfit",
  "Stuck",
  "Neither",
  "Alone",
  "Gone",
] as const satisfies readonly KindName[];

export const personName = (kind: KindName, index: number) => `${kind}${index}x`;

const lineOf = (kind: KindName, index: number) => {
  const name = personName(kind, index);
  const known: Kind = KINDS[kind];

  return (
    known.line?.(name) ??
    `${name},Reyes,${name.toLowerCase()}@file.example.org,38`
  );
};

export const fileOf = (kinds: readonly KindName[]) =>
  [HEADER, ...kinds.map((kind, index) => lineOf(kind, index + 2))].join("\n");

export const recordIdOf = (name: string) => {
  const digest = createHash("sha256").update(name).digest("hex");

  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    `4${digest.slice(13, 16)}`,
    `8${digest.slice(17, 20)}`,
    digest.slice(20, 32),
  ].join("-");
};

const firstName = (values: readonly PersonValue[]) =>
  values.find(({ field }) => field === "first_name")?.value ?? "";

const isKind = (values: readonly PersonValue[], ...kinds: KindName[]) =>
  kinds.some((kind) => new RegExp(`^${kind}\\d`).test(firstName(values)));

export const NOW_VALUE = "now-only@asym.example.org";

export function knownPeople(s: Pick<Stage, "answers">) {
  const revisions = new Map<string, string>();
  const hidden = new Map<string, RecordSight>();
  const staff = new Set<string>();
  const deceased = new Set<string>();

  const recordOf = (values: readonly PersonValue[]) => {
    const id = recordIdOf(firstName(values));

    return { id, revision: revisions.get(id) ?? "r1" };
  };

  s.answers.match = ({ values }): MatchAnswer => {
    if (isKind(values, "Held")) {
      const record = recordOf(values);
      staff.add(record.id);

      return { match: "matched", by: "owner_rule", record };
    }

    if (isKind(values, "Gone")) {
      return { match: "left_out" };
    }

    if (isKind(values, "Mailbox", "Unfit", "Stuck", "Neither")) {
      return {
        match: "uncertain",
        reason: "shared_mailbox",
        record: recordOf(values),
      };
    }

    if (isKind(values, "Taken")) {
      return {
        match: "uncertain",
        reason: "email_in_use",
        record: recordOf(values),
      };
    }

    if (isKind(values, "Loose", "Alone")) {
      return { match: "uncertain", reason: "uncertain_match" };
    }

    return isKind(values, "Same", "Filled", "Edited", "Wrong")
      ? {
          match: "matched",
          by: isKind(values, "Same") ? "source_id" : "owner_rule",
          record: recordOf(values),
        }
      : { match: "none" };
  };

  s.answers.validate = ({ values, record }): ValidationAnswer => {
    if (
      isKind(values, "Refused", "Wrong", "Neither", "Alone") ||
      isKind(values, record === undefined ? "Unfit" : "Stuck")
    ) {
      return { outcome: "refused", fields: ["email"] };
    }

    if (record === undefined || isKind(values, "Same")) {
      return { outcome: "accepted", changes: [] };
    }

    const result = isKind(values, "Filled")
      ? "result@asym.example.org"
      : `${firstName(values).toLowerCase()}@asym.example.org`;

    return {
      outcome: "accepted",
      changes: isKind(values, "Edited")
        ? [{ field: "email", kept: true }]
        : [{ field: "email", kept: false, result }],
    };
  };

  s.answers.staff = (recordId) => staff.has(recordId);
  s.answers.deceased = (recordId) => deceased.has(recordId);

  s.answers.sight = (recordId): RecordSight =>
    hidden.get(recordId) ?? {
      sight: "seen",
      label: `Person ${recordId.slice(0, 8)}`,
      now: [{ field: "email", value: NOW_VALUE }],
    };

  return {
    show: (name: string) => {
      hidden.delete(recordIdOf(name));
    },
    joinStaff: (name: string) => {
      staff.add(recordIdOf(name));
    },
    leaveStaff: (name: string) => {
      staff.delete(recordIdOf(name));
    },
    markDeceased: (name: string) => {
      deceased.add(recordIdOf(name));
    },
    changeRecord: (name: string) => {
      revisions.set(recordIdOf(name), "r2");
    },
    hide: (name: string, sight?: RecordSight) => {
      hidden.set(recordIdOf(name), sight ?? { sight: "hidden" });
    },
  };
}
