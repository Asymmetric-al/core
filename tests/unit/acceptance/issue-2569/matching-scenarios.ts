import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { ImportOwners } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createImportPlanJob } from "../../../../packages/api/src/admin/imports-migration/import-plan-job";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { recordedTelemetry } from "../issue-2545/harness";
import { drain, recover } from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  readImport,
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { scan } from "../issue-2557/job-scenarios";
import {
  boundSources,
  COLUMNS,
  directory,
  FIELDS,
  fileOf,
  SOURCE_FIELD,
} from "./people";

const CHUNK_ROWS = 100;
const SOURCE = { name: "SiteStacker" };

const NAMESPACE = z.object({ namespace: z.object({ id: z.string() }) });

const WHICH_SOURCE = {
  outcome: "refused",
  code: "source_not_named",
};

const THREE = fileOf(
  "Ana,Reyes,ana@example.org,D-1",
  "Ben,Okoro,ben@example.org,D-2",
  "Cy,Lind,cy@example.org,",
);

type Bindings = ReturnType<typeof boundSources>;

interface Job {
  readonly owners?: Partial<ImportOwners>;
  readonly work?: WorkflowWorld;
  readonly telemetry?: ReturnType<typeof recordedTelemetry>;
}

const failingOnce = (
  work: WorkflowWorld,
  name: string,
  when: "after" | "before",
): WorkflowWorld => {
  const left = [name];

  return {
    ...work,
    rpc: async (called, args) => {
      if (called !== left[0]) {
        return await work.rpc(called, args);
      }

      left.pop();

      if (when === "after") {
        await work.rpc(called, args);
      }

      return { code: "08006", message: "connection lost" };
    },
  };
};

