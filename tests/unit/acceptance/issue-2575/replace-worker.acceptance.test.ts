import type { JsonObject } from "@asym/database/types";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { dataOf } from "../issue-2547/harness";
import type { World as Workflow } from "../issue-2547/harness";
import { failingOnce, recoverImport } from "../issue-2557/job-scenarios";
import { memoryWorld } from "../issue-2557/memory-world";
import { FIELDS, SINGLE_FIELDS } from "../issue-2568/known-people";
import { fieldFilled, fieldReplaced } from "../issue-2586/receipts";
import { REPLACE, replaceStage } from "./replace-stage";

const object = z.record(z.string(), z.json());

async function confirmed({
  chosen = true,
  employer = "New place",
  current = "Old place",
}: {
  chosen?: boolean;
  employer?: string;
  current?: string;
} = {}) {
  const r = await replaceStage(memoryWorld());
  const id = r.people.know("Ana", { employer: current });

  const { id: importId } = await r.plan([
    { first_name: "Ana", employer, phone: "555-0198" },
  ]);

  if (chosen) {
    await r.replacing(importId, "employer");
  }

  await r.start(importId);

  return { ...r, id, importId, person: r.s.crm.personOf(id) };
}

const tampered = (
  work: Workflow,
  change: (use: JsonObject) => JsonObject,
): Workflow => ({
  ...work,
  rpc: async (name, args) => {
    const answer = await work.rpc(name, args);

    if (name !== "read_import_chunk") {
      return answer;
    }

    const chunk = dataOf(answer);

    return { data: { ...chunk, use: change(object.parse(chunk.use)) } };
  },
});

