import { describe, expect, it } from "vitest";
import { z } from "zod";

import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { dataOf, drain } from "../issue-2547/harness";
import type { World as Workflow } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import { pressConfirm, stage, toReview, turnOn } from "../issue-2557/harness";
import { failingOnce, recoverImport } from "../issue-2557/job-scenarios";
import { memoryWorld } from "../issue-2557/memory-world";
import { csv, FIELDS, knownPeople } from "../issue-2568/known-people";

const object = z.record(z.string(), z.json());

async function confirmed({
  replace = ["employer"],
  employer = "New place",
  current = "Old place",
}: {
  replace?: string[];
  employer?: string;
  current?: string;
} = {}) {
  const world = memoryWorld();
  await turnOn(world);

  const s = stage(world, [
    "imports.view",
    "imports.prepare",
    "imports.run",
    "imports.replace_values",
  ]);

  const id = knownPeople(s).know("Ana", { employer: current });

  s.answers.validate = () => ({
    outcome: "accepted",
    changes: [
      ...(employer.trim() && employer !== current
        ? [{ field: "employer", kept: false as const, result: employer }]
        : []),
      { field: "phone", kept: false, result: "555-0198" },
    ],
  });

  const { file, columns } = csv([
    { first_name: "Ana", employer, phone: "555-0198" },
  ]);

  const { id: importId } = await toReview(s, file, 1, columns);
  const confirmedPlan = await pressConfirm(s, importId);

  if (confirmedPlan.outcome === "refused" || confirmedPlan.job === undefined) {
    throw new Error("Confirm gave no job");
  }

  await sendJob(confirmedPlan.job, s.planBox.dispatcher);

  const work: Workflow = {
    ...world.work,
    rpc: async (name, args) => {
      const answer = await world.work.rpc(name, args);

      if (name !== "read_import_chunk") {
        return answer;
      }

      const chunk = dataOf(answer);

      return {
        data: {
          ...chunk,
          use: { ...object.parse(chunk.use), replace },
          rows: z
            .array(object)
            .parse(chunk.rows)
            .map((row) => ({
              ...row,
              changes: z
                .array(object)
                .parse(row.changes)
                .map((change) =>
                  change.field === "employer" && current !== ""
                    ? { ...change, replaces: true }
                    : change,
                ),
            })),
        },
      };
    },
  };

  const job = (owners = s.owners) =>
    createPeopleImportJob({
      owners,
      access: s.ports.access,
      registry: REGISTRY,
    });

  return {
    s,
    id,
    importId,
    person: s.crm.personOf(id),
    work,
    run: async (source = work, owners = s.owners) =>
      await drain(source, job(owners), s.planBox),
  };
}

