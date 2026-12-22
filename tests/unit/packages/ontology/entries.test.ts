import { describe, expect, it } from "vitest";

import { Constants } from "../../../../packages/database/types/supabase.generated";
import * as ontology from "../../../../packages/ontology/src/index";

interface Entry {
  id: string;
  label: string;
  notSameAs: readonly string[];
}

function pointersToNothing(entries: readonly Entry[]): string[] {
  const ids = new Set(entries.map(({ id }) => id));

  return entries.flatMap(({ id, notSameAs }) =>
    notSameAs
      .filter((target) => !ids.has(target))
      .map((target) => `${id} -> ${target}`),
  );
}

function sharedNames(entries: readonly Entry[]): string[] {
  const taken = new Map<string, Set<number>>();

  for (const [index, { id, label }] of entries.entries()) {
    for (const name of [id, label]) {
      const key = name.trim().toLowerCase();
      taken.set(key, (taken.get(key) ?? new Set()).add(index));
    }
  }

  return [...taken].flatMap(([key, owners]) => (owners.size > 1 ? [key] : []));
}

function unusedEntries(
  entries: readonly Entry[],
  usedIds: readonly string[],
): string[] {
  const used = new Set(usedIds);

  return entries.flatMap(({ id }) => (used.has(id) ? [] : [id]));
}

const crmConcepts: readonly Entry[] = ontology.CRM_IDENTITY_CONCEPTS;

const linkableIds: readonly string[] =
  Constants.public.Enums.crm_link_entity_type;

const extra: Entry = { id: "probe", label: "Probe", notSameAs: [] };

describe("the lists @asym/ontology exports", () => {
  it("are all checked below: a new list joins these checks in the change that adds it", () => {
    const lists = Object.entries(ontology)
      .filter(([, value]) => Array.isArray(value))
      .map(([name]) => name);

    expect(lists).toEqual(["CRM_IDENTITY_CONCEPTS"]);
    expect(crmConcepts).toHaveLength(17);
  });
});

describe("no entry points to something missing", () => {
  it("holds for the CRM's concepts", () => {
    expect(pointersToNothing(crmConcepts)).toEqual([]);
  });

  it("names the entry and the missing target when it is broken", () => {
    const broken = [...crmConcepts, { ...extra, notSameAs: ["nowhere"] }];

    expect(pointersToNothing(broken)).toEqual(["probe -> nowhere"]);
  });

  it("names every pointer to an entry that was taken out", () => {
    const broken = crmConcepts.filter(({ id }) => id !== "household");

    expect(pointersToNothing(broken)).toEqual([
      "crm_person -> household",
      "organization -> household",
    ]);
  });
});

describe("no two entries of a kind share a name", () => {
  it("holds for the CRM's concepts", () => {
    expect(sharedNames(crmConcepts)).toEqual([]);
  });

  it.each([
    ["an id", { ...extra, id: "household" }, "household"],
    ["a label", { ...extra, label: "Donor profile" }, "donor profile"],
    [
      "a label in other capitals",
      { ...extra, label: "CRM PERSON" },
      "crm person",
    ],
  ])("names %s that is taken twice", (_name, twin, shared) => {
    expect(sharedNames([...crmConcepts, twin])).toEqual([shared]);
  });
});

describe("every entry is used", () => {
  it("holds for the CRM's concepts: a CRM link can store each one", () => {
    expect(unusedEntries(crmConcepts, linkableIds)).toEqual([]);
  });

  it("names an entry that nothing uses", () => {
    expect(unusedEntries([...crmConcepts, extra], linkableIds)).toEqual([
      "probe",
    ]);
  });
});