describe("#2575 applying a checked Replace column", () => {
  it("changes only the reviewed field and adds a contact under the same actor and fence", async () => {
    const { s, id, person, importId, work } = await confirmed();
    await work();

    expect(person.fields.get("employer")?.value).toBe("New place");
    expect(person.details).toContainEqual(
      expect.objectContaining({ field: "phone", values: ["555-0198"] }),
    );
    expect(s.crm.asked).toMatchObject([
      {
        port: "replacePersonFields",
        request: {
          actingPerson: s.caller().subject,
          record: { id, revision: "r1" },
          origin: { kind: "import", importId, row: 2 },
          fence: { planRevision: 2 },
          replacements: [{ field: "employer", value: "New place" }],
          additions: [{ field: "phone", add: "contact" }],
        },
      },
    ]);
    expect(s.crm.asked[0]?.request.fence.fencingToken).toBeGreaterThan(0);
    expect(s.crm.outbox).toEqual([]);
  });

  it("stops before any part of the row when Replace was revoked after Confirm", async () => {
    const { s, person, work } = await confirmed();
    s.take(REPLACE);
    const { tenantId, personId } = s.caller().subject;
    s.permissions.grant(personId, "imports.clear_values", { tenantId });
    await expect(work()).resolves.toMatchObject([
      { outcome: "stopped", reason: "authority_lost" },
    ]);

    expect(s.crm.asked).toEqual([]);
    expect(person.details).toEqual([]);
    expect(person.fields.get("employer")?.value).toBe("Old place");
  });

  it("omits a newly locked field and still adds the contact", async () => {
    const { s, person, work } = await confirmed();
    s.answers.mayEdit = (field) => field !== "employer";
    await work();

    expect(person.fields.get("employer")?.value).toBe("Old place");
    expect(person.details).toHaveLength(1);
    expect(s.crm.asked).toMatchObject([
      { port: "fillInPerson", request: { additions: [{ add: "contact" }] } },
    ]);
  });

  it("keeps a later staff edit but still adds a new contact", async () => {
    const { s, id, person, work, importId } = await confirmed();
    s.crm.hooks.before = () => s.crm.edit(id, "employer", "Staff edit");
    await work();

    expect(person.fields.get("employer")?.value).toBe("Staff edit");
    expect(person.details).toHaveLength(1);
    await expect(s.world.outcomes(importId)).resolves.toMatchObject([
      { row_number: 2, outcome: "kept" },
    ]);
  });

  it.each(["phone", "missing"])(
    "rejects a plan that also requests Replace for %s",
    async (field) => {
      const { s, world, work } = await confirmed();

      const asksForMore = tampered(world.work, (use) => ({
        ...use,
        replace: ["employer", field],
      }));

      await expect(work(asksForMore)).rejects.toThrow("job_request_refused");
      expect(s.crm.asked).toEqual([]);
    },
  );

  it.each(["", "Old place"])(
    "leaves the stored value alone for %j and uses the ordinary contact port",
    async (employer) => {
      const { s, work, person } = await confirmed({ employer });
      await work();
      expect(person.fields.get("employer")?.value).toBe("Old place");
      expect(s.crm.asked).toMatchObject([
        { port: "fillInPerson", request: { additions: [{ add: "contact" }] } },
      ]);
    },
  );

  it("fills an empty field in a Replace column through the ordinary port", async () => {
    const { s, work, person } = await confirmed({ current: "" });
    await work();
    expect(person.fields.get("employer")?.value).toBe("New place");
    expect(s.crm.asked).toMatchObject([
      {
        port: "fillInPerson",
        request: { additions: [{ add: "empty_field" }, { add: "contact" }] },
      },
    ]);
  });

  it("requires Replace even if no populated value would change", async () => {
    const { s, work } = await confirmed({ current: "" });
    s.limit(REPLACE, s.permissions.ports.now());
    await expect(work()).resolves.toMatchObject([
      { outcome: "stopped", reason: "authority_lost" },
    ]);
    expect(s.crm.asked).toEqual([]);
  });

  it("refuses a field that has become multi-valued since Review", async () => {
    const { s, work } = await confirmed();
    s.offer(
      [...FIELDS, ...SINGLE_FIELDS].map((field) =>
        field.key === "employer"
          ? { ...field, cardinality: "multiple" }
          : field,
      ),
    );
    await expect(work()).rejects.toThrow("job_request_refused");
    expect(s.crm.asked).toEqual([]);
  });

  it("replays one owner receipt when recording the outcome failed", async () => {
    const { s, world, work, person, importId } = await confirmed();

    await expect(
      work(failingOnce(world.work, "record_import_outcomes", "before")),
    ).rejects.toThrow("unexpected_failure");
    await expect(s.world.outcomes(importId)).resolves.toEqual([]);
    expect(person.fields.get("employer")?.value).toBe("New place");
    const written = structuredClone(person);

    await recoverImport(s.world, s.planBox);
    await work();

    expect(person).toEqual(written);
    const [first, second] = s.crm.asked;
    expect(second?.request.identity).toBe(first?.request.identity);
    expect(second?.request.fence.fencingToken).toBeGreaterThan(
      first?.request.fence.fencingToken ?? 0,
    );
    await expect(s.world.outcomes(importId)).resolves.toMatchObject([
      { row_number: 2, outcome: "filled_in" },
    ]);
  });

  it("records the earlier write on recovery after the Replace permission ends", async () => {
    const { s, world, work, importId } = await confirmed();
    await expect(
      work(failingOnce(world.work, "record_import_outcomes", "before")),
    ).rejects.toThrow("unexpected_failure");
    s.take(REPLACE);
    await recoverImport(s.world, s.planBox);
    await work();

    expect(s.crm.asked).toHaveLength(1);
    await expect(s.world.outcomes(importId)).resolves.toMatchObject([
      { row_number: 2, outcome: "filled_in" },
    ]);
  });

  it.each([
    { current: "", chosen: false, fieldKeys: ["phone", "employer"] },
    { current: "Old place", chosen: true, fieldKeys: ["phone", "employer"] },
    { current: "Old place", chosen: true, fieldKeys: ["employer", "employer"] },
    { current: "Old place", chosen: true, fieldKeys: ["employer", "unknown"] },
  ] as const)(
    "rejects an incorrect recovery receipt for $fieldKeys (on Replace: $chosen)",
    async ({ fieldKeys, ...setup }) => {
      const { s, world, work, id, importId } = await confirmed(setup);
      await expect(
        work(failingOnce(world.work, "record_import_outcomes", "before")),
      ).rejects.toThrow("unexpected_failure");
      s.answers.wrote = () => ({
        outcome: "written",
        personId: id,
        requested: 2,
        fieldKeys,
        did: ["replaced", "added"],
        effects: [
          fieldReplaced(id, fieldKeys[0]),
          fieldFilled(id, fieldKeys[1]),
        ],
      });
      s.take("imports.run");
      await recoverImport(s.world, s.planBox);
      await work();

      expect(s.crm.asked).toHaveLength(1);
      await expect(s.world.outcomes(importId)).resolves.toEqual([]);
    },
  );

  it("refuses to record a response that says the contact was replaced", async () => {
    const { s, world, work, id, importId } = await confirmed();

    await expect(
      work(world.work, {
        ...s.owners,
        replacePersonFields: async () =>
          await Promise.resolve({
            outcome: "answered",
            bindingSaved: false,
            fields: [
              { field: "phone", did: "replaced" },
              { field: "employer", did: "added" },
            ],
            effects: [fieldReplaced(id, "phone"), fieldFilled(id, "employer")],
          }),
      }),
    ).rejects.toThrow("unexpected_failure");
    await expect(s.world.outcomes(importId)).resolves.toEqual([]);
  });

  it("rejects a replacement that was never selected on the frozen plan", async () => {
    const { s, world, work } = await confirmed();

    const selectsNothing = tampered(
      world.work,
      ({ replace: _, ...use }) => use,
    );

    await expect(work(selectsNothing)).rejects.toThrow("job_request_refused");
    expect(s.crm.asked).toEqual([]);
  });
});
