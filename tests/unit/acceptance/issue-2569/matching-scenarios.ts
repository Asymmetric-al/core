import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { ImportOwners } from "../../../../packages/api/src/admin/imports-migration/import-owners";
import { createImportPlanJob } from "../../../../packages/api/src/admin/imports-migration/import-plan-job";
import { createImportQueries } from "../../../../packages/api/src/admin/imports-migration/import-queries";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { openImportReview } from "../../../../packages/api/src/identity/tenant-guard";
import { recordedTelemetry } from "../issue-2545/harness";
import { clientOf, drain, recover } from "../issue-2547/harness";
import type { World as WorkflowWorld } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  readImport,
  saved,
  stage,
  startCheck,
  target,
  toColumns,
  toReview,
  turnOn,
  pressConfirm,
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

const IF_ADDED =
  "If you add this person as new, the email address stays with the person who has it now.";

const ADDING =
  "The email address stays with the person who has it now. This person is added without it.";

const NAMESPACE = z.object({ namespace: z.object({ id: z.string() }) });

const REVIEW_ROWS = z.looseObject({
  rows: z.array(z.record(z.string(), z.json())),
});

const OUTCOMES_SENT = z.array(z.record(z.string(), z.json()));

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

const guards = [
  [
    "a member of staff",
    (s: Stage, id: string) => {
      s.answers.staff = (person) => person === id;
    },
  ],
  [
    "deceased",
    (s: Stage, id: string) => {
      s.answers.deceased = (person) => person === id;
    },
  ],
  [
    "hidden from the viewer",
    (s: Stage, id: string) => {
      const { sight } = s.answers;

      s.answers.sight = (person, viewer) =>
        person === id
          ? { sight: "hidden" }
          : (sight?.(person, viewer) ?? { sight: "hidden" });
    },
  ],
] as const;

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
      const s = stage(world, undefined, bindings);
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

    const confirm = async (s: Stage, importId: string, box = s.planBox) => {
      const record = await readImport(s, importId);

      const confirmed = await pressConfirm(s, importId, {
        planRevision: record.plan?.revision ?? 1,
      });

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("The import did not start");
      }

      await sendJob(confirmed.job, box.dispatcher);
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
      seenDecision: number | null = null,
      recordId?: string,
    ) => {
      const decided = await s.commands.decideRow(s.caller(), {
        operationId: randomUUID(),
        importId,
        planRevision: 1,
        row,
        seenDecision,
        choice,
        ...(recordId !== undefined && { recordId }),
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
                ? { ...column, field: null, reason: "not_needed" }
                : column,
            ),
          }),
        );

        expect(confirmed.sourceNamespaceId).toBeUndefined();
      });

      it("offers the sources of this organization, also while no column is matched to the source ID", async () => {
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
        expect(other.prepared?.sources).toMatchObject({
          fields: [SOURCE_FIELD],
          chosen: undefined,
        });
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

      it("knows a system again when its name is written together or apart", async () => {
        const { s } = await mapped();

        const register = async (
          installation: string,
          mode: string,
          system = "site_stacker",
        ) => {
          const answer = await world.backend(
            { staffOf: world.A },
            "register_imports_source_namespace",
            {
              p_tenant_id: world.A,
              p_source_system: system,
              p_installation: installation,
              p_mode: mode,
            },
          );

          if (!("data" in answer)) {
            throw new Error("No source was registered");
          }

          return NAMESPACE.parse(answer.data).namespace.id;
        };

        const other = [
          await register("main", "test"),
          await register("chicago", "live"),
        ];

        const named = async (name: string) => {
          const { id, sourceNamespaceId } = saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(await toColumns(s, THREE, 1)),
              columns: COLUMNS,
              source: { name },
            }),
          );

          const { prepared } = await view(s, id);

          return {
            id: sourceNamespaceId,
            label: prepared?.sources?.known.find(
              (known) => known.id === sourceNamespaceId,
            )?.label,
          };
        };

        const first = await named("SiteStacker");
        expect(first.label).toBe("Sitestacker");
        expect(other).not.toContain(first.id);

        for (const name of ["Site Stacker", "site-stacker", "SITE_STACKER"]) {
          await expect(named(name), name).resolves.toEqual(first);
        }

        const another = await named("Site Stacker 2");
        expect(another.id).not.toBe(first.id);

        const decimal = await named("Access 1.1");
        await expect(named("Access 11")).resolves.not.toEqual(decimal);
        await expect(named("access 1-1")).resolves.toEqual(decimal);
        const spaced = await named("CRM 2 10");
        await expect(named("CRM 21 0")).resolves.not.toEqual(spaced);

        for (const [system, name] of [
          ["card_index", "Card index"],
          ["cardindex", "CardIndex"],
        ] as const) {
          const id = await register("main", "live", system);
          await expect(named(name), name).resolves.toMatchObject({ id });
        }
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
          pressConfirm(s, reviewed.id, { planRevision: 1 }),
        ).resolves.toEqual({ outcome: "refused", code: "changed_elsewhere" });
      });

      it.each([
        "the same source",
        "another source",
        "a source removed and restored",
      ])(
        "carries decisions only within one source namespace on recheck with %s",
        async (change) => {
          const { s, known } = opened();
          known.add("Anita", "ana@example.org");
          known.add("Benedict", "ben@example.org");
          known.add("Cyrus", "cy@example.org");
          const first = await review(s, THREE);
          await decide(s, first.id, 2, "use_match");
          await decide(s, first.id, 3, "add_as_new");
          await decide(s, first.id, 4, "leave_out");

          if (change === "a source removed and restored") {
            const plain = saved(
              await s.commands.confirmColumns(s.caller(), {
                ...target(await readImport(s, first.id)),
                columns: COLUMNS.map((column) =>
                  column.field === SOURCE_FIELD
                    ? { ...column, field: null, reason: "not_needed" }
                    : column,
                ),
              }),
            );

            expect(plain.sourceNamespaceId).toBeUndefined();
          }

          const remapped = saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(await readImport(s, first.id)),
              columns: COLUMNS,
              source: {
                name:
                  change === "another source"
                    ? "Another system"
                    : "Site Stacker",
              },
            }),
          );

          expect(remapped.sourceNamespaceId === first.sourceNamespaceId).toBe(
            change !== "another source",
          );
          await checkRows(s, target(remapped));

          await expect(countsOf(s, first.id)).resolves.toMatchObject(
            change === "the same source"
              ? { needs_decision: 0, no_change: 1, new: 1, left_out: 1 }
              : { needs_decision: 3, no_change: 0, new: 0, left_out: 0 },
          );
        },
      );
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
        known.share("ana@example.org");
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

      it("asks about no value of a refused column, and about no row whose cells moved", async () => {
        const bindings = boundSources();
        const lookedUp: string[] = [];

        const { s, known } = opened({
          ...bindings,
          sources: {
            ...bindings.sources,
            lookUp: async (namespaces, viewer, row) => {
              lookedUp.push(row.sourceId);

              return await bindings.sources.lookUp(namespaces, viewer, row);
            },
          },
        });

        known.add("Ben", "ben@example.org");

        const content = [
          "First name,Last Name,Email,Donor ID,IBAN",
          "Ana,Reyes,ana@example.org,D-1,NL91ABNA0417164300",
          "Ben,Okoro, Jr,ben@example.org,D-2,GB29NWBK60161331926819",
          "Cy,DE89370400440532013000,cy@example.org,D-3,",
        ].join("\n");

        const { id } = await toReview(
          s,
          content,
          1,
          [...COLUMNS, { column: 5, field: null, reason: "not_needed" }],
          SOURCE,
        );

        expect(lookedUp).toEqual(["D-1"]);
        expect(s.searched.map(({ row }) => row)).toEqual([2]);
        expect(JSON.stringify(s.searched)).not.toMatch(/ABNA|NWBK|DE89/u);
        await expect(
          rowsIn(s, id, { group: "needs_fixing" }),
        ).resolves.toMatchObject([{ row: 3 }, { row: 4 }]);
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

      it.each(["open", "shares", "holds"])(
        "can choose a different match while the shared address is %s",
        async (state) => {
          const { s, known } = opened();
          const first = known.add("Ana", "ana@example.org");
          const second = known.add("Ben", "ben@example.org");
          const office = "office@example.org";
          s.answers.find = ({ values }) =>
            values.some(({ value }) => value === "Asks")
              ? {
                  found: "several_people",
                  records: [
                    { id: first, revision: "r1", firstName: "differs" },
                    { id: second, revision: "r2", firstName: "differs" },
                  ],
                }
              : { found: "nobody" };
          s.answers.validate = () => ({
            outcome: "accepted",
            changes: [{ field: "email", kept: false, result: office }],
          });

          const { id } = await review(
            s,
            fileOf(`Asks,Fields,${office},D-1`, `Rob,Fields,${office},D-2`),
          );

          const firstRow = async () =>
            (await rowsIn(s, id, { group: "needs_decision" })).find(
              ({ row }) => row === 2,
            ) ??
            (await rowsIn(s, id, { group: "fill_in" })).find(
              ({ row }) => row === 2,
            );

          await decide(s, id, 2, "use_match", null, first);
          const asked = await firstRow();
          expect(asked?.sharedAddress?.state).toBe("open");

          if (state !== "open") {
            await expect(
              s.commands.decideHolder(s.caller(), {
                importId: id,
                planRevision: 1,
                row: state === "holds" ? 2 : 3,
                seenAddress: asked?.sharedAddress?.seen,
                keepsAddress: true,
                operationId: randomUUID(),
              }),
            ).resolves.toMatchObject({ outcome: "recorded" });
          }

          const before = await firstRow();
          expect(before?.sharedAddress?.state).toBe(state);
          const seen = before?.decision?.id ?? null;
          await decide(s, id, 2, "use_match", seen, second);
          const after = await firstRow();
          expect(after?.decision?.id).not.toBe(seen);
          expect(after?.matches?.filter(({ chosen }) => chosen)).toMatchObject([
            { id: second },
          ]);
          await expect(
            s.commands.decideRow(s.caller(), {
              importId: id,
              planRevision: 1,
              row: 2,
              operationId: randomUUID(),
              choice: "use_match",
              seenDecision: seen,
              recordId: first,
            }),
          ).resolves.toMatchObject({
            outcome: "refused",
            code: "changed_elsewhere",
          });
        },
      );

      it("uses only the chosen person's changes and revision, including on a new check", async () => {
        const found = opened();
        const { s, known } = found;
        const first = known.add("Cy", "cy@example.org");
        const second = known.add("Cyrus", "cy@example.org");
        const find = s.answers.find;
        s.answers.find = (person) => {
          const answer = find?.(person);

          return answer?.found === "several_people"
            ? {
                ...answer,
                records: answer.records.map((record) =>
                  record.id === second ? { ...record, revision: "r2" } : record,
                ),
              }
            : (answer ?? { found: "nobody" });
        };

        s.answers.validate = ({ record }) => ({
          outcome: "accepted",
          changes:
            record?.id === second
              ? [{ field: "last_name", kept: false, result: "Lind" }]
              : [],
        });
        const { id, revision } = await review(s, THREE);
        const ask = { importId: id, planRevision: 1, choice: "use_match" };
        await expect(
          s.commands.decideReason(s.caller(), {
            ...ask,
            operationId: randomUUID(),
            reason: "uncertain_match",
            seenRevision: revision,
          }),
        ).resolves.toMatchObject({ decided: 0, notPossible: 1 });

        const choose = async (recordId?: string) =>
          await s.commands.decideRow(s.caller(), {
            ...ask,
            operationId: randomUUID(),
            row: 4,
            seenDecision: null,
            ...(recordId && { recordId }),
          });

        await expect(choose()).resolves.toMatchObject({ outcome: "refused" });
        await expect(choose(randomUUID())).resolves.toMatchObject({
          outcome: "refused",
        });
        const wanted = { group: "needs_decision" };
        await expect(rowsIn(s, id, wanted)).resolves.toMatchObject([
          {
            matches: [
              { id: first, record: `Person ${first}` },
              { id: second, record: `Person ${second}` },
            ],
          },
        ]);
        const sight = s.answers.sight;
        s.answers.sight = (person, viewer) =>
          person === second
            ? { sight: "hidden" }
            : (sight?.(person, viewer) ?? { sight: "hidden" });
        expect(JSON.stringify(await rowsIn(s, id, wanted))).not.toContain(
          second,
        );
        await expect(choose(second)).resolves.toMatchObject({
          outcome: "refused",
        });
        s.answers.sight = sight;
        await expect(choose(second)).resolves.toMatchObject({
          outcome: "recorded",
        });
        await checkRows(s, target(await readImport(s, id)));
        await expect(
          rowsIn(s, id, { group: "fill_in" }),
        ).resolves.toMatchObject([
          {
            row: 4,
            match: { record: `Person ${second}` },
            decision: { choice: "use_match" },
          },
        ]);
        const fill = vi.spyOn(s.owners, "fillInPerson");
        await runImport(found, id);
        expect(fill).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            record: { id: second, revision: "r2" },
            additions: [expect.objectContaining({ field: "last_name" })],
          }),
        );
      });

      it("drops a chosen match when another person fits on a new check", async () => {
        const { s, known } = opened();
        known.add("Cy", "cy@example.org");
        const second = known.add("Cyrus", "cy@example.org");
        const { id } = await review(s, THREE);
        await expect(
          s.commands.decideRow(s.caller(), {
            importId: id,
            planRevision: 1,
            row: 4,
            choice: "use_match",
            operationId: randomUUID(),
            seenDecision: null,
            recordId: second,
          }),
        ).resolves.toMatchObject({ outcome: "recorded" });
        known.add("C", "cy@example.org");
        await checkRows(s, target(await readImport(s, id)));
        await expect(countsOf(s, id)).resolves.toMatchObject({
          needs_decision: 1,
        });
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

      it("offers no new person for a source ID that is bound, and says which value is in the way", async () => {
        const found = opened();
        const { s, known } = found;
        const { id } = await toSource(found);
        const gone = randomUUID();
        await boundTo(found, id, "D-1", known.add("One", "one@example.org"));
        await boundTo(
          found,
          id,
          "D-1",
          known.add("Two", "two@example.org"),
          "contact",
        );
        await boundTo(found, id, "D-2", gone);
        s.answers.revision = (record) => (record === gone ? null : "r1");

        const reviewed = await review(s, THREE);

        await expect(
          rowsIn(s, reviewed.id, { group: "needs_decision" }),
        ).resolves.toMatchObject([
          {
            row: 2,
            choices: [{ choice: "use_match" }, { choice: "leave_out" }],
            notPossible: [
              {
                choice: "add_as_new",
                happened: expect.stringMatching(/Donor ID/) as unknown,
              },
            ],
          },
        ]);
        await expect(
          rowsIn(s, reviewed.id, { group: "needs_fixing" }),
        ).resolves.toMatchObject([
          { row: 3, problems: [{ label: "Donor ID" }] },
        ]);
      });

      it.each(["several people", "a Shared mailbox"])(
        "shows the person with the same first name when a row fits %s, and how many fit",
        async (where) => {
          const { s, known } = opened();
          known.add("Benedict", "ben@example.org");
          const ben = known.add("Ben", "ben@example.org");

          if (where === "a Shared mailbox") {
            known.share("ben@example.org");
          }

          const { id } = await review(s, THREE);
          const wanted = { group: "needs_decision" };

          await expect(rowsIn(s, id, wanted)).resolves.toMatchObject([
            {
              row: 3,
              match: { record: `Person ${ben}` },
              fits: "2 people in Asym fit this row.",
            },
          ]);

          await decide(s, id, 3, "add_as_new");

          await expect(rowsIn(s, id, { group: "new" })).resolves.toMatchObject([
            { row: 2, fits: undefined },
            { row: 3, fits: "2 people in Asym fit this row." },
            { row: 4, fits: undefined },
          ]);
        },
      );

      it("names no number when one person fits, or when the viewer may not see each of them", async () => {
        const { s, known } = opened();
        const other = known.add("Benedict", "ben@example.org");
        known.add("Ben", "ben@example.org");
        known.add("Cyrus", "cy@example.org");
        const { id } = await review(s, THREE);
        const { sight } = s.answers;

        s.answers.sight = (person, viewer) =>
          person === other
            ? { sight: "hidden" }
            : (sight?.(person, viewer) ?? { sight: "hidden" });

        const rows = await rowsIn(s, id, { group: "needs_decision" });

        expect(
          rows.map(({ row, fits, notice }) => [row, fits, notice]),
        ).toEqual([
          [3, undefined, undefined],
          [4, undefined, IF_ADDED],
        ]);
      });

      it("asks a member when the person who matches has another ID of the same system", async () => {
        const found = opened();
        const { s, known } = found;
        const ana = known.add("Ana", "ana@example.org");
        const { id } = await toSource(found);
        await boundTo(found, id, "D-9", ana);

        const same = await review(s, THREE);

        await expect(
          rowsIn(s, same.id, { group: "needs_decision" }),
        ).resolves.toMatchObject([
          {
            row: 2,
            reason: { code: "uncertain_match" },
            match: { record: `Person ${ana}` },
          },
        ]);

        const other = await review(s, THREE, { name: "Another system" });

        await expect(countsOf(s, other.id)).resolves.toMatchObject({
          no_change: 1,
          needs_decision: 0,
        });

        const plain = await review(
          s,
          fileOf("Ana,Reyes,ana@example.org,", "Ben,Okoro,ben@example.org,D-2"),
        );

        await expect(countsOf(s, plain.id)).resolves.toMatchObject({
          no_change: 1,
          needs_decision: 0,
        });
      });

      it("knows the other ID of a person who took over a merged record", async () => {
        const found = opened();
        const { s, bindings, known } = found;
        const ana = known.add("Ana", "ana@example.org");
        const loser = randomUUID();
        const { id } = await toSource(found);
        await boundTo(found, id, "D-9", loser);
        bindings.merge(
          world.A,
          { kind: "person", id: loser },
          { kind: "person", id: ana },
        );

        const { id: checked } = await review(s, THREE);

        await expect(countsOf(s, checked)).resolves.toMatchObject({
          needs_decision: 1,
          no_change: 0,
        });
      });

      it("requires a new choice when the predicted omission changes after a recheck", async () => {
        const { s, known } = opened();
        known.add("Ben", "ben@example.org");
        known.share("ben@example.org");
        const first = await review(s, THREE);
        await decide(s, first.id, 3, "add_as_new");
        s.answers.validate = () => ({ outcome: "accepted", changes: [] });
        await checkRows(s, target(await readImport(s, first.id)));
        await expect(countsOf(s, first.id)).resolves.toMatchObject({
          needs_decision: 1,
        });
      });

      it("requires a new decision when the same ID comes from a different source", async () => {
        const { s, known } = opened();
        known.add("Ben", "ben@example.org");
        known.share("ben@example.org");
        const first = await review(s, THREE);
        await decide(s, first.id, 3, "add_as_new");

        const changed = saved(
          await s.commands.confirmColumns(s.caller(), {
            ...target(await readImport(s, first.id)),
            columns: COLUMNS,
            source: { name: "Another system" },
          }),
        );

        await checkRows(s, target(changed));
        await expect(countsOf(s, first.id)).resolves.toMatchObject({
          needs_decision: 1,
        });
      });

      it.each([
        "the same people",
        "somebody else too",
        "the same people whose record changed",
      ])(
        "carries a decision to a new check only while the row fits %s",
        async (who) => {
          const { s, known } = opened();
          known.add("Cy", "cy@example.org");
          known.share("cy@example.org");
          const first = await review(s, THREE);
          await decide(s, first.id, 4, "add_as_new");

          if (who === "somebody else too") {
            known.add("Cy", "cy@example.org");
          }

          if (who === "the same people whose record changed") {
            const find = s.answers.find;
            s.answers.find = (person) => {
              const answer = find?.(person) ?? { found: "nobody" };

              return "records" in answer
                ? {
                    ...answer,
                    records: answer.records.map((record) => ({
                      ...record,
                      revision: "r2",
                    })),
                  }
                : answer;
            };
          }

          await checkRows(s, target(await readImport(s, first.id)));

          await expect(countsOf(s, first.id)).resolves.toMatchObject(
            who === "the same people"
              ? { new: 3, needs_decision: 0 }
              : { new: 2, needs_decision: 1 },
          );
        },
      );

      it.each(["first", "second"])(
        "holds for the unseen person when the %s source target is on staff",
        async (which) => {
          const found = opened();
          const { s, known } = found;
          const staff = known.add("One", "one@example.org");
          const hidden = known.add("Two", "two@example.org");
          const { id } = await toSource(found);
          await boundTo(found, id, "D-1", which === "first" ? staff : hidden);
          await boundTo(
            found,
            id,
            "D-1",
            which === "first" ? hidden : staff,
            "contact",
          );
          s.answers.staff = (person) => person === staff;
          s.answers.sight = (person) =>
            person === hidden
              ? { sight: "hidden" }
              : { sight: "seen", label: person, now: [] };

          const reviewed = await review(s, THREE);

          await expect(world.heldRows(reviewed.id)).resolves.toMatchObject([
            { row_number: 2, record_id: hidden },
          ]);
          expect(s.reported).toMatchObject([{ row: 2, recordId: hidden }]);
          expect(s.searched.map(({ row }) => row)).toEqual([3, 4]);
        },
      );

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

      it.each(
        guards.flatMap(([who, guard]) => [
          ["several people", who, guard] as const,
          ["a Shared mailbox", who, guard] as const,
        ]),
      )(
        "holds a row whose email fits %s when the second one is %s",
        async (where, _who, guard) => {
          const { s, known } = opened();
          known.add("Cy", "cy@example.org");
          guard(s, known.add("Cy", "cy@example.org"));

          if (where === "a Shared mailbox") {
            known.share("cy@example.org");
          }

          const { id } = await review(s, fileOf("Cy,Lind,cy@example.org,"));

          await expect(countsOf(s, id)).resolves.toMatchObject({
            held: 1,
            needs_decision: 0,
          });
        },
      );

      it("asks a member about a Shared mailbox nobody is known for", async () => {
        const { s } = opened();
        s.answers.find = () => ({ found: "shared_mailbox", records: [] });

        const { id } = await review(s, fileOf("Cy,Lind,cy@example.org,"));

        await expect(countsOf(s, id)).resolves.toMatchObject({
          held: 0,
          needs_decision: 1,
        });
      });

      it.each(guards)(
        "holds a row whose source ID is bound to a record that is gone and to a person who is %s",
        async (_who, guard) => {
          const found = opened();
          const { s, known } = found;
          const { id } = await toSource(found);
          const gone = randomUUID();
          const kept = known.add("Two", "two@example.org");
          await boundTo(found, id, "D-1", gone);
          await boundTo(found, id, "D-1", kept, "contact");
          s.answers.revision = (record) => (record === gone ? null : "r1");
          s.answers.sight = (record) =>
            record === gone
              ? { sight: "hidden" }
              : { sight: "seen", label: record, now: [] };
          guard(s, kept);

          const reviewed = await review(s, fileOf("Ana,Reyes,,D-1"));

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

      it.each([
        ["is too long", "x".repeat(201)],
        ["holds a control character", "D\u0007-1"],
      ])(
        "asks to correct a row whose source ID %s, and checks the other rows",
        async (_, sourceId) => {
          const { s } = opened();

          const { id } = await review(
            s,
            fileOf(
              `Ana,Reyes,ana@example.org,${sourceId}`,
              "Ben,Okoro,ben@example.org,D-2",
            ),
          );

          await expect(countsOf(s, id)).resolves.toMatchObject({
            new: 1,
            needs_fixing: 1,
          });
          await expect(
            rowsIn(s, id, { group: "needs_fixing" }),
          ).resolves.toMatchObject([
            {
              row: 2,
              problems: [
                {
                  label: "Donor ID",
                  happened: expect.stringMatching(/ID.*200/) as unknown,
                },
              ],
            },
          ]);
        },
      );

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
          pressConfirm(s, id, { planRevision: 1 }),
        ).resolves.toMatchObject({ outcome: "refused" });
        expect(peopleCount(s)).toBe(3);
        expect(bindingsIn(found)).toEqual(bound);
      });

      it("adds nobody when the source ID can't be bound, and one person each on the retry", async () => {
        const found = opened();
        const { s, bindings } = found;
        const { id } = await review(s, THREE);
        bindings.breakNextBinding();

        await expect(runImport(found, id)).rejects.toThrow(
          "unexpected_failure",
        );
        expect(peopleCount(s)).toBe(0);
        expect(bindings.saved()).toEqual([]);
        await expect(world.outcomes(id)).resolves.toEqual([]);

        await again(found);

        expect(bindingsIn(found)).toEqual([
          ["D-1", "person", "person_1", personIn(s, id, 2)],
          ["D-2", "person", "person_1", personIn(s, id, 3)],
        ]);
        expect(peopleCount(s)).toBe(3);
        await expect(world.outcomes(id)).resolves.toHaveLength(3);
      });

      it("adds nobody when the source ID can't be prepared for its binding", async () => {
        const found = opened();
        const { s, bindings } = found;
        const { id } = await review(s, THREE);

        await expect(
          runImport(
            {
              ...found,
              bindings: {
                ...bindings,
                sources: {
                  ...bindings.sources,
                  prepare: async () =>
                    await Promise.resolve({
                      outcome: "refused",
                      code: "no_real_carrier",
                    } as const),
                },
              },
            },
            id,
          ),
        ).rejects.toThrow("unexpected_failure");
        expect(s.asked).toEqual([]);
        await expect(world.outcomes(id)).resolves.toEqual([]);
      });

      it.each([
        ["source IDs", fileOf("Ana,Reyes,,D-1", "Ben,Okoro,,D-2"), 2],
        [
          "emails",
          fileOf("Ana,Reyes,ana@example.org,", "Ben,Okoro,ben@example.org,"),
          0,
        ],
      ])(
        "adds everyone once when one file with %s is imported twice at the same time",
        async (_, content, bound) => {
          const found = opened();
          const { s } = found;
          const one = await review(s, content);
          const two = await review(s, content);
          const pressed: { readonly outcome: string }[] = [];
          await confirm(s, two.id);

          await drain(
            world.work,
            jobFor(found, {
              owners: {
                addPerson: async (person) => {
                  if (pressed.length === 0) {
                    pressed.push(await pressConfirm(s, one.id));
                  }

                  return await s.owners.addPerson(person);
                },
              },
            }),
            s.planBox,
          );
          await again(found);

          expect(pressed).toMatchObject([
            { outcome: "recorded", import: { status: "waiting_to_start" } },
          ]);

          expect(peopleCount(s)).toBe(2);
          expect(bindingsIn(found)).toHaveLength(bound);
          await expect(view(s, two.id)).resolves.toMatchObject({
            outcomes: { written: 2, notWritten: 0 },
          });
          await expect(view(s, one.id)).resolves.toMatchObject({
            outcomes: { written: 0, notWritten: 2 },
          });
          await expect(world.outcomes(one.id)).resolves.toMatchObject([
            { row_number: 2, reason_code: "changed_since_check" },
            { row_number: 3, reason_code: "changed_since_check" },
          ]);
        },
      );

      it.each([
        ["source IDs", fileOf("Ana,Reyes,,D-1")],
        ["emails", fileOf("Ana,Reyes,ana@example.org,")],
      ])(
        "adds nobody again for a colleague after the answer was lost and the assignment ended, with %s",
        async (_, content) => {
          const found = opened();
          const { s } = found;
          const { id } = await review(s, content);

          await expect(
            runImport(found, id, {
              owners: {
                addPerson: async (person) => {
                  await s.owners.addPerson(person);
                  throw new Error("connection lost");
                },
              },
            }),
          ).rejects.toThrow("unexpected_failure");
          await world.endAssignment(world.A);
          await again(found);
          await s.handToColleague();

          const next = await review(s, content);

          await expect(countsOf(s, next.id)).resolves.toMatchObject({
            new: 0,
            no_change: 1,
          });
          expect(peopleCount(s)).toBe(1);
        },
      );

      it("adds nobody when a row comes without the facts of its source", async () => {
        const found = opened();
        const { s } = found;
        const { id } = await review(s, THREE);

        await expect(
          runImport(found, id, {
            work: {
              ...world.work,
              rpc: async (name, args) => {
                const answer = await world.work.rpc(name, args);

                return name === "read_import_chunk_sources" && "data" in answer
                  ? {
                      data: {
                        ...z.looseObject({}).parse(answer.data),
                        rows: [],
                      },
                    }
                  : answer;
              },
            },
          }),
        ).rejects.toThrow("unexpected_failure");
        expect(s.asked).toEqual([]);
      });

      it("gives the row the same person when only the answer was lost", async () => {
        const found = opened();
        const { s } = found;
        const { id } = await review(s, THREE);
        const lost = [true];

        await expect(
          runImport(found, id, {
            owners: {
              addPerson: async (person) => {
                const answer = await s.owners.addPerson(person);

                if (lost.pop() === true) {
                  throw new Error("connection lost");
                }

                return answer;
              },
            },
          }),
        ).rejects.toThrow("unexpected_failure");
        await again(found);

        expect(peopleCount(s)).toBe(3);
        await expect(world.outcomes(id)).resolves.toMatchObject([
          { row_number: 2, added_record_id: personIn(s, id, 2) },
          { row_number: 3, added_record_id: personIn(s, id, 3) },
          { row_number: 4, added_record_id: personIn(s, id, 4) },
        ]);
      });

      it("says beside whom a member decided to add a row, and only for that row", async () => {
        const found = opened();
        const { s, known } = found;

        const fitting = [
          known.add("Benedict", "ben@example.org"),
          known.add("Ben", "ben@example.org"),
        ];

        const { id } = await review(s, THREE);
        await decide(s, id, 3, "add_as_new");

        await runImport(found, id);

        expect(
          s.asked.map(({ origin, separateFrom }) => [
            origin.row,
            separateFrom.toSorted(),
          ]),
        ).toEqual([
          [2, []],
          [3, fitting.toSorted()],
          [4, []],
        ]);
        expect(peopleCount(s)).toBe(3);
      });

      it.each([
        ["leave_out", "left_out"],
        ["use_match", "no_change"],
      ])(
        "explains what happens to the email before changing %s to Add",
        async (choice, group) => {
          const { s, known } = opened();
          known.add("Mary", "home@example.org");

          const { id } = await review(
            s,
            fileOf("John,Reyes,home@example.org,"),
          );

          await decide(s, id, 2, choice);
          await s.handToColleague();

          const [row] = await rowsIn(s, id, { group });
          expect(row?.decision?.choice).toBe(choice);
          expect(row?.choices).toContainEqual({
            choice: "add_as_new",
            label: "Add as a new person",
            noticeIfChosen: ADDING,
          });
          expect(row?.notice).toBe(IF_ADDED);

          await decide(s, id, 2, "add_as_new", row?.decision?.id);
          await expect(rowsIn(s, id, { group: "new" })).resolves.toMatchObject([
            {
              row: 2,
              decision: { choice: "add_as_new" },
              choices: [
                { choice: "add_as_new" },
                { choice: "use_match", noticeIfChosen: IF_ADDED },
                { choice: "leave_out", noticeIfChosen: IF_ADDED },
              ],
              notice: ADDING,
            },
          ]);
        },
      );

      it("leaves the address with the person who has it, and says so before Confirm and in the results", async () => {
        const found = opened();
        const { s, known } = found;
        const mary = known.add("Mary", "home@example.org");

        const content = fileOf(
          "Mary,Reyes,home@example.org,",
          "John,Reyes,home@example.org,",
          "Cy,Lind,cy@example.org,",
        );

        const { id } = await review(s, content);
        expect(
          s.validated.flatMap(({ row, record, separateFrom }) =>
            record === undefined ? [[row, separateFrom]] : [],
          ),
        ).toEqual([
          [3, [mary]],
          [4, []],
        ]);
        await expect(
          rowsIn(s, id, { group: "needs_decision" }),
        ).resolves.toMatchObject([{ row: 3, notice: IF_ADDED }]);
        await expect(
          s.queries.readRows(s.caller(), {
            importId: id,
            planRevision: 1,
            group: "needs_decision",
          }),
        ).resolves.toMatchObject({
          reasons: [
            {
              nextStep:
                "Decide if this is the same person. If you add someone as new, any email address already in Asym stays with its current holder.",
            },
          ],
        });

        await decide(s, id, 3, "leave_out");

        const other = await review(s, content);
        await decide(s, other.id, 3, "add_as_new");
        await expect(
          rowsIn(s, other.id, { group: "new" }),
        ).resolves.toMatchObject([
          { row: 3, notice: ADDING },
          { row: 4, notice: undefined },
        ]);

        await runImport(found, other.id);

        await expect(world.outcomes(other.id)).resolves.toMatchObject([
          { row_number: 3, outcome: "added", left_out_fields: ["email"] },
          { row_number: 4, outcome: "added", left_out_fields: null },
        ]);
        await expect(results(s, other.id)).resolves.toMatchObject([
          {
            row: 3,
            happened: "Added",
            notes: [
              "Added without the email address, which belongs to somebody already in Asym.",
            ],
          },
          { row: 4, happened: "Added", notes: [] },
        ]);
        await expect(view(s, other.id)).resolves.toMatchObject({
          status: { code: "done" },
          outcomes: { written: 2, notWritten: 0 },
        });

        s.take("imports.prepare");
        await expect(
          rowsIn(s, id, { group: "left_out" }),
        ).resolves.toMatchObject([
          { row: 3, notice: undefined, choices: undefined },
        ]);
      });

      it("tells only a viewer who may see everybody that fits who keeps the address", async () => {
        const found = opened();
        const { s, known } = found;
        const mary = known.add("Mary", "home@example.org");
        const content = fileOf("John,Reyes,home@example.org,");
        const first = await review(s, content);
        await decide(s, first.id, 2, "add_as_new");
        await runImport(found, first.id);
        const { id } = await review(s, content);
        const { sight } = s.answers;

        const inReview = async () => {
          const page = await s.queries.readRows(s.caller(), {
            importId: id,
            planRevision: 1,
            group: "needs_decision",
          });

          if (page.outcome === "refused") {
            throw new Error(page.code);
          }

          return page;
        };

        const open = await inReview();
        expect(open).toMatchObject({
          rows: [{ row: 2, notice: IF_ADDED }],
          reasons: [
            {
              code: "shared_mailbox",
              nextStep:
                "Decide if this person is already in Asym. If you add someone as new, any email address already in Asym stays with its current holder.",
            },
          ],
        });

        const hideMary = () => {
          s.answers.sight = (person, viewer) =>
            person === mary
              ? { sight: "hidden" }
              : (sight?.(person, viewer) ?? { sight: "hidden" });
        };

        hideMary();
        const partly = await inReview();
        expect(partly.rows).toMatchObject([{ row: 2, notice: undefined }]);
        expect(partly.reasons).toEqual(open.reasons);

        s.answers.sight = sight;
        await decide(s, id, 2, "add_as_new");
        await runImport(found, id);

        await expect(results(s, id)).resolves.toMatchObject([
          {
            row: 2,
            notes: [
              "Added without the email address, which belongs to somebody already in Asym.",
            ],
          },
        ]);

        hideMary();
        await expect(results(s, id)).resolves.toMatchObject([
          { row: 2, notes: ["Added without the email address."] },
        ]);
      });

      it("finds a person who shares an address again, and asks a member", async () => {
        const found = opened();
        const { s, known } = found;
        known.add("Mary", "home@example.org");
        const content = fileOf("John,Reyes,home@example.org,");
        const { id } = await review(s, content);
        await decide(s, id, 2, "add_as_new");
        await runImport(found, id);

        const next = await review(s, content);
        const john = personIn(s, id, 2) ?? "";

        await expect(
          rowsIn(s, next.id, { group: "needs_decision" }),
        ).resolves.toMatchObject([
          {
            row: 2,
            reason: { code: "shared_mailbox" },
            match: { record: `Person ${john}` },
          },
        ]);
        await expect(
          countsOf(s, (await review(s, fileOf("Mary,R,home@example.org,"))).id),
        ).resolves.toMatchObject({ no_change: 0, needs_decision: 1 });
      });

      it("adds nobody when somebody else fits a decided row by now", async () => {
        const found = opened();
        const { s, known } = found;
        known.add("Benedict", "ben@example.org");
        const { id } = await review(s, THREE);
        await decide(s, id, 3, "add_as_new");
        known.add("Ben", "ben@example.org");

        await runImport(found, id);

        expect(peopleCount(s)).toBe(2);
        await expect(results(s, id, "not_added")).resolves.toMatchObject([
          { row: 3 },
        ]);
        expect(s.filed).toEqual([]);
      });

      it("adds one person when two imports with the same decision run one after the other", async () => {
        const found = opened();
        const { s, known } = found;
        known.add("Benedict", "ben@example.org");
        const content = fileOf("Ben,Okoro,ben@example.org,");
        const one = await review(s, content);
        const two = await review(s, content);
        await decide(s, one.id, 2, "add_as_new");
        await decide(s, two.id, 2, "add_as_new");

        await runImport(found, one.id);
        await runImport(found, two.id);

        expect(peopleCount(s)).toBe(1);
        await expect(world.outcomes(two.id)).resolves.toMatchObject([
          { row_number: 2, reason_code: "changed_since_check" },
        ]);
      });

      it.each(
        (["Benedict", "Bennet"] as const).flatMap((name) =>
          guards.map(([who, guard]) => [name, who, guard] as const),
        ),
      )(
        "adds nobody beside %s who is %s since the decision, and files nothing",
        async (name, _who, guard) => {
          const found = opened();
          const { s, known } = found;

          const fitting = new Map(
            ["Benedict", "Bennet"].map((first) => [
              first,
              known.add(first, "ben@example.org"),
            ]),
          );

          const { id } = await review(s, THREE);
          await decide(s, id, 3, "add_as_new");
          guard(s, fitting.get(name) ?? "");

          await runImport(found, id);

          expect(s.asked.map(({ origin }) => origin.row)).toEqual([2, 4]);
          expect(s.filed).toEqual([]);
          await expect(world.outcomes(id)).resolves.toMatchObject([
            { row_number: 2, outcome: "added" },
            { row_number: 3, reason_code: "changed_since_check" },
            { row_number: 4, outcome: "added" },
          ]);
        },
      );

      it("says on the button how many people come in when a source ID stands in two rows", async () => {
        const { s } = opened();

        const { id } = await review(
          s,
          fileOf(
            "Ana,Reyes,ana@example.org,D-1",
            "Ana,Okoro,second@example.org,D-1",
            "Ben,Okoro,ben@example.org,D-2",
          ),
        );

        await expect(view(s, id)).resolves.toMatchObject({
          confirm: "Add 2 people",
          plan: { rows: 3 },
        });
      });

      it.each(guards)(
        "does not fill or bind when another fitted person is now %s",
        async (_, guard) => {
          const found = opened();
          const { s, known } = found;
          const ben = known.add("Ben", "ben@example.org");
          const other = known.add("Bennet", "ben@example.org");
          known.share("ben@example.org");
          s.answers.validate = ({ record }) =>
            record === undefined
              ? { outcome: "accepted", changes: [], leftOut: ["email"] }
              : {
                  outcome: "accepted",
                  changes: [
                    { field: "last_name", kept: false, result: "Okoro" },
                  ],
                };

          const { id } = await review(
            s,
            fileOf("Ben,Okoro,ben@example.org,D-2", "Cy,Lind,cy@example.org,"),
          );

          await decide(s, id, 2, "use_match", null, ben);
          const fill = vi.fn(s.owners.fillInPerson);
          guard(s, other);
          await runImport(found, id, { owners: { fillInPerson: fill } });
          expect(fill).not.toHaveBeenCalled();
          expect(bindingsIn(found)).toEqual([]);
          await expect(world.outcomes(id)).resolves.toMatchObject([
            { outcome: "not_filled_in", reason_code: "changed_since_check" },
            { outcome: "added" },
          ]);
        },
      );

      it("asks once for each chunk who is protected by now", async () => {
        const found = opened();
        const { s, known } = found;
        known.add("Benedict", "ben@example.org");
        known.add("Cyrus", "cy@example.org");
        const { id } = await review(s, THREE);
        await decide(s, id, 3, "add_as_new");
        await decide(s, id, 4, "add_as_new");
        const asked: number[] = [];

        await runImport(found, id, {
          owners: {
            staffAmong: async (question) => {
              asked.push(question.recordIds.length);

              return await s.owners.staffAmong(question);
            },
          },
        });

        expect(asked).toEqual([2]);
      });

      it.each(["Smith", "Brown"])(
        "adds two people of one file with one email and first name when their source IDs differ, the second one named %s",
        async (lastName) => {
          const found = opened();
          const { s } = found;

          const content = fileOf(
            "John,Smith,office@example.org,1001",
            `John,${lastName},office@example.org,1002`,
          );

          const { id } = await review(s, content);
          const request = { importId: id, planRevision: 1 };

          const page = await s.queries.readRows(s.caller(), {
            ...request,
            group: "needs_decision",
          });

          if (page.outcome === "refused") {
            throw new Error(page.code);
          }

          await expect(
            s.commands.decideHolder(s.caller(), {
              ...request,
              row: 3,
              seenAddress: page.rows[0]?.sharedAddress?.seen ?? 0,
              keepsAddress: true,
              operationId: randomUUID(),
            }),
          ).resolves.toMatchObject({ outcome: "recorded" });
          await runImport(found, id);

          expect(bindingsIn(found)).toEqual([
            ["1001", "person", "person_1", personIn(s, id, 2)],
            ["1002", "person", "person_1", personIn(s, id, 3)],
          ]);
          expect(peopleCount(s)).toBe(2);

          const next = await review(s, content);
          await expect(countsOf(s, next.id)).resolves.toMatchObject({
            new: 0,
            no_change: 2,
          });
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

      it("answers the same for an erased ID, an ID of a hidden person and a hidden person who matches", async () => {
        const found = opened();
        const { s, bindings, known } = found;
        const telemetry = recordedTelemetry();

        const { id } = await review(
          s,
          fileOf(
            "Ana,Reyes,,D-1",
            "Ben,Okoro,,D-2",
            "Cy,Lind,cy@example.org,",
            "Dee,Moss,,D-4",
          ),
        );

        const { namespace } = await namespaceOf(s, id);
        bindings.erase({ namespace, recordFamily: "person", sourceId: "D-1" });
        await boundTo(found, id, "D-2", randomUUID());
        known.add("Cy", "cy@example.org");
        s.answers.sight = () => ({ sight: "hidden" });

        await runImport(found, id, { telemetry });

        expect(peopleCount(s)).toBe(1);

        const stored = await world.outcomes(id);
        const refused = stored.filter(({ outcome }) => outcome !== "added");
        const shown = await results(s, id, "not_added");

        expect(refused.map((each) => each.row_number)).toEqual([2, 3, 4]);
        expect(shown.map(({ row }) => row)).toEqual([2, 3, 4]);

        for (const [rows, name] of [
          [refused, "row_number"],
          [shown, "row"],
        ] as const) {
          expect(
            new Set(rows.map((each) => JSON.stringify({ ...each, [name]: 0 })))
              .size,
          ).toBe(1);
        }

        expect(refused[0]).toMatchObject({
          reason_code: "changed_since_check",
        });
        expect(JSON.stringify(shown)).not.toMatch(
          /eras|delet|remov|exist|already|people list|check the rows/i,
        );
        expect(telemetry.written()).not.toMatch(
          /changed_since_check|erased|bound/,
        );
      });

      it("shows a stored refusal it does not know in the same neutral words", async () => {
        const found = opened();
        const { s } = found;

        const { id } = await review(
          s,
          fileOf("Ana,Reyes,,D-1", "Ben,Okoro,,D-2"),
        );

        s.answers.next = () => ({
          outcome: "refused",
          code: "changed_since_check",
        });

        await runImport(found, id, {
          work: {
            ...world.work,
            rpc: async (name, args) =>
              await world.work.rpc(
                name,
                name === "record_import_outcomes"
                  ? {
                      ...args,
                      p_outcomes: OUTCOMES_SENT.parse(args.p_outcomes).map(
                        (outcome, index) =>
                          index === 0
                            ? {
                                ...outcome,
                                reason_code: "from_another_release",
                              }
                            : outcome,
                      ),
                    }
                  : args,
              ),
          },
        });

        await expect(world.outcomes(id)).resolves.toMatchObject([
          { reason_code: "from_another_release" },
          { reason_code: "changed_since_check" },
        ]);

        const [first, second] = await results(s, id, "not_added");
        expect(first).toEqual({ ...second, row: 2 });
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
              (_, index) => `Ben,Okoro,ben@example.org,B-${index}`,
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

        expect(
          found.bindings.saved().find(({ sourceId }) => sourceId === "B-0")
            ?.target.id,
        ).toBe(personId);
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

      it("links an added row whatever else is said about its outcome", async () => {
        const found = await undecided();
        const { s, id } = found;
        await runImport(found, id);

        const queries = createImportQueries({
          ...s.ports,
          openReview: (person) => {
            const records = openImportReview(person, clientOf(world.work));

            return {
              ...records,
              readRows: async (asked) => {
                const answered = await records.readRows(asked);

                if (answered.error !== null) {
                  return answered;
                }

                const page = REVIEW_ROWS.parse(answered.data);

                return {
                  ...answered,
                  data: {
                    ...page,
                    rows: page.rows.map((row) => ({
                      ...row,
                      outcome_code: "owner_refused",
                    })),
                  },
                };
              },
            };
          },
        });

        await expect(
          queries.readOutcomes(s.caller(), { importId: id, outcome: "added" }),
        ).resolves.toMatchObject({
          rows: [
            { row: 2 },
            { row: 3, duplicate: expect.any(Object) as unknown },
          ],
        });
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
          { row: 2, happened: "Added", notes: [] },
          {
            row: 3,
            happened: "Added",
            notes: [
              "Added without the email address, which belongs to somebody already in Asym.",
            ],
          },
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

      it.each(["record_import_outcomes", "record_import_duplicates"])(
        "keeps a single holder and a single filing after losing %s",
        async (name) => {
          const found = opened();
          const { s } = found;

          const { id } = await review(
            s,
            fileOf("Ana,Lee,x@e.org,1", "Ana,Liu,x@e.org,2"),
          );

          const request = { importId: id, planRevision: 1 };

          const page = await s.queries.readRows(s.caller(), {
            ...request,
            group: "needs_decision",
          });

          if (page.outcome === "refused") {
            throw new Error(page.code);
          }

          await expect(
            s.commands.decideHolder(s.caller(), {
              ...request,
              row: 3,
              operationId: randomUUID(),
              keepsAddress: true,
              seenAddress: page.rows[0]?.sharedAddress?.seen,
            }),
          ).resolves.toMatchObject({ outcome: "recorded" });
          await expect(
            runImport(found, id, {
              work: failingOnce(world.work, name, "after"),
            }),
          ).rejects.toThrow("unexpected_failure");
          await again(found);
          expect(peopleCount(s)).toBe(2);
          expect(s.addedWithout.size).toBe(1);
          expect(s.duplicates.size).toBe(1);
          await expect(world.duplicates(id)).resolves.toHaveLength(1);
          await expect(world.outcomes(id)).resolves.toMatchObject([
            { outcome: "added", left_out_fields: ["email"] },
            { outcome: "added", left_out_fields: null },
          ]);
        },
      );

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

      it("records nothing when the owner answers one row too few, and files them all on the next try", async () => {
        const found = await undecided(2);
        const { s, id } = found;

        await expect(
          runImport(found, id, {
            owners: {
              fileDuplicates: async (question) => {
                const answers = await s.owners.fileDuplicates(question);

                return answers.slice(0, -1);
              },
            },
          }),
        ).rejects.toThrow("unexpected_failure");
        await expect(world.duplicates(id)).resolves.toEqual([]);
        await expect(view(s, id)).resolves.toMatchObject({ filing: true });

        await again(found);
        await expect(world.duplicates(id)).resolves.toHaveLength(2);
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
        const chunks = await runImport(found, id);

        expect(chunks.at(-1)).toEqual({
          outcome: "completed",
          result: { added: 0, notAdded: 0 },
          next: "none",
          replayed: false,
        });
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

      it.each([
        "read_import_unfiled_duplicates",
        "record_import_duplicates",
        "permission",
      ])(
        "explains why filing stopped after losing access at %s",
        async (point) => {
          const found = await undecided();
          const { s, id } = found;

          await runImport(found, id, {
            work: {
              ...world.work,
              rpc: async (name, args) => {
                if (name === point) {
                  await world.endAssignment(world.A);
                }

                if (
                  point === "permission" &&
                  name === "read_import_unfiled_duplicates"
                ) {
                  s.take("imports.run");
                }

                return await world.work.rpc(name, args);
              },
            },
          });

          expect(s.filed).toHaveLength(
            point === "record_import_duplicates" ? 1 : 0,
          );

          if (point === "permission") {
            s.limit("imports.run", new Date("2027-05-02T00:00:00Z"));
          } else {
            await s.handToColleague();
          }

          await expect(view(s, id)).resolves.toMatchObject({
            filing: false,
            notice: expect.stringContaining(
              "possible duplicates wasn't finished because",
            ) as unknown,
            outcomes: { written: 2 },
          });
        },
      );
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

        bindings.breakNextBinding();

        await expect(
          drain(world.work, jobFor(found, { telemetry }), s.planBox),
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

      it("hides an unavailable restriction in every person's change preview", async () => {
        const { s, known } = opened();
        known.add("Cy", "cy@example.org");
        known.add("Cyrus", "cy@example.org");
        s.offer([
          ...FIELDS,
          {
            key: "no_mail",
            label: "No mail",
            kind: "restriction",
            cardinality: "single",
            required: false,
          },
        ]);

        const { id } = await toReview(
          s,
          "First name,Last Name,Email,Donor ID,No mail\nCy,Lind,cy@example.org,,yes",
          1,
          [...COLUMNS, { column: 5, field: "no_mail" }],
          SOURCE,
        );

        const wanted = { group: "needs_decision" };
        const visible = { changes: [{ label: "No mail", inYourFile: "yes" }] };
        await expect(rowsIn(s, id, wanted)).resolves.toMatchObject([
          { ...visible, matches: [visible, visible] },
        ]);

        s.answers.mayEdit = (field) => field !== "no_mail";
        const rows = await rowsIn(s, id, wanted);
        expect(rows).toMatchObject([
          { changes: [], matches: [{ changes: [] }, { changes: [] }] },
        ]);
        expect(JSON.stringify(rows)).not.toContain("yes");
      });
    });
  });
}
