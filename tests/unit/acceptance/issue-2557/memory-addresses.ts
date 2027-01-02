import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { Arguments } from "../issue-2552/harness";
import type { Plan, Reviewed, StagedRow } from "./memory-plan";

export interface Link {
  addressKey?: string;
  addressState?: string | undefined;
  basis?: string | undefined;
  seen?: number | undefined;
  chosenBy?: string | undefined;
  relation?: string;
  related?: number;
  personRow?: number;
}

const own = (r: StagedRow) => {
  if (r.addressState !== "open") {
    return r.planned;
  }

  return r.decision === "add_as_new" ? "new" : (r.match_planned ?? "new");
};

const numberOf = (r: StagedRow) => r.content.ordinal;

const value = (r: StagedRow, field: string) =>
  r.content.effects
    .find((e) => e.field === field)
    ?.value.trim()
    .toLowerCase()
    .replaceAll(/\s+/gu, " ");

const nameOf = (r: StagedRow) =>
  [value(r, "first_name"), value(r, "last_name")].filter(Boolean).join(" ");

const agrees = (earlier: StagedRow, later: StagedRow) => {
  const first = value(later, "first_name");
  const whole = nameOf(earlier);

  return (
    first !== undefined &&
    (whole === nameOf(later) ||
      (whole.startsWith(`${first} `) &&
        !whole.slice(first.length + 1).includes(" ")))
  );
};

const fresh = (r: StagedRow) => ["new", "needs_decision"].includes(own(r));

const repeats = (r: StagedRow) =>
  r.relation === "same_person" || r.relation === "same_source_id";

const placed = (r: StagedRow) =>
  ["new", "needs_decision", "fill_in", "kept", "no_change"].includes(own(r));

const schema = z.object({
  sourceRef: z.string(),
  use: z.object({
    fields: z.array(z.object({ kind: z.string(), key: z.string() })),
  }),
});

const changes = z.array(
  z.object({
    kept: z.boolean(),
    field: z.string(),
    result: z.string().optional(),
  }),
);

function wants(r: StagedRow, emails: Set<string>) {
  return (
    fresh(r) ||
    (["fill_in", "kept"].includes(own(r)) &&
      changes
        .parse(r.changes ?? [])
        .some(
          (c) =>
            !c.kept &&
            emails.has(c.field) &&
            c.result?.toLowerCase() === r.addressKey,
        ))
  );
}

const person = (plan: Plan, r: StagedRow) => {
  if (!fresh(r)) {
    return r.record_id;
  }

  if (!repeats(r)) {
    return String(numberOf(r));
  }

  const before = plan.rows.get(r.related ?? 0);

  return own(r) === "needs_decision" || !before || !fresh(before)
    ? String(r.related)
    : null;
};

function roles(
  plan: Plan,
  rows: StagedRow[],
  revision: number,
  chosen?: StagedRow,
  actor?: string,
) {
  const candidates = rows.filter((r) => person(plan, r) !== null);
  const people = new Set(candidates.map((r) => person(plan, r)));
  const taken = candidates.some((r) => r.left_out_fields?.includes("email"));
  const pending = candidates.some((r) => own(r) === "needs_decision");
  let basis = chosen ? "chosen" : undefined;
  let holder = chosen ? person(plan, chosen) : undefined;

  if (!chosen) {
    let best = [...people];

    for (const proof of ["source", "legacy_payer", "source_primary"]) {
      const withProof = best.filter((id) =>
        candidates.some(
          (r) => person(plan, r) === id && r.address_claims?.includes(proof),
        ),
      );

      if (withProof.length === 1) {
        [holder] = withProof;
        basis = proof;
        break;
      }

      if (withProof.length > 1) {
        best = withProof;
      }
    }
  }

  for (const r of rows) {
    const group = own(r);
    const id = person(plan, r);
    delete r.addressState;
    delete r.seen;
    delete r.basis;
    delete r.chosenBy;
    r.planned = group;

    if (id === null || people.size < 2 || (!taken && pending)) {
      continue;
    }

    r.seen = revision;

    if (actor) {
      r.chosenBy = actor;
    }

    if (taken || basis) {
      r.basis = taken ? "in_asym" : basis;
    }

    r.addressState = id === holder ? "holds" : "shares";

    if (taken) {
      r.addressState = "shares";
    } else if (basis === undefined) {
      r.addressState = "open";
    }

    if (r.addressState === "open") {
      r.planned = "needs_decision";
    }
  }
}

const facts = (r: StagedRow) => [
  numberOf(r),
  r.content_key,
  r.source_id,
  own(r),
  r.decision,
  r.record_id,
  r.record_revision,
  r.address_claims,
  r.relation,
  r.related,
];

