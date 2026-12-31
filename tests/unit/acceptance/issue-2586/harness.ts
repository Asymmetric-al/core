import { expect } from "vitest";

import type { PersonEffect } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { StoredEffect, World } from "../issue-2557/harness";
import { findKnownPeople, idOf } from "../issue-2568/known-people";
import { clearStage } from "../issue-2575/clear-stage";

const receiptOf = ({
  kind,
  record_id: personId,
  write_id: write,
  field_key: field,
  item_id: itemId,
  parent_id: parentId,
  before,
}: StoredEffect) => ({
  kind,
  personId,
  write,
  field: field ?? undefined,
  itemId: itemId ?? undefined,
  parentId: parentId ?? undefined,
  before: before
    ? {
        state: before.state,
        type: before.type ?? undefined,
        value: before.value ?? undefined,
        write: before.write_id ?? undefined,
      }
    : undefined,
});

const placeOf = ({
  write,
  kind,
  personId,
  field,
  itemId,
}: ReturnType<typeof receiptOf> | PersonEffect) =>
  [write, kind, personId, field, itemId].join("/");

const inOrder = <Effect extends ReturnType<typeof receiptOf> | PersonEffect>(
  effects: readonly Effect[],
) => effects.toSorted((a, b) => (placeOf(a) < placeOf(b) ? -1 : 1));

export async function captureStage<Given extends World>(
  world: Given,
  options: Parameters<typeof clearStage>[1] = {},
) {
  const r = await clearStage(world, options);
  const { s } = r;

  if (options.bound === true) {
    findKnownPeople(s, r.people);
  }

  const receipts = async (importId: string) => {
    const identities = [
      ...s.asked,
      ...s.crm.asked.map((each) => each.request),
    ].flatMap(({ origin, identity }) =>
      origin.importId === importId ? [identity] : [],
    );

    const found = await s.owners.writesOf({
      actingPerson: s.caller().subject,
      importId,
      identities: [...new Set(identities)],
    });

    return found.flatMap((each) =>
      each.outcome === "written" ? each.effects : [],
    );
  };

  return {
    ...r,
    receipts,
    captured: async (importId: string) => {
      const stored = await world.captured(importId);
      const written = await receipts(importId);

      expect(inOrder(stored.effects.map(receiptOf))).toEqual(inOrder(written));

      expect(
        stored.counts.map(({ row_number: row, captured_effects: count }) => [
          row,
          count,
        ]),
      ).toEqual(
        stored.counts.map(({ row_number: row }) => [
          row,
          stored.effects.filter((effect) => effect.row_number === row).length,
        ]),
      );

      return stored;
    },
    added: (name: string) => {
      const person = s.asked.find(({ values }) =>
        values.some(
          ({ field, value }) => field === "first_name" && value === name,
        ),
      );

      const id = s.people.get(`${world.A}/${person?.identity ?? ""}`);

      if (id === undefined) {
        throw new Error(`${name} was not added`);
      }

      return id;
    },
    writeOf: (name: string, what: string) =>
      s.crm.personOf(idOf(name)).marks.get(what),
    itemOf: (name: string, field: string, ...values: readonly string[]) =>
      s.crm
        .personOf(idOf(name))
        .marks.get(`item/${JSON.stringify([field, values])}`),
  };
}

export type CaptureStage = Awaited<ReturnType<typeof captureStage>>;