export function describeMatching(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;

    beforeEach(async () => {
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const opened = (bindings: Bindings = boundSources()) => {
      const s = stage(world, undefined, bindings.sources);
      s.offer(FIELDS);

      return { s, bindings, known: directory(s) };
    };

    const review = async (s: Stage, content: string, source: Json = SOURCE) =>
      await toReview(s, content, 1, COLUMNS, source);

    const namespaceOf = async (s: Stage, importId: string) => {
      const { sourceNamespaceId } = await readImport(s, importId);

      return {
        namespaceId: sourceNamespaceId ?? "",
        namespace: {
          tenantId: world.A,
          environment: "preview",
          sourceSystem: "sitestacker",
          installation: "main",
          mode: "live",
        },
      } as const;
    };

    const boundTo = async (
      { s, bindings }: ReturnType<typeof opened>,
      importId: string,
      sourceId: string,
      personId: string,
      bindingRole: "contact" | "person_1" = "person_1",
    ) => {
      const { namespace } = await namespaceOf(s, importId);

      await bindings.owners.bindingCommand.record({
        namespace,
        recordFamily: "person",
        sourceId,
        bindingRole,
        target: { kind: "person", id: personId },
        actorId: randomUUID(),
        runId: randomUUID(),
      });
    };

    const rowsIn = async (s: Stage, importId: string, asked: JsonObject) => {
      const record = await readImport(s, importId);

      const page = await s.queries.readRows(s.caller(), {
        importId,
        planRevision: record.plan?.revision ?? 1,
        ...asked,
      });

      if (page.outcome === "refused") {
        throw new Error(page.code);
      }

      return page.rows;
    };

    const countsOf = async (s: Stage, importId: string) => {
      const { plan } = await readImport(s, importId);

      return { new: plan?.new, ...plan?.groups };
    };

    const jobFor = (
      { s, bindings }: ReturnType<typeof opened>,
      { owners, telemetry }: Job = {},
    ) =>
      createPeopleImportJob({
        owners: { ...s.owners, ...owners },
        sources: bindings.sources,
        access: s.ports.access,
        registry: REGISTRY,
        ...(telemetry && { telemetry: telemetry.ports }),
      });

    const confirm = async (s: Stage, importId: string) => {
      const record = await readImport(s, importId);

      const confirmed = await s.commands.confirm(s.caller(), {
        operationId: randomUUID(),
        importId,
        planRevision: record.plan?.revision ?? 1,
      });

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("The import did not start");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);
    };

    const runImport = async (
      found: ReturnType<typeof opened>,
      importId: string,
      how: Job = {},
    ) => {
      await confirm(found.s, importId);

      return await drain(
        how.work ?? world.work,
        jobFor(found, how),
        found.s.planBox,
      );
    };

    const again = async (found: ReturnType<typeof opened>, how: Job = {}) => {
      await scan(world, found.s.planBox);
      await world.work.expireLeases();
      await recover(world.work, found.s.planBox);

      return await drain(
        how.work ?? world.work,
        jobFor(found, how),
        found.s.planBox,
      );
    };

    const decide = async (
      s: Stage,
      importId: string,
      row: number,
      choice: string,
    ) => {
      const decided = await s.commands.decideRow(s.caller(), {
        operationId: randomUUID(),
        importId,
        planRevision: 1,
        row,
        seenDecision: null,
        choice,
      });

      if (decided.outcome === "refused") {
        throw new Error(decided.code);
      }
    };

    const peopleCount = (s: Stage) => new Set(s.people.values()).size;

    const view = async (s: Stage, importId: string) => {
      const found = await s.queries.readImport(s.caller(), importId);

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found;
    };

    const results = async (s: Stage, importId: string, outcome = "added") => {
      const page = await s.queries.readOutcomes(s.caller(), {
        importId,
        outcome,
      });

      if (page.outcome === "refused") {
        throw new Error(page.code);
      }

      return page.rows;
    };

    describe("where the IDs of a file come from", () => {
      const namespaceIn = async (tenantId: string) => {
        const answer = await world.backend(
          { staffOf: tenantId },
          "register_imports_source_namespace",
          {
            p_tenant_id: tenantId,
            p_source_system: "elsewhere",
            p_installation: "main",
            p_mode: "live",
          },
        );

        if (!("data" in answer)) {
          throw new Error("No source was registered");
        }

        return NAMESPACE.parse(answer.data).namespace;
      };

      const mapped = async (content = THREE) => {
        const found = opened();
        const record = await toColumns(found.s, content, 1);

        return { ...found, record };
      };

      it("refuses to confirm the columns without a source, with that question", async () => {
        const { s, record } = await mapped();

        await expect(
          s.commands.confirmColumns(s.caller(), {
            ...target(record),
            columns: COLUMNS,
          }),
        ).resolves.toEqual(WHICH_SOURCE);
        await expect(readImport(s, record.id)).resolves.toEqual(record);
      });

      it("asks nothing, and keeps no source, when no column is matched to the source ID", async () => {
        const { s, record } = await mapped();

        const confirmed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(record),
            source: SOURCE,
            columns: COLUMNS.map((column) =>
              column.field === SOURCE_FIELD
                ? { ...column, field: null }
                : column,
            ),
          }),
        );

        expect(confirmed.sourceNamespaceId).toBeUndefined();
      });

      it("offers the question only for a file with such a column, with the sources of this organization", async () => {
        const { s, record } = await mapped();

        await expect(view(s, record.id)).resolves.toMatchObject({
          prepared: {
            sources: { fields: [SOURCE_FIELD], known: [], chosen: undefined },
          },
        });

        const confirmed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(record),
            columns: COLUMNS,
            source: SOURCE,
          }),
        );

        await expect(view(s, record.id)).resolves.toMatchObject({
          prepared: { sources: { chosen: confirmed.sourceNamespaceId } },
        });

        const next = await toColumns(s, THREE, 1);

        await expect(view(s, next.id)).resolves.toMatchObject({
          prepared: {
            sources: {
              known: [
                { id: confirmed.sourceNamespaceId, label: "Sitestacker" },
              ],
            },
          },
        });

        const plain = await toColumns(s, "First name,Last Name\nAna,Reyes", 1);

        const other = await view(s, plain.id);
        expect(other.prepared?.sources).toBeUndefined();
      });

      it("keeps one source for a name, whatever its capitals and spaces", async () => {
        const { s, record } = await mapped();

        const one = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(record),
            columns: COLUMNS,
            source: { name: "  Old Donor-System " },
          }),
        );

        const other = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(await toColumns(s, THREE, 1)),
            columns: COLUMNS,
            source: { name: "old donor system" },
          }),
        );

        expect(one.sourceNamespaceId).toEqual(expect.any(String));
        expect(other.sourceNamespaceId).toBe(one.sourceNamespaceId);
      });

      it("refuses a name it can't keep, and the source of another organization", async () => {
        const { s, record } = await mapped();

        const confirmWith = async (source: Json) =>
          await s.commands.confirmColumns(s.caller(), {
            ...target(record),
            columns: COLUMNS,
            source,
          });

        await expect(confirmWith({ name: "123" })).resolves.toEqual({
          outcome: "refused",
          code: "source_name_not_usable",
        });

        const { id } = await namespaceIn(world.B);

        await expect(confirmWith({ id })).resolves.toEqual(WHICH_SOURCE);
        await expect(confirmWith({ id: randomUUID() })).resolves.toEqual(
          WHICH_SOURCE,
        );
        await expect(readImport(s, record.id)).resolves.toEqual(record);
      });

      it("makes an earlier plan out of date when the source changes", async () => {
        const found = opened();
        const { s } = found;
        const reviewed = await review(s, THREE);

        const changed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(reviewed),
            columns: COLUMNS,
            source: { name: "Another system" },
          }),
        );

        expect(changed.sourceNamespaceId).not.toBe(reviewed.sourceNamespaceId);
        expect(changed.plan).toBeUndefined();
        await expect(
          s.commands.confirm(s.caller(), {
            operationId: randomUUID(),
            importId: reviewed.id,
            planRevision: 1,
          }),
        ).resolves.toEqual({ outcome: "refused", code: "changed_elsewhere" });
      });
    });

    describe("which person a row matches", () => {
      const toSource = async ({ s }: ReturnType<typeof opened>) =>
        saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(await toColumns(s, THREE, 1)),
            columns: COLUMNS,
            source: SOURCE,
          }),
        );

      it("takes the source ID first, ahead of the email", async () => {
        const found = opened();
        const { s, known } = found;
        const other = known.add("Ana", "ana@example.org");
        const bound = known.add("Somebody", "else@example.org");
        const { id } = await toSource(found);
        await boundTo(found, id, "D-1", bound);

        const reviewed = await review(s, THREE);

        await expect(
          rowsIn(s, reviewed.id, { group: "no_change" }),
        ).resolves.toMatchObject([
          { row: 2, match: { record: `Person ${bound}` } },
        ]);
        expect(s.searched.map(({ row }) => row)).toEqual([3, 4]);
        expect(other).not.toBe(bound);
      });

      it("matches by email only when the first name agrees", async () => {
        const { s, known } = opened();
        const agreeing = known.add("Ana", "ana@example.org");
        known.add("Benedict", "ben@example.org");
        known.share("cy@example.org");
        known.add("Cy", "cy@example.org");

        const { id } = await review(s, THREE);

        await expect(countsOf(s, id)).resolves.toMatchObject({
          new: 0,
          no_change: 1,
          needs_decision: 2,
        });
        await expect(
          rowsIn(s, id, { group: "no_change" }),
        ).resolves.toMatchObject([
          { row: 2, match: { record: `Person ${agreeing}` } },
        ]);
        await expect(
          rowsIn(s, id, { group: "needs_decision" }),
        ).resolves.toMatchObject([
          { row: 3, reason: { code: "first_name_differs" } },
          { row: 4, reason: { code: "shared_mailbox" } },
        ]);
      });

      it("leaves a row that fits several people to a member", async () => {
        const found = opened();
        const { s, known } = found;
        known.add("Cy", "cy@example.org");
        known.add("Cy", "cy@example.org");
        const { id } = await toSource(found);
        await boundTo(found, id, "D-1", known.add("One", "one@example.org"));
        await boundTo(
          found,
          id,
          "D-1",
          known.add("Two", "two@example.org"),
          "contact",
        );

        const reviewed = await review(s, THREE);

        await expect(
          rowsIn(s, reviewed.id, { group: "needs_decision" }),
        ).resolves.toMatchObject([
          { row: 2, reason: { code: "uncertain_match" } },
          { row: 4, reason: { code: "uncertain_match" } },
        ]);
      });

      it.each(["first", "second"])(
        "holds a row that fits several people when the %s one is protected",
        async (which) => {
          const found = opened();
          const { s, known } = found;
          const one = known.add("One", "one@example.org");
          const two = known.add("Two", "two@example.org");
          const { id } = await toSource(found);
          await boundTo(found, id, "D-1", one);
          await boundTo(found, id, "D-1", two, "contact");
          s.answers.staff = (person) =>
            person === (which === "first" ? one : two);

          const reviewed = await review(s, THREE);

          await expect(countsOf(s, reviewed.id)).resolves.toMatchObject({
            held: 1,
            needs_decision: 0,
          });
        },
      );

      it("leaves out a row whose source ID was erased, and does not say why", async () => {
        const found = opened();
        const { s, bindings } = found;
        const { id } = await toSource(found);
        const { namespace } = await namespaceOf(s, id);
        bindings.erase({ namespace, recordFamily: "person", sourceId: "D-1" });

        const reviewed = await review(s, THREE);

        await expect(countsOf(s, reviewed.id)).resolves.toMatchObject({
          new: 2,
          left_out: 1,
        });

        const rows = await rowsIn(s, reviewed.id, { group: "left_out" });
        expect(rows).toEqual([]);
        expect(s.searched.map(({ row }) => row)).not.toContain(2);
      });

      it("stops the check, and guesses nothing, when a source can't be read", async () => {
        const { s, bindings, known } = opened();
        known.add("Ana", "ana@example.org");

        const record = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(await toColumns(s, THREE, 1)),
            columns: COLUMNS,
            source: SOURCE,
          }),
        );

        const refusing = createImportPlanJob({
          owners: s.owners,
          sources: {
            ...bindings.sources,
            lookUp: async () =>
              await Promise.resolve({
                outcome: "refused",
                code: "no_real_carrier",
              } as const),
          },
          access: s.ports.access,
          registry: REGISTRY,
        });

        await startCheck(s, target(record));
        await drain(world.work, refusing, s.planBox);

        await expect(readImport(s, record.id)).resolves.toMatchObject({
          plan: undefined,
          check: { stopped: "no_real_carrier" },
        });
        expect(s.searched).toEqual([]);
      });

      it("never matches an ID of another source", async () => {
        const found = opened();
        const { s, known } = found;
        const { id } = await toSource(found);
        await boundTo(found, id, "D-1", known.add("Ana", "x@example.org"));

        const reviewed = await review(s, THREE, { name: "Another system" });

        await expect(countsOf(s, reviewed.id)).resolves.toMatchObject({
          new: 3,
        });
      });
    });

    describe("the write", () => {
      const bindingsIn = ({ bindings }: ReturnType<typeof opened>) =>
        bindings
          .saved()
          .map(({ sourceId, bindingRole, recordFamily, target: bound }) => [
            sourceId,
            recordFamily,
            bindingRole,
            bound.id,
          ]);

      const personIn = (s: Stage, importId: string, row: number) =>
        s.people.get(`${world.A}/import/${importId}/row/${row}`);

      it("records one binding for each added row with a source ID, and none without", async () => {
        const found = opened();
        const { s, bindings } = found;
        const { id } = await review(s, THREE);
        await runImport(found, id);

        expect(bindingsIn(found)).toEqual([
          ["D-1", "person", "person_1", personIn(s, id, 2)],
          ["D-2", "person", "person_1", personIn(s, id, 3)],
        ]);
        expect(
          bindings.saved().map(({ runId, actorId }) => [runId, actorId]),
        ).toEqual([
          [id, world.personOf(world.A)],
          [id, world.personOf(world.A)],
        ]);
        await expect(view(s, id)).resolves.toMatchObject({
          status: { code: "done" },
          outcomes: { written: 3, notWritten: 0 },
        });
      });

      it("adds nobody and changes nothing when the same file is imported again", async () => {
        const found = opened();
        const { s } = found;
        const before = await review(s, THREE);
        await runImport(found, before.id);
        const bound = bindingsIn(found);

        const { id } = await review(s, THREE);

        await expect(countsOf(s, id)).resolves.toMatchObject({
          new: 0,
          no_change: 3,
          fill_in: 0,
          needs_decision: 0,
        });
        await expect(
          s.commands.confirm(s.caller(), {
            operationId: randomUUID(),
            importId: id,
            planRevision: 1,
          }),
        ).resolves.toMatchObject({ outcome: "refused" });
        expect(peopleCount(s)).toBe(3);
        expect(bindingsIn(found)).toEqual(bound);
      });

      it.each(["is lost", "is refused"])(
        "makes no second person when the person was added and the binding %s",
        async (how) => {
          const found = opened();
          const { s, bindings } = found;
          const { id } = await review(s, THREE);
          const record = bindings.sources.record;
          const down = ["D-1"];

          const failing: Bindings = {
            ...bindings,
            sources: {
              ...bindings.sources,
              record: async (namespaces, run, row) => {
                if (down.shift() !== undefined) {
                  if (how === "is refused") {
                    return { outcome: "refused", code: "no_real_carrier" };
                  }

                  throw new Error("connection lost");
                }

                return await record(namespaces, run, row);
              },
            },
          };

          await expect(
            runImport({ ...found, bindings: failing }, id),
          ).rejects.toThrow("unexpected_failure");
          expect(peopleCount(s)).toBe(1);
          expect(bindings.saved()).toEqual([]);
          await expect(world.outcomes(id)).resolves.toEqual([]);

          await again(found);

          expect(peopleCount(s)).toBe(3);
          expect(bindingsIn(found)).toEqual([
            ["D-1", "person", "person_1", personIn(s, id, 2)],
            ["D-2", "person", "person_1", personIn(s, id, 3)],
          ]);
          await expect(world.outcomes(id)).resolves.toMatchObject([
            { row_number: 2, added_record_id: personIn(s, id, 2) },
            { row_number: 3, added_record_id: personIn(s, id, 3) },
            { row_number: 4, added_record_id: personIn(s, id, 4) },
          ]);
        },
      );

      it("binds and records the people added before the right was gone, and nobody after them", async () => {
        const found = opened();
        const { s } = found;
        const { id } = await review(s, THREE);

        s.answers.next = ({ origin }) =>
          origin.row === 3 ? { outcome: "authority_lost" } : undefined;

        await expect(runImport(found, id)).resolves.toMatchObject([
          { outcome: "stopped", reason: "authority_lost" },
        ]);
        await again(found);

        expect(peopleCount(s)).toBe(1);
        expect(bindingsIn(found)).toEqual([
          ["D-1", "person", "person_1", personIn(s, id, 2)],
        ]);
        await expect(world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, added_record_id: personIn(s, id, 2) },
        ]);
      });

      it("binds and records everyone who was added when the assignment ends before the outcomes are stored", async () => {
        const found = opened();
        const { s } = found;
        const { id } = await review(s, THREE);

        await expect(
          runImport(found, id, {
            work: {
              ...world.work,
              rpc: async (name, args) => {
                if (name === "record_import_outcomes") {
                  await world.endAssignment(world.A);
                }

                return await world.work.rpc(name, args);
              },
            },
          }),
        ).resolves.toMatchObject([{ outcome: "completed", next: "none" }]);

        expect(bindingsIn(found)).toEqual([
          ["D-1", "person", "person_1", personIn(s, id, 2)],
          ["D-2", "person", "person_1", personIn(s, id, 3)],
        ]);
        await expect(world.outcomes(id)).resolves.toHaveLength(3);
      });

      it.each(["before", "after"] as const)(
        "counts everyone once when the answer is lost %s the outcomes were stored",
        async (when) => {
          const found = opened();
          const { s } = found;
          const { id } = await review(s, THREE);

          await expect(
            runImport(found, id, {
              work: failingOnce(world.work, "record_import_outcomes", when),
            }),
          ).rejects.toThrow("unexpected_failure");
          await again(found);

          expect(peopleCount(s)).toBe(3);
          expect(bindingsIn(found)).toHaveLength(2);
          await expect(view(s, id)).resolves.toMatchObject({
            status: { code: "done" },
            outcomes: { written: 3, notWritten: 0 },
          });
        },
      );

      it("does not add a person whose source ID was erased after the check", async () => {
        const found = opened();
        const { s, bindings } = found;
        const { id } = await review(s, THREE);
        const { namespace } = await namespaceOf(s, id);
        bindings.erase({ namespace, recordFamily: "person", sourceId: "D-1" });

        await runImport(found, id);

        expect(s.asked.map(({ origin }) => origin.row)).toEqual([3, 4]);
        expect(bindingsIn(found)).toHaveLength(1);

        const [row] = await results(s, id, "not_added");
        expect(row).toMatchObject({ row: 2 });
        expect(JSON.stringify(row)).not.toMatch(/eras|delet|remov|exist/i);
      });

      it("does not add a person whose source ID belongs to somebody else by now", async () => {
        const found = opened();
        const { s, bindings } = found;
        const { id } = await review(s, THREE);
        await boundTo(found, id, "D-1", randomUUID());

        await runImport(found, id);

        expect(s.asked.map(({ origin }) => origin.row)).toEqual([3, 4]);
        expect(bindings.saved()).toHaveLength(2);
        await expect(results(s, id, "not_added")).resolves.toMatchObject([
          { row: 2 },
        ]);
      });

      it("adds one person for a source ID that stands twice in the file", async () => {
        const found = opened();
        const { s } = found;

        const { id } = await review(
          s,
          fileOf("Ana,Reyes,ana@example.org,D-1", "Ana,Reyes,a@b.example,D-1"),
        );

        await runImport(found, id);

        expect(peopleCount(s)).toBe(1);
        expect(bindingsIn(found)).toHaveLength(1);
        await expect(results(s, id, "not_added")).resolves.toMatchObject([
          { row: 3 },
        ]);
      });
    });

    describe("possible duplicates", () => {
      const undecided = async (count = 1) => {
        const found = opened();
        const { s, known } = found;
        const other = known.add("Benedict", "ben@example.org");

        const { id } = await review(
          s,
          fileOf(
            "Ana,Reyes,ana@example.org,D-1",
            ...Array.from(
              { length: count },
              () => "Ben,Okoro,ben@example.org,",
            ),
          ),
        );

        for (let row = 3; row < count + 3; row += 1) {
          await decide(s, id, row, "add_as_new");
        }

        return { ...found, id, other };
      };

      it("files a person a member decided to add, with the import's ID, and merges nobody", async () => {
        const found = await undecided();
        const { s, id, other } = found;
        await runImport(found, id);

        const personId = s.people.get(`${world.A}/import/${id}/row/3`);

        expect(s.filed).toEqual([
          {
            actingPerson: {
              tenantId: world.A,
              personId: world.personOf(world.A),
            },
            importId: id,
            people: [
              {
                identity: `import/${id}/row/3/duplicate`,
                row: 3,
                personId,
                matchedId: other,
                reason: "first_name_differs",
              },
            ],
          },
        ]);
        expect(peopleCount(s)).toBe(2);
        await expect(world.duplicates(id)).resolves.toMatchObject([
          {
            row_number: 3,
            duplicate_kind: "possible_duplicate",
            other_record_id: other,
          },
        ]);
      });

      it("links the row to what was filed, in the words of its kind", async () => {
        for (const [kind, words] of [
          ["possible_duplicate", /may be a person who was already/i],
          ["likely_spouses", /spouses/i],
        ] as const) {
          const found = await undecided();
          const { s, id, other } = found;
          const duplicateId = randomUUID();
          s.answers.file = () => ({
            outcome: "filed",
            duplicateId,
            kind,
            otherId: other,
          });

          await runImport(found, id);

          const rows = await results(s, id);
          expect(rows.map(({ row }) => row)).toEqual([2, 3]);
          expect(rows[0]).not.toHaveProperty("duplicate");
          expect(rows[1]?.duplicate).toMatchObject({
            happened: expect.stringMatching(words) as unknown,
            path: `/duplicates/${duplicateId}`,
          });
        }
      });

      it("says nothing about a duplicate the viewer may not see, and counts the same", async () => {
        const found = await undecided();
        const { s, id, other } = found;
        await runImport(found, id);
        const open = await view(s, id);
        const added = s.people.get(`${world.A}/import/${id}/row/3`) ?? "";
        const { sight } = s.answers;

        const hide = (hidden: string) => {
          s.answers.sight = (person, viewer) =>
            person === hidden
              ? { sight: "hidden" }
              : (sight?.(person, viewer) ?? { sight: "hidden" });
        };

        const rowsNow = async () => await results(s, id);

        const plain = [
          { row: 2, happened: expect.any(String) as unknown },
          { row: 3, happened: expect.any(String) as unknown },
        ];

        hide(other);
        await expect(rowsNow()).resolves.toEqual(plain.slice(0, 1));
        hide(added);
        await expect(rowsNow()).resolves.toEqual(plain);
        hide("nobody");
        s.answers.link = () => ({ sight: "hidden" });
        await expect(rowsNow()).resolves.toEqual(plain);
        hide(other);
        await expect(view(s, id)).resolves.toEqual(open);
      });

      it("refuses a link that leaves this app", async () => {
        const found = await undecided();
        const { s, id } = found;
        await runImport(found, id);
        s.answers.link = () => ({ sight: "seen", path: "//evil.example" });

        await expect(results(s, id)).rejects.toThrow();
      });

      it("keeps the added people, shows the filing as unfinished and tries again", async () => {
        const found = await undecided();
        const { s, id } = found;

        await expect(
          runImport(found, id, {
            owners: {
              fileDuplicates: async () =>
                await Promise.reject(new Error("the owner is down")),
            },
          }),
        ).rejects.toThrow("unexpected_failure");

        await expect(view(s, id)).resolves.toMatchObject({
          status: { code: "done" },
          outcomes: { written: 2, notWritten: 0 },
          filing: true,
          notice: expect.stringMatching(/duplicates/i) as unknown,
        });
        await expect(world.duplicates(id)).resolves.toEqual([]);

        await again(found);

        await expect(view(s, id)).resolves.toMatchObject({
          filing: false,
          outcomes: { written: 2, notWritten: 0 },
        });
        await expect(world.duplicates(id)).resolves.toHaveLength(1);
        expect(peopleCount(s)).toBe(2);
      });

      it.each(["before", "after"] as const)(
        "files once when the answer is lost %s it was stored",
        async (when) => {
          const found = await undecided();
          const { s, id } = found;

          await expect(
            runImport(found, id, {
              work: failingOnce(world.work, "record_import_duplicates", when),
            }),
          ).rejects.toThrow("unexpected_failure");
          await again(found);

          expect(s.duplicates.size).toBe(1);
          await expect(world.duplicates(id)).resolves.toHaveLength(1);
          await expect(view(s, id)).resolves.toMatchObject({ filing: false });
        },
      );

      it("files in parts of the chunk size until none is left", async () => {
        const found = await undecided(CHUNK_ROWS + 1);
        const { s, id } = found;
        await runImport(found, id);

        expect(s.filed.map(({ people }) => people.length)).toEqual([
          CHUNK_ROWS,
          1,
        ]);
        await expect(world.duplicates(id)).resolves.toHaveLength(
          CHUNK_ROWS + 1,
        );
        await expect(view(s, id)).resolves.toMatchObject({ filing: false });
      });

      it("ends the filing of a row the owner has nothing to file for", async () => {
        const found = await undecided();
        const { s, id } = found;
        s.answers.file = () => ({ outcome: "nothing_to_file" });
        await runImport(found, id);

        await expect(view(s, id)).resolves.toMatchObject({ filing: false });
        await expect(world.duplicates(id)).resolves.toEqual([
          {
            row_number: 3,
            duplicate_id: null,
            duplicate_kind: null,
            other_record_id: null,
          },
        ]);

        const rows = await results(s, id);
        expect(rows.every((row) => !("duplicate" in row))).toBe(true);
      });

      it("files nothing for a row that was left out or matched nobody", async () => {
        const found = opened();
        const { s, known } = found;
        known.add("Benedict", "ben@example.org");
        const { id } = await review(s, THREE);
        await decide(s, id, 3, "leave_out");
        await runImport(found, id);

        expect(s.filed).toEqual([]);
        await expect(world.duplicates(id)).resolves.toEqual([]);
      });

      it("files nothing more once the assignment has ended, and says it is unfinished", async () => {
        const found = await undecided();
        const { s, id } = found;

        await runImport(found, id, {
          work: {
            ...world.work,
            rpc: async (name, args) => {
              if (name === "read_import_unfiled_duplicates") {
                await world.endAssignment(world.A);
              }

              return await world.work.rpc(name, args);
            },
          },
        });

        expect(s.filed).toEqual([]);
        await s.handToColleague();
        await expect(view(s, id)).resolves.toMatchObject({
          filing: true,
          outcomes: { written: 2 },
        });
      });
    });

    describe("what stays private", () => {
      it("keeps every source ID out of events, addresses and logs", async () => {
        const found = opened();
        const { s, bindings } = found;
        const telemetry = recordedTelemetry();
        const secret = "D-4711-private";

        const { id } = await review(
          s,
          fileOf(
            `Ana,Reyes,ana@example.org,${secret}`,
            `Ben,Okoro,ben@example.org,${secret}`,
          ),
        );

        await confirm(s, id);
        const events = structuredClone(s.planBox.events);

        const failing: Bindings = {
          ...bindings,
          sources: {
            ...bindings.sources,
            record: async (_namespaces, _run, { sourceId }) =>
              await Promise.reject(new Error(`cannot bind ${sourceId}`)),
          },
        };

        await expect(
          drain(
            world.work,
            jobFor({ ...found, bindings: failing }, { telemetry }),
            s.planBox,
          ),
        ).rejects.toThrow("unexpected_failure");

        expect(events.length).toBeGreaterThan(0);
        expect(JSON.stringify(events)).not.toContain(secret);
        expect(telemetry.written()).not.toContain(secret);
        const requests = await world.work.requests();
        expect(JSON.stringify(requests)).not.toContain(secret);
      });

      it("does not find an import of another organization", async () => {
        const { s } = opened();
        const { id } = await review(s, THREE);

        await expect(
          s.queries.readImport(s.caller(world.B), id),
        ).resolves.toEqual({ outcome: "refused", code: "import_not_found" });
        await expect(
          s.queries.readOutcomes(s.caller(world.B), {
            importId: id,
            outcome: "added",
          }),
        ).resolves.toEqual({ outcome: "refused", code: "import_not_found" });
      });
    });
  });
}
