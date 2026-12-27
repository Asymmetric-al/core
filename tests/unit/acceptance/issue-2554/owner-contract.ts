import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import {
  lookUpMoneyReference,
  lookUpSource,
  readProvenance,
  recordSourceBinding,
} from "../../../../packages/api/src/admin/imports-migration/source-bindings";
import type { RunContext } from "../../../../packages/api/src/admin/imports-migration/source-bindings";
import type { TargetKind } from "../../../../packages/api/src/admin/imports-migration/source-binding-ports";
import type { World } from "./owner-doubles";

const NOT_FOUND = { outcome: "refused", code: "import_not_found" };
const BAD_REQUEST = { outcome: "refused", code: "request_refused" };

const make = (kind: TargetKind) => ({ kind, id: randomUUID() });

export function describeOwnerContract(name: string, setup: () => World) {
  describe(name, () => {
    let world: World;
    let context: RunContext;
    let namespaceId: string;

    beforeEach(() => {
      world = setup();
      context = {
        tenantId: world.A,
        actorId: randomUUID(),
        runId: randomUUID(),
      };
      namespaceId = world.addNamespace(world.A).id;
    });

    const row = (sourceId = "P-1001", recordFamily = "person") => ({
      namespaceId,
      recordFamily,
      sourceId,
    });

    describe("writing a binding", () => {
      it("binds one source row to a target for each role", async () => {
        const targets = [
          { bindingRole: "person_1", target: make("person") },
          { bindingRole: "person_2", target: make("person") },
          { bindingRole: "household", target: make("household") },
          { bindingRole: "organization", target: make("organization") },
          { bindingRole: "contact", target: make("person") },
        ];

        for (const entry of targets) {
          await expect(
            recordSourceBinding(world, context, { ...row(), ...entry }),
          ).resolves.toMatchObject({ outcome: "recorded" });
        }

        await expect(lookUpSource(world, context, row())).resolves.toEqual({
          outcome: "bound",
          targets,
        });
      });

      it("binds a source household as its own record family", async () => {
        const household = make("household");
        const person = make("person");

        await recordSourceBinding(world, context, {
          ...row("77", "household"),
          bindingRole: "household",
          target: household,
        });
        await recordSourceBinding(world, context, {
          ...row("77", "person"),
          bindingRole: "person_1",
          target: person,
        });

        await expect(
          lookUpSource(world, context, row("77", "household")),
        ).resolves.toEqual({
          outcome: "bound",
          targets: [{ bindingRole: "household", target: household }],
        });
        await expect(
          lookUpSource(world, context, row("77", "person")),
        ).resolves.toEqual({
          outcome: "bound",
          targets: [{ bindingRole: "person_1", target: person }],
        });
      });

      it("returns the binding that exists when the same target is written again", async () => {
        const request = {
          ...row(),
          bindingRole: "person_1",
          target: make("person"),
        };

        const first = await recordSourceBinding(world, context, request);

        const second = await recordSourceBinding(
          world,
          { ...context, actorId: randomUUID(), runId: randomUUID() },
          request,
        );

        expect(second).toEqual({ ...first, outcome: "existing" });
        expect(world.saved()).toHaveLength(1);
      });

      it("refuses a different target and keeps the first", async () => {
        const first = make("person");
        const request = { ...row(), bindingRole: "person_1" };
        await recordSourceBinding(world, context, {
          ...request,
          target: first,
        });

        await expect(
          recordSourceBinding(world, context, {
            ...request,
            target: make("person"),
          }),
        ).resolves.toEqual({
          outcome: "refused",
          code: "binding_target_conflict",
        });
        expect(world.saved().map(({ target }) => target)).toEqual([first]);
      });

      it("treats the survivor of the remembered record as the same target", async () => {
        const loser = make("person");
        const survivor = make("person");
        const request = { ...row(), bindingRole: "person_1" };
        await recordSourceBinding(world, context, {
          ...request,
          target: loser,
        });
        world.merge(world.A, loser, survivor);

        await expect(
          recordSourceBinding(world, context, { ...request, target: survivor }),
        ).resolves.toMatchObject({
          outcome: "existing",
          binding: { target: loser },
        });
      });

      it("attributes the binding to the acting person and the run, with identifiers only", async () => {
        const target = make("person");
        await recordSourceBinding(world, context, {
          ...row(),
          bindingRole: "person_1",
          target,
        });

        expect(world.saved()).toEqual([
          {
            namespace: {
              tenantId: world.A,
              environment: "preview",
              sourceSystem: "sitestacker",
              installation: "main",
              mode: "live",
            },
            recordFamily: "person",
            sourceId: "P-1001",
            bindingRole: "person_1",
            target,
            actorId: context.actorId,
            runId: context.runId,
          },
        ]);
      });

      it.each([
        ["a tenant", { tenantId: randomUUID() }],
        ["an environment", { environment: "production" }],
        ["an actor", { actorId: randomUUID() }],
        ["a run", { runId: randomUUID() }],
        ["a file digest", { fileDigest: "a".repeat(64) }],
        ["an unknown role", { bindingRole: "person_3" }],
        ["a household in a person's role", { target: make("household") }],
        ["an empty source ID", { sourceId: "" }],
        ["a source ID with a line break", { sourceId: "1\n2" }],
        ["a source ID with a space at the end", { sourceId: "12 " }],
      ])("refuses a request that names %s", async (_label, extra) => {
        await expect(
          recordSourceBinding(world, context, {
            ...row(),
            bindingRole: "person_1",
            target: make("person"),
            ...extra,
          }),
        ).resolves.toEqual(BAD_REQUEST);
        expect(world.saved()).toEqual([]);
      });
    });

    describe("looking a source up", () => {
      const bind = async (sourceId: string, target = make("person")) => {
        await recordSourceBinding(world, context, {
          ...row(sourceId),
          bindingRole: "person_1",
          target,
        });

        return target;
      };

      it("follows a chain of merges to the survivor", async () => {
        const first = await bind("P-1");
        const second = make("person");
        const last = make("person");
        world.merge(world.A, first, second);
        world.merge(world.A, second, last);

        await expect(lookUpSource(world, context, row("P-1"))).resolves.toEqual(
          {
            outcome: "bound",
            targets: [{ bindingRole: "person_1", target: last }],
          },
        );
      });

      it("answers erased for a tombstoned source ID, and a later row re-creates nobody", async () => {
        await bind("P-1");

        const { namespace } = world.saved()[0] ?? {};

        if (namespace === undefined) {
          throw new TypeError("No binding was saved");
        }

        world.erase({ namespace, recordFamily: "person", sourceId: "P-1" });
        const before = world.saved().length;

        await expect(lookUpSource(world, context, row("P-1"))).resolves.toEqual(
          { outcome: "erased" },
        );
        await expect(
          recordSourceBinding(world, context, {
            ...row("P-1"),
            bindingRole: "person_2",
            target: make("person"),
          }),
        ).resolves.toEqual({ outcome: "erased" });
        expect(world.saved()).toHaveLength(before);
      });

      it("erases one source record, and nothing that only shares its source ID", async () => {
        const { id, namespace } = world.addNamespace(world.A);
        world.erase({ namespace, recordFamily: "person", sourceId: "P-1" });
        const erased = { ...row("P-1"), namespaceId: id };

        await expect(lookUpSource(world, context, erased)).resolves.toEqual({
          outcome: "erased",
        });

        const others = [
          { ...erased, recordFamily: "household" },
          { ...erased, sourceId: "P-2" },
          ...(
            [
              { installation: "second" },
              { sourceSystem: "donorbox" },
              { mode: "test" },
              { environment: "production" },
            ] as const
          ).map((parts) => ({
            ...erased,
            namespaceId: world.addNamespace(world.A, parts).id,
          })),
        ].map((source) => ({ tenantId: world.A, source }));

        others.push({
          tenantId: world.B,
          source: { ...erased, namespaceId: world.addNamespace(world.B).id },
        });

        for (const { tenantId, source } of others) {
          const viewer = { ...context, tenantId };

          await expect(lookUpSource(world, viewer, source)).resolves.toEqual({
            outcome: "unbound",
          });
          await expect(
            recordSourceBinding(world, viewer, {
              ...source,
              bindingRole: "person_1",
              target: make("person"),
            }),
          ).resolves.toMatchObject({ outcome: "recorded" });
        }
      });

      it("answers erased for the source IDs of records merged into an erased one", async () => {
        const loser = await bind("P-1");
        const survivor = await bind("P-2");
        const bystander = await bind("P-3");
        world.merge(world.A, loser, survivor);
        world.eraseTarget(world.A, survivor);

        for (const sourceId of ["P-1", "P-2"]) {
          await expect(
            lookUpSource(world, context, row(sourceId)),
          ).resolves.toEqual({ outcome: "erased" });
          await expect(
            recordSourceBinding(world, context, {
              ...row(sourceId),
              bindingRole: "person_1",
              target: make("person"),
            }),
          ).resolves.toEqual({ outcome: "erased" });
        }

        await expect(lookUpSource(world, context, row("P-3"))).resolves.toEqual(
          {
            outcome: "bound",
            targets: [{ bindingRole: "person_1", target: bystander }],
          },
        );
      });

      it("answers unbound for a source ID nobody saved", async () => {
        await bind("7");

        await expect(lookUpSource(world, context, row("007"))).resolves.toEqual(
          { outcome: "unbound" },
        );
      });

      it.each([
        ["a tenant", { tenantId: randomUUID() }],
        ["an environment", { environment: "production" }],
        ["a file digest", { fileDigest: "a".repeat(64) }],
      ])("refuses a lookup that names %s", async (_label, extra) => {
        const request = { ...row(), ...extra };

        await expect(lookUpSource(world, context, request)).resolves.toEqual(
          BAD_REQUEST,
        );
        await expect(
          lookUpMoneyReference(world, context, request),
        ).resolves.toEqual(BAD_REQUEST);
      });

      it("rests on the source ID and never on the file", async () => {
        const importFile = async (file: {
          digest: string;
          sourceIds: readonly string[];
        }) => {
          const landed = new Map<string, string>();

          for (const sourceId of file.sourceIds) {
            const known = await lookUpSource(world, context, row(sourceId));

            const target =
              known.outcome === "bound"
                ? (known.targets[0]?.target ?? make("person"))
                : await bind(sourceId);

            landed.set(sourceId, target.id);
          }

          return landed;
        };

        const january = await importFile({
          digest: "a".repeat(64),
          sourceIds: ["1", "2"],
        });

        const february = await importFile({
          digest: "b".repeat(64),
          sourceIds: ["2", "1", "3"],
        });

        expect(february.get("1")).toBe(january.get("1"));
        expect(february.get("2")).toBe(january.get("2"));
        expect(new Set(february.values()).size).toBe(3);
        expect(world.saved()).toHaveLength(3);
      });

      it("keeps installations, modes and environments apart", async () => {
        await bind("P-1");

        for (const parts of [
          { installation: "second" },
          { mode: "test" },
          { environment: "production" },
          { sourceSystem: "donorbox" },
        ] as const) {
          const other = world.addNamespace(world.A, parts);

          await expect(
            lookUpSource(world, context, {
              ...row("P-1"),
              namespaceId: other.id,
            }),
          ).resolves.toEqual({ outcome: "unbound" });
        }
      });

      it("lands a later row on the record the first importer saved for that source ID", async () => {
        const target = make("person");

        const { id, namespace } = world.addNamespace(world.A, {
          installation: "first-import",
        });

        world.holdFromFirstImport({
          namespace,
          recordFamily: "person",
          sourceId: "legacy-42",
          bindingRole: "person_1",
          target,
          actorId: randomUUID(),
          runId: randomUUID(),
        });
        const later = { ...row("legacy-42"), namespaceId: id };

        await expect(lookUpSource(world, context, later)).resolves.toEqual({
          outcome: "bound",
          targets: [{ bindingRole: "person_1", target }],
        });
        await expect(
          recordSourceBinding(world, context, {
            ...later,
            bindingRole: "person_1",
            target,
          }),
        ).resolves.toMatchObject({ outcome: "existing" });
        await expect(
          recordSourceBinding(world, context, {
            ...later,
            bindingRole: "person_1",
            target: make("person"),
          }),
        ).resolves.toEqual({
          outcome: "refused",
          code: "binding_target_conflict",
        });
        expect(world.saved()).toHaveLength(1);
      });
    });

    describe("another organization's namespace", () => {
      it("is not found, like one that never existed", async () => {
        const theirs = world.addNamespace(world.B);

        for (const id of [theirs.id, randomUUID()]) {
          const source = { ...row(), namespaceId: id };

          await expect(lookUpSource(world, context, source)).resolves.toEqual(
            NOT_FOUND,
          );
          await expect(
            lookUpMoneyReference(world, context, source),
          ).resolves.toEqual(NOT_FOUND);
          await expect(
            recordSourceBinding(world, context, {
              ...source,
              bindingRole: "person_1",
              target: make("person"),
            }),
          ).resolves.toEqual(NOT_FOUND);
        }

        expect(world.saved()).toEqual([]);
      });

      it("never resolves the same source ID across organizations", async () => {
        const theirs = world.addNamespace(world.B);
        await recordSourceBinding(world, context, {
          ...row(),
          bindingRole: "person_1",
          target: make("person"),
        });

        await expect(
          lookUpSource(
            world,
            { ...context, tenantId: world.B },
            { ...row(), namespaceId: theirs.id },
          ),
        ).resolves.toEqual({ outcome: "unbound" });
      });
    });

    describe("a money reference", () => {
      it("resolves by organization, source system, installation, family and source object ID", async () => {
        const giftId = world.saveGift({
          tenantId: world.A,
          sourceSystem: "sitestacker",
          installation: "main",
          recordFamily: "gift",
          sourceObjectId: "G-9",
        });

        await expect(
          lookUpMoneyReference(world, context, row("G-9", "gift")),
        ).resolves.toEqual({ outcome: "found", giftId });

        const elsewhere = [
          world.addNamespace(world.A, { installation: "second" }).id,
          world.addNamespace(world.A, { sourceSystem: "donorbox" }).id,
        ];

        for (const id of elsewhere) {
          await expect(
            lookUpMoneyReference(world, context, {
              ...row("G-9", "gift"),
              namespaceId: id,
            }),
          ).resolves.toEqual({ outcome: "unknown" });
        }

        await expect(
          lookUpMoneyReference(world, context, row("G-9", "refund")),
        ).resolves.toEqual({ outcome: "unknown" });
        await expect(
          lookUpMoneyReference(
            world,
            { ...context, tenantId: world.B },
            {
              ...row("G-9", "gift"),
              namespaceId: world.addNamespace(world.B).id,
            },
          ),
        ).resolves.toEqual({ outcome: "unknown" });
      });
    });

    describe("the provenance of a record", () => {
      it("shows the bindings of a record the viewer may see, with those of records merged into it", async () => {
        const loser = make("person");
        const survivor = make("person");
        await recordSourceBinding(world, context, {
          ...row("P-1"),
          bindingRole: "person_1",
          target: loser,
        });
        await recordSourceBinding(world, context, {
          ...row("P-2"),
          bindingRole: "contact",
          target: survivor,
        });
        world.merge(world.A, loser, survivor);
        world.show(world.A, context.actorId, survivor);

        const namespace = {
          environment: "preview",
          sourceSystem: "sitestacker",
          installation: "main",
          mode: "live",
        };

        for (const target of [survivor, loser]) {
          await expect(readProvenance(world, context, target)).resolves.toEqual(
            {
              outcome: "found",
              bindings: [
                {
                  namespace,
                  recordFamily: "person",
                  sourceId: "P-1",
                  bindingRole: "person_1",
                  runId: context.runId,
                },
                {
                  namespace,
                  recordFamily: "person",
                  sourceId: "P-2",
                  bindingRole: "contact",
                  runId: context.runId,
                },
              ],
            },
          );
        }
      });

      it("shows an empty list for a visible record that no import touched", async () => {
        const target = make("person");
        world.show(world.A, context.actorId, target);

        await expect(readProvenance(world, context, target)).resolves.toEqual({
          outcome: "found",
          bindings: [],
        });
      });

      it("rests on the bindings and merges of the viewer's own organization", async () => {
        const loser = make("person");
        const survivor = make("person");
        const theirs = { ...context, tenantId: world.B };
        const { id, namespace } = world.addNamespace(world.B);
        const source = { ...row("P-1"), namespaceId: id };

        for (const [sourceId, target] of [
          ["P-1", loser],
          ["P-2", survivor],
        ] as const) {
          await recordSourceBinding(world, context, {
            ...row(sourceId),
            bindingRole: "person_1",
            target,
          });
        }

        world.merge(world.A, loser, survivor);

        await expect(
          recordSourceBinding(world, theirs, {
            ...source,
            bindingRole: "contact",
            target: loser,
          }),
        ).resolves.toMatchObject({ outcome: "recorded" });
        world.show(world.B, context.actorId, loser);
        world.show(world.B, context.actorId, survivor);

        await expect(lookUpSource(world, theirs, source)).resolves.toEqual({
          outcome: "bound",
          targets: [{ bindingRole: "contact", target: loser }],
        });
        await expect(readProvenance(world, theirs, survivor)).resolves.toEqual({
          outcome: "found",
          bindings: [],
        });

        const { tenantId: _tenantId, ...shown } = namespace;

        await expect(readProvenance(world, theirs, loser)).resolves.toEqual({
          outcome: "found",
          bindings: [
            {
              namespace: shown,
              recordFamily: "person",
              sourceId: "P-1",
              bindingRole: "contact",
              runId: context.runId,
            },
          ],
        });
      });

      it("answers a hidden record byte for byte as an unknown one, by the same steps", async () => {
        const target = make("person");
        await recordSourceBinding(world, context, {
          ...row(),
          bindingRole: "person_1",
          target,
        });

        const read = async (viewer: RunContext, record: typeof target) => {
          const from = world.calls().length;
          const answer = await readProvenance(world, viewer, record);

          return JSON.stringify([answer, world.calls().slice(from)]);
        };

        const unknown = await read(context, make("person"));

        expect(unknown).toBe(
          JSON.stringify([NOT_FOUND, ["survivorOf", "canSee"]]),
        );
        await expect(read(context, target)).resolves.toBe(unknown);

        world.show(world.A, context.actorId, target);
        await expect(
          readProvenance(world, context, target),
        ).resolves.toMatchObject({ outcome: "found" });

        for (const viewer of [
          { ...context, actorId: randomUUID() },
          { ...context, tenantId: world.B },
        ]) {
          await expect(read(viewer, target)).resolves.toBe(unknown);
        }
      });
    });
  });
}