const inSet = (rows: ReadonlyMap<number, StagedRow>, key: string | undefined) =>
  [...rows.values()].filter(
    (r) => r.addressKey === key && r.addressState !== undefined,
  );

function carry(
  reviewed: Reviewed,
  plan: Plan,
  previous: Plan,
  rows: StagedRow[],
) {
  const now = rows.filter((r) => r.addressState);

  if (!now.length || !now.every((r) => r.addressState === "open")) {
    return;
  }

  const old = inSet(previous.rows, now[0]?.addressKey);

  if (
    !old.every((r) => r.basis === "chosen") ||
    !isDeepStrictEqual(now.map(facts), old.map(facts))
  ) {
    return;
  }

  const { row, decisions } = reviewed;

  const made = decisions.findLast(
    (d) =>
      d.plan_revision === row.reviewed_plan_revision &&
      d.choice === "keeps_address" &&
      old.some(
        (r) => r.addressState === "holds" && numberOf(r) === d.row_number,
      ),
  );

  if (!made) {
    return;
  }

  roles(
    plan,
    rows,
    row.revision + 1,
    plan.rows.get(made.row_number),
    made.actor_id,
  );
  decisions.push({
    ...made,
    plan_revision: row.checking_revision ?? 0,
    revision: row.revision + 1,
    operation_id: row.checking_operation_id ?? "",
    carried_from: made.plan_revision,
  });
}

function relate(rows: StagedRow[]) {
  const words = new Map<string, StagedRow[]>();

  for (const r of rows) {
    if (r.relation && fresh(r)) {
      continue;
    }

    const first = value(r, "first_name");

    if (!first) {
      continue;
    }

    const word = first.split(" ")[0] ?? "";
    const group = words.get(word) ?? [];
    const before = group.find((candidate) => agrees(candidate, r));

    if (
      !r.relation &&
      before &&
      (fresh(r) || !r.record_id || r.record_id !== before.record_id)
    ) {
      r.related = numberOf(before);
      r.relation =
        fresh(r) && fresh(before) && (!r.source_id || !before.source_id)
          ? "same_person"
          : "possible_duplicate";
    }

    if (group.length < 10) {
      group.push(r);
      words.set(word, group);
    }
  }
}

const namesSomebody = (r: StagedRow) => placed(r) || r.reason_code !== null;

const isSamePerson = (one: StagedRow, other: StagedRow) =>
  one.source_id && other.source_id
    ? one.source_id === other.source_id
    : one.addressKey !== undefined &&
      one.addressKey === other.addressKey &&
      (agrees(one, other) || agrees(other, one));

function joinPeople(rows: readonly StagedRow[]) {
  const near = new Map<string, StagedRow[]>();

  const keysOf = ({ source_id: id, addressKey }: StagedRow) => [
    ...(id ? [`id ${id}`] : []),
    ...(addressKey ? [`address ${addressKey}`] : []),
  ];

  for (const r of rows) {
    for (const key of keysOf(r)) {
      near.set(key, [...(near.get(key) ?? []), r]);
    }
  }

  for (const first of rows) {
    const together = first.personRow === undefined ? [first] : [];

    for (const one of together) {
      for (const other of keysOf(one).flatMap((key) => near.get(key) ?? [])) {
        if (
          other !== first &&
          other.personRow === undefined &&
          isSamePerson(one, other)
        ) {
          other.personRow = numberOf(first);
          together.push(other);
        }
      }
    }
  }
}

export function linkRows(
  reviewed: Reviewed,
  plan: Plan,
  touched?: StagedRow[],
) {
  const { row, plans, mappings } = reviewed;
  const { use, sourceRef } = schema.parse(JSON.parse(plan.content));

  const emails = new Set(
    use.fields.filter((f) => f.kind === "email").map((f) => f.key),
  );

  const byId = new Map<string, number>();
  const sets = new Map<string, StagedRow[]>();
  const previous = plans.get(row.reviewed_plan_revision ?? 0);

  for (const r of plan.rows.values()) {
    if (!touched && placed(r) && r.source_id) {
      const earlier = byId.get(r.source_id);

      if (earlier === undefined) {
        byId.set(r.source_id, numberOf(r));
      } else {
        r.relation = "same_source_id";
        r.related = earlier;
      }
    }

    const key = r.content.effects
      .find((e) => emails.has(e.field ?? ""))
      ?.value.normalize("NFKC")
      .trim()
      .toLowerCase();

    if (!key) {
      continue;
    }

    r.addressKey = key;

    if (!wants(r, emails)) {
      continue;
    }

    const set = sets.get(key) ?? [];
    set.push(r);
    sets.set(key, set);
  }

  if (!touched) {
    joinPeople([...plan.rows.values()].filter(namesSomebody));
  }

  const affected = new Set<string | undefined>();

  for (const r of plan.rows.values()) {
    if (
      touched?.some(
        (item) =>
          r === item || (!!item.source_id && r.source_id === item.source_id),
      )
    ) {
      affected.add(r.addressKey);
    }
  }

  for (const [key, rows] of sets) {
    if (touched && !affected.has(key)) {
      continue;
    }

    if (!touched) {
      if (rows.filter((r) => !r.relation).length > 500) {
        return false;
      }

      relate(rows);
    }

    roles(plan, rows, row.revision + 1);

    if (
      !touched &&
      previous &&
      schema.parse(JSON.parse(previous.content)).sourceRef === sourceRef &&
      mappings[(previous.mapping ?? 0) - 1]?.sheet ===
        mappings[(plan.mapping ?? 0) - 1]?.sheet
    ) {
      carry(reviewed, plan, previous, rows);
    }
  }

  return true;
}