describe("#2575 applying a checked Replace column", () => {
  it("changes only the reviewed field and adds a contact under the same actor and fence", async () => {
    const { s, id, person, importId, run } = await confirmed();
    await run();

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
          fence: { planRevision: 1 },
          replacements: [{ field: "employer", value: "New place" }],
          additions: [{ field: "phone", add: "contact" }],
        },
      },
    ]);
    expect(s.crm.asked[0]?.request.fence.fencingToken).toBeGreaterThan(0);
    expect(s.crm.outbox).toEqual([]);
  });

  it("stops before any part of the row when Replace was revoked after Confirm", async () => {
    const { s, person, run } = await confirmed();
    s.take("imports.replace_values");
    const { tenantId, personId } = s.caller().subject;
    s.permissions.grant(personId, "imports.clear_values", { tenantId });
    await expect(run()).resolves.toMatchObject([
      { outcome: "stopped", reason: "authority_lost" },
    ]);

    expect(s.crm.asked).toEqual([]);
    expect(person.details).toEqual([]);
    expect(person.fields.get("employer")?.value).toBe("Old place");
  });

  it("omits a newly locked field and still adds the contact", async () => {
    const { s, person, run } = await confirmed();
    s.answers.mayEdit = (field) => field !== "employer";
    await run();

    expect(person.fields.get("employer")?.value).toBe("Old place");
    expect(person.details).toHaveLength(1);
    expect(s.crm.asked).toMatchObject([
      { port: "fillInPerson", request: { additions: [{ add: "contact" }] } },
    ]);
  });

  it("keeps a later staff edit but still adds a new contact", async () => {
    const { s, id, person, run, importId } = await confirmed();
    s.crm.hooks.before = () => s.crm.edit(id, "employer", "Staff edit");
    await run();

    expect(person.fields.get("employer")?.value).toBe("Staff edit");
    expect(person.details).toHaveLength(1);
    await expect(s.world.outcomes(importId)).resolves.toMatchObject([
      { row_number: 2, outcome: "kept" },
    ]);
  });

  it.each(["phone", "missing"])(
    "rejects a plan that also requests Replace for %s",
    async (field) => {
      const { s, run } = await confirmed({ replace: ["employer", field] });
      await expect(run()).rejects.toThrow("job_request_refused");
      expect(s.crm.asked).toEqual([]);
    },
  );

  it.each(["", "Old place"])(
    "leaves the stored value alone for %j and uses the ordinary contact port",
    async (employer) => {
      const { s, run, person } = await confirmed({ employer });
      await run();
      expect(person.fields.get("employer")?.value).toBe("Old place");
      expect(s.crm.asked).toMatchObject([
        { port: "fillInPerson", request: { additions: [{ add: "contact" }] } },
      ]);
    },
  );

  it("fills an empty field in a Replace column through the ordinary port", async () => {
    const { s, run, person } = await confirmed({ current: "" });
    await run();
    expect(person.fields.get("employer")?.value).toBe("New place");
    expect(s.crm.asked).toMatchObject([
      {
        port: "fillInPerson",
        request: { additions: [{ add: "empty_field" }, { add: "contact" }] },
      },
    ]);
  });

  it("requires Replace even if no populated value would change", async () => {
    const { s, run } = await confirmed({ current: "" });
    s.limit("imports.replace_values", s.permissions.ports.now());
    await expect(run()).resolves.toMatchObject([
      { outcome: "stopped", reason: "authority_lost" },
    ]);
    expect(s.crm.asked).toEqual([]);
  });

  it("refuses a field that has become multi-valued since Review", async () => {
    const { s, run } = await confirmed();
    s.offer(
      FIELDS.map((field) =>
        field.key === "employer"
          ? { ...field, cardinality: "multiple" }
          : field,
      ),
    );
    await expect(run()).rejects.toThrow("job_request_refused");
    expect(s.crm.asked).toEqual([]);
  });

  it("replays one owner receipt when recording the outcome failed", async () => {
    const { s, work, run, person, importId } = await confirmed();

    await expect(
      run(failingOnce(work, "record_import_outcomes", "before")),
    ).rejects.toThrow("unexpected_failure");
    await expect(s.world.outcomes(importId)).resolves.toEqual([]);
    expect(person.fields.get("employer")?.value).toBe("New place");
    const written = structuredClone(person);

    await recoverImport(s.world, s.planBox);
    await run();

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
    const { s, run, work, importId } = await confirmed();
    await expect(
      run(failingOnce(work, "record_import_outcomes", "before")),
    ).rejects.toThrow("unexpected_failure");
    s.take("imports.replace_values");
    await recoverImport(s.world, s.planBox);
    await run();

    expect(s.crm.asked).toHaveLength(1);
    await expect(s.world.outcomes(importId)).resolves.toMatchObject([
      { row_number: 2, outcome: "filled_in" },
    ]);
  });

  it.each([
    { current: "", replace: [], fieldKeys: ["phone", "employer"] },
    {
      current: "Old place",
      replace: ["employer"],
      fieldKeys: ["phone", "employer"],
    },
    {
      current: "Old place",
      replace: ["employer"],
      fieldKeys: ["employer", "employer"],
    },
    {
      current: "Old place",
      replace: ["employer"],
      fieldKeys: ["employer", "unknown"],
    },
  ])(
    "rejects an incorrect recovery receipt for $fieldKeys with $replace",
    async ({ fieldKeys, ...setup }) => {
      const { s, run, work, id, importId } = await confirmed(setup);
      await expect(
        run(failingOnce(work, "record_import_outcomes", "before")),
      ).rejects.toThrow("unexpected_failure");
      s.answers.wrote = () => ({
        outcome: "written",
        personId: id,
        requested: 2,
        fieldKeys,
        did: ["replaced", "added"],
      });
      s.take("imports.run");
      await recoverImport(s.world, s.planBox);
      await run();

      expect(s.crm.asked).toHaveLength(1);
      await expect(s.world.outcomes(importId)).resolves.toEqual([]);
    },
  );

  it("refuses to record a response that says the contact was replaced", async () => {
    const { s, run, work, importId } = await confirmed();

    await expect(
      run(work, {
        ...s.owners,
        replacePersonFields: async () =>
          await Promise.resolve({
            outcome: "answered",
            bindingSaved: false,
            fields: [
              { field: "phone", did: "replaced" },
              { field: "employer", did: "added" },
            ],
          }),
      }),
    ).rejects.toThrow("unexpected_failure");
    await expect(s.world.outcomes(importId)).resolves.toEqual([]);
  });

  it("rejects a replacement that was never selected on the frozen plan", async () => {
    const { s, run } = await confirmed({ replace: [] });
    await expect(run()).rejects.toThrow("job_request_refused");
    expect(s.crm.asked).toEqual([]);
  });
});