export function decideHolder(
  reviewed: Reviewed,
  args: Arguments,
  actor: string,
): number | undefined {
  const { row, plans, decisions } = reviewed;
  const revision = row.plan_revision ?? 0;
  const plan = plans.get(revision);
  const number = z.int().parse(args.p_row_number);
  const chosen = plan?.rows.get(number);

  if (
    !plan ||
    !chosen ||
    revision !== args.p_plan_revision ||
    row.confirmed_at !== null ||
    row.edited_plan_revision === revision ||
    (chosen.addressState !== "open" && chosen.basis !== "chosen")
  ) {
    return undefined;
  }

  const set = inSet(plan.rows, chosen.addressKey);

  if (Math.max(...set.map((r) => r.seen ?? 0)) !== args.p_seen_revision) {
    return undefined;
  }

  roles(plan, set, row.revision + 1, chosen, actor);
  decisions.push({
    plan_revision: revision,
    revision: row.revision + 1,
    choice: "keeps_address",
    row_number: number,
    operation_id: z.string().parse(args.p_operation_id),
    actor_id: actor,
    carried_from: null,
  });

  return 1;
}

export function peers(
  rows: ReadonlyMap<number, StagedRow>,
  r: StagedRow,
  viewer?: string,
  outcomes?: Reviewed["outcomes"],
) {
  if (r.related === undefined && !r.addressState) {
    return { set_records: null, related: null, address: null };
  }

  const set = inSet(rows, r.addressKey);
  const earlier = rows.get(r.related ?? 0);

  let firstRepeat = r;
  let parent = earlier;

  while (
    parent &&
    parent.related !== undefined &&
    parent.related < numberOf(parent) &&
    outcomes?.get(numberOf(firstRepeat))?.reason_code ===
      "same_person_in_file" &&
    outcomes.get(numberOf(parent))?.reason_code === "same_person_in_file"
  ) {
    firstRepeat = parent;
    parent = rows.get(parent.related);
  }

  const origin = parent;

  const previous = (kind: string) => {
    const hasResult = outcomes?.has(numberOf(r));

    if (
      !origin ||
      r.relation === "possible_duplicate" ||
      (!hasResult && fresh(origin))
    ) {
      return null;
    }

    if (hasResult && outcomes?.get(numberOf(origin))?.outcome === "added") {
      return origin === earlier ? null : numberOf(origin);
    }

    return (
      [...rows.values()].find(
        (item) =>
          item.related === numberOf(origin) &&
          item.relation === kind &&
          numberOf(item) < numberOf(firstRepeat) &&
          (hasResult
            ? outcomes?.get(numberOf(item))?.outcome === "added"
            : item.planned === "new"),
      )?.content.ordinal ?? null
    );
  };

  const ids = [
    ...new Set(
      [...set, earlier].flatMap((item) =>
        item?.record_id ? [item.record_id] : [],
      ),
    ),
  ].toSorted();

  return {
    set_records: ids.length ? ids : null,
    related:
      r.related === undefined
        ? null
        : {
            row: r.related,
            group: earlier?.planned,
            first_repeat: numberOf(firstRepeat),
            source_row: previous("same_source_id"),
            email_row: previous("same_person"),
            relation: r.relation,
            same_household:
              !!r.household_key && earlier?.household_key === r.household_key,
          },
    address: r.addressState
      ? {
          state: r.addressState,
          seen: r.seen,
          basis: r.basis ?? null,
          rows: set.length,
          first_rows: set.slice(0, 10).map(numberOf),
          first_groups: set.slice(0, 10).map((item) => item.planned),
          holder_row:
            set.find((item) => item.addressState === "holds")?.content
              .ordinal ?? null,
          yours: r.chosenBy === viewer,
          records: ids,
        }
      : null,
  };
}
