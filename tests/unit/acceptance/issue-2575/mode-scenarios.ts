import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { beforeEach, describe, expect, it } from "vitest";

import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { deliver, drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import {
  checkRows,
  pressConfirm,
  readImport,
  saved,
  stage,
  storedMapping,
  startCheck,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import { nextEvent } from "../issue-2557/job-scenarios";
import {
  readSheet,
  rowsOf,
  nameSheetRow,
  uploadWorkbook,
} from "../issue-2564/harness";
import { csv, FIELDS, idOf, knownPeople } from "../issue-2568/known-people";
import { boundSources } from "../issue-2569/people";

type Row = Readonly<Record<string, string>>;

type Kind = "csv" | "xlsx";

const ALWAYS_USED = "column_always_used";

const STILL_MATCHES =
  "We still use it to find people who are already in Asym, but don't save it.";

const labelOf = (key: string) =>
  FIELDS.find((field) => field.key === key)?.label ?? "";

export function describeModes(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    let world: World;
    let bindings: ReturnType<typeof boundSources> | undefined;
    let s: Stage;
    let people: ReturnType<typeof knownPeople>;

    const open = async (bound = false) => {
      world = await makeWorld();
      await turnOn(world);
      bindings = bound ? boundSources() : undefined;
      s = stage(world, undefined, bindings);
      people = knownPeople(s);
    };

    beforeEach(async () => {
      await open();
    });

    const toTheColumns = async (rows: readonly Row[], kind: Kind) => {
      const { file } = csv(rows);

      if (kind === "csv") {
        return await toColumns(s, file, 1);
      }

      const lines = file
        .split("\n")
        .map((line) => line.split(",").map((cell) => cell || null));

      const { id } = await uploadWorkbook(s, {
        sheets: [{ name: "People", rows: rowsOf(lines) }],
      });

      saved(await readSheet(s, await readImport(s, id), 1));

      return saved(await nameSheetRow(s, await readImport(s, id), 1, 1));
    };

    const plan = async (
      rows: readonly Row[],
      {
        kind = "csv",
        more = {},
      }: { readonly kind?: Kind; readonly more?: JsonObject } = {},
    ) => {
      const mapped = await toTheColumns(rows, kind);

      return await checkRows(
        s,
        target(
          saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(mapped),
              columns: csv(rows).columns,
              ...more,
            }),
          ),
        ),
      );
    };

    const columnOf = async (importId: string, key: string) => {
      const { mapping } = await storedMapping(world, s, importId);

      return mapping.columns.find(({ field }) => field === key)?.column ?? 0;
    };

    const press = async (
      importId: string,
      key: string,
      mode: string,
      changes: JsonObject = {},
      caller = s.caller(),
    ) => {
      const { plan: checked, revision } = await readImport(s, importId);

      return await s.commands.chooseMode(caller, {
        operationId: randomUUID(),
        importId,
        expectedRevision: revision,
        planRevision: checked?.revision ?? 1,
        column: await columnOf(importId, key),
        mode,
        ...changes,
      });
    };

    const choose = async (importId: string, key: string, mode = "ignore") =>
      saved(await press(importId, key, mode));

    const checkAgain = async (importId: string) =>
      await checkRows(s, target(await readImport(s, importId)));

    const ignoring = async (importId: string, ...keys: readonly string[]) => {
      for (const key of keys) {
        await choose(importId, key);
      }

      s.matched.length = 0;
      s.searched.length = 0;
      s.validated.length = 0;

      return await checkAgain(importId);
    };

    const start = async (importId: string) => {
      const confirmed = await pressConfirm(s, importId);

      if (confirmed.outcome === "refused" || confirmed.job === undefined) {
        throw new Error("Confirm gave no job");
      }

      await sendJob(confirmed.job, s.planBox.dispatcher);

      return createPeopleImportJob({
        owners: s.owners,
        ...(bindings !== undefined && { sources: bindings.sources }),
        access: s.ports.access,
        registry: REGISTRY,
      });
    };

    const run = async (importId: string) =>
      await drain(world.work, await start(importId), s.planBox);

    const view = async (importId: string, caller = s.caller()) => {
      const found = await s.queries.readImport(caller, importId);

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found;
    };

    const modeOf = async (importId: string, key: string) =>
      (await view(importId)).columnModes.find(
        ({ label }) => label === labelOf(key),
      )?.mode;

    const groupsOf = async (importId: string) =>
      Object.fromEntries(
        (await view(importId)).groups.flatMap(({ group, rows }) =>
          rows > 0 ? [[group, rows]] : [],
        ),
      );

    const rowsIn = async (importId: string, group: string) => {
      const { plan: checked } = await readImport(s, importId);

      const found = await s.queries.readRows(s.caller(), {
        importId,
        planRevision: checked?.revision ?? 1,
        group,
      });

      if (found.outcome === "refused") {
        throw new Error(found.code);
      }

      return found.rows;
    };

    const written = () => JSON.stringify([s.asked, s.crm.asked]);

    const detailsOf = (name: string) =>
      s.crm
        .personOf(idOf(name))
        .details.map(({ field, values }) => [field, ...values]);

    describe("Fill empty only", () => {
      it("is how every matched column starts, and says what is written and what stays", async () => {
        people.know("Ana", { employer: "Southside", phone: "555-0100" });
        people.know("Ben");

        const { id } = await plan([
          { first_name: "Ana", employer: "Northside", phone: "555-0199" },
          { first_name: "Ben", employer: "Northside", phone: "" },
          { first_name: "New", employer: "Eastside", phone: "555-0198" },
        ]);

        expect(
          (await view(id)).columnModes.map(({ label, mode }) => [label, mode]),
        ).toEqual([
          ["First name", "fill_empty"],
          ["Employer", "fill_empty"],
          ["Phone", "fill_empty"],
        ]);
        await expect(groupsOf(id)).resolves.toEqual({
          fill_in: 1,
          kept: 1,
          new: 1,
        });
        await expect(rowsIn(id, "kept")).resolves.toMatchObject([
          {
            row: 2,
            changes: [
              { label: "Employer", now: "Southside", inYourFile: "Northside" },
              { label: "Phone", result: "555-0199" },
            ],
          },
        ]);

        await run(id);

        expect(
          ["Ana", "Ben"].map(
            (name) =>
              s.crm.personOf(idOf(name)).fields.get("employer")?.value ?? null,
          ),
        ).toEqual(["Southside", "Northside"]);
        expect(detailsOf("Ana")).toEqual([
          ["phone", "555-0100"],
          ["phone", "555-0199"],
        ]);
      });

      it.each(["fill_empty", "ignore"])(
        "a blank cell and a value that counts as blank clear nothing under %s",
        async (mode) => {
          people.know("Ana", { employer: "Southside" });
          people.know("Ben", { employer: "Westside" });

          const rows = [
            { first_name: "Ana", employer: "", phone: "555-0199" },
            { first_name: "Ben", employer: "N/A", phone: "555-0198" },
          ];

          const mapped = await toTheColumns(rows, "csv");

          const { id } = await checkRows(
            s,
            target(
              saved(
                await s.commands.confirmColumns(s.caller(), {
                  ...target(mapped),
                  columns: csv(rows).columns.map((column) =>
                    column.field === "employer"
                      ? { ...column, rules: { blankTokens: ["N/A"] } }
                      : column,
                  ),
                }),
              ),
            ),
          );

          if (mode === "ignore") {
            await ignoring(id, "employer");
          }

          await run(id);

          expect(
            ["Ana", "Ben"].map(
              (name) =>
                s.crm.personOf(idOf(name)).fields.get("employer")?.value,
            ),
          ).toEqual(["Southside", "Westside"]);
          expect(written()).not.toContain("employer");
        },
      );
    });

    describe("Ignore", () => {
      it.each(["csv", "xlsx"] as const)(
        "writes nothing of the column for a new or a matched person, from a %s file",
        async (kind) => {
          people.know("Ana");
          people.know("Ben", { employer: "Southside" });

          const { id } = await plan(
            [
              { first_name: "Ana", employer: "Northside", phone: "555-0199" },
              { first_name: "Ben", employer: "Northside", phone: "" },
              { first_name: "New", employer: "Eastside", phone: "555-0198" },
            ],
            { kind },
          );

          await expect(groupsOf(id)).resolves.toEqual({
            fill_in: 1,
            kept: 1,
            new: 1,
          });
          await ignoring(id, "employer");

          await expect(groupsOf(id)).resolves.toEqual({
            fill_in: 1,
            new: 1,
            no_change: 1,
          });
          await expect(modeOf(id, "employer")).resolves.toBe("ignore");
          await expect(rowsIn(id, "fill_in")).resolves.toMatchObject([
            { row: 2, changes: [{ label: "Phone", result: "555-0199" }] },
          ]);

          const [added] = await rowsIn(id, "new");
          expect(added?.cells?.map(({ value }) => value)).toEqual([
            "New",
            "555-0198",
          ]);

          await run(id);

          expect(written()).toMatch(/555-0199.*555-0198|555-0198.*555-0199/u);
          expect(written()).not.toMatch(/Northside|Eastside|employer/u);
          expect(s.crm.personOf(idOf("Ana")).fields.has("employer")).toBe(
            false,
          );
        },
      );

      it.each([
        ["employer", { employer: "Asked-For" }],
        ["email", { email: "asked-for@example.org" }],
        ["phone", { phone: "555-0777" }],
        ["street", { street: "Asked-For Street 1" }],
        ["postcode", { postcode: "77777" }],
        ["tag", { tag: "Asked-For" }],
        ["list", { list: "Asked-For" }],
        ["household", { household: "H-777" }],
        ["second", { second: "Asked-For" }],
        ["opted_in", { opted_in: "2021-07-07" }],
      ] as const)("leaves %s out of every write", async (key, cells) => {
        people.know("Ana");
        const [value = ""] = Object.values(cells);

        const { id } = await plan(
          [
            { first_name: "Ana", ...cells },
            { first_name: "New", ...cells },
            { first_name: "Two", ...cells },
          ],
          { more: { addressService: false } },
        );

        await ignoring(id, key);
        await run(id);

        expect(JSON.stringify(s.validated)).not.toContain(value);
        expect(written()).not.toContain(value);
        expect(s.crm.asked).toEqual([]);
        expect(
          s.asked.map(({ values }) => values.map(({ field }) => field)),
        ).toEqual([["first_name"], ["first_name"]]);
      });

      it("doesn't let the column decide the group of a row any more", async () => {
        const { id } = await plan([
          { first_name: "Ana", opted_in: "not a day" },
          { first_name: "Ben", opted_in: "2021-04-01" },
        ]);

        await expect(groupsOf(id)).resolves.toEqual({
          needs_fixing: 1,
          new: 1,
        });
        await ignoring(id, "opted_in");
        await expect(groupsOf(id)).resolves.toEqual({ new: 2 });
      });

      it("asks no question about an address that isn't written", async () => {
        const { id } = await plan(
          [{ first_name: "Ana", street: "Main Street 1", postcode: "12345" }],
          { more: { addressService: true } },
        );

        await expect(groupsOf(id)).resolves.toEqual({ needs_decision: 1 });
        await ignoring(id, "street");
        await expect(groupsOf(id)).resolves.toEqual({ needs_decision: 1 });
        await ignoring(id, "postcode");
        await expect(groupsOf(id)).resolves.toEqual({ new: 1 });
      });

      it("can be taken back, and the row is written again", async () => {
        people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", employer: "Northside" },
        ]);

        await ignoring(id, "employer");
        await expect(groupsOf(id)).resolves.toEqual({ no_change: 1 });
        await choose(id, "employer", "fill_empty");
        await checkAgain(id);
        await expect(groupsOf(id)).resolves.toEqual({ fill_in: 1 });
        await run(id);

        expect(s.crm.personOf(idOf("Ana")).fields.get("employer")?.value).toBe(
          "Northside",
        );
      });

      it("protects a card-like column that somebody vouched for once it is ignored, and moves no row", async () => {
        const rows = ["A", "B", "C", "D"].map((name, index) => ({
          first_name: name,
          employer: "4111111111111111",
          phone: `555-010${index}`,
        }));

        const mapped = await toTheColumns(rows, "csv");

        const { id } = await checkRows(
          s,
          target(
            saved(
              await s.commands.confirmColumns(s.caller(), {
                ...target(mapped),
                columns: csv(rows).columns.map((column) =>
                  column.field === "employer"
                    ? {
                        ...column,
                        rules: { override: { reason: "Account numbers" } },
                      }
                    : column,
                ),
              }),
            ),
          ),
        );

        const before = await groupsOf(id);
        expect(before).toEqual({ new: 4 });
        await ignoring(id, "employer");
        await expect(groupsOf(id)).resolves.toEqual(before);
        expect(JSON.stringify(await rowsIn(id, "new"))).not.toContain(
          "41111111",
        );
        await run(id);
        expect(written()).not.toContain("41111111");
      });
    });

    describe("a column that says who somebody is", () => {
      it("still finds the person by an ignored email, and never writes it", async () => {
        s.crm.emails.set("office@example.org", idOf("Holder"));
        people.know("Ana");

        const { id } = await plan([
          { first_name: "Asks", email: "office@example.org" },
          { first_name: "Ana", email: "ana@new.example.org" },
        ]);

        await expect(groupsOf(id)).resolves.toEqual({
          fill_in: 1,
          needs_decision: 1,
        });
        await ignoring(id, "email");

        await expect(groupsOf(id)).resolves.toEqual({
          needs_decision: 1,
          no_change: 1,
        });
        expect(s.matched.map(({ values }) => values)).toEqual([
          [
            { field: "first_name", value: "Asks" },
            { field: "email", value: "office@example.org" },
          ],
          [
            { field: "first_name", value: "Ana" },
            { field: "email", value: "ana@new.example.org" },
          ],
        ]);
        expect(JSON.stringify(s.validated)).not.toContain("@");
        expect(
          (await view(id)).columnModes.find(({ label }) => label === "Email"),
        ).toMatchObject({ mode: "ignore", note: STILL_MATCHES });
      });

      it("doesn't write the ignored email of a new person", async () => {
        const { id } = await plan([
          { first_name: "New", email: "new@example.org", phone: "555-0198" },
        ]);

        await ignoring(id, "email");
        await run(id);

        expect(s.asked.map(({ values }) => values)).toEqual([
          [
            { field: "first_name", value: "New" },
            { field: "phone", value: "555-0198", country: "US" },
          ],
        ]);
      });

      it("keeps a cell with two emails on Needs fixing, because it can't say who somebody is", async () => {
        const { id } = await plan([
          { first_name: "Two", email: "a@example.org b@example.org" },
        ]);

        await ignoring(id, "email");
        await expect(groupsOf(id)).resolves.toEqual({ needs_fixing: 1 });
      });

      it("still finds the person by an ignored source ID, and remembers it for nobody", async () => {
        await open(true);
        people.know("Ana");
        s.answers.revision = (recordId) =>
          `r${s.crm.personOf(recordId).version}`;
        s.answers.find = () => ({ found: "nobody" });

        const { id } = await plan(
          [
            { first_name: "Changed", donor: "D-1", phone: "555-0199" },
            { first_name: "New", donor: "D-2", phone: "555-0198" },
          ],
          { more: { source: { name: "Sitestacker" } } },
        );

        await bindings?.owners.bindingCommand.record({
          namespace: {
            tenantId: world.A,
            environment: "preview",
            sourceSystem: "sitestacker",
            installation: "main",
            mode: "live",
          },
          recordFamily: "person",
          sourceId: "D-1",
          bindingRole: "person_1",
          target: { kind: "person", id: idOf("Ana") },
          actorId: randomUUID(),
          runId: randomUUID(),
        });

        await ignoring(id, "donor");
        await expect(groupsOf(id)).resolves.toEqual({ fill_in: 1, new: 1 });
        await run(id);

        expect(detailsOf("Ana")).toEqual([["phone", "555-0199"]]);
        expect(s.asked.map(({ binding }) => binding)).toEqual([undefined]);
        expect(bindings?.saved().map(({ sourceId }) => sourceId)).toEqual([
          "D-1",
        ]);
        expect(written()).not.toMatch(/D-1|D-2/u);
      });
    });

    describe("a column that is always used", () => {
      it.each([
        [
          "a restriction",
          "no_mail",
          "A restriction in your file is always used.",
        ],
        [
          "a required field",
          "first_name",
          "Every new person needs this field, so it's always used.",
        ],
      ])("can't ignore %s, and Review says why", async (_, key, note) => {
        const { id } = await plan([{ first_name: "Ana", no_mail: "yes" }]);
        const before = await readImport(s, id);

        await expect(press(id, key, "ignore")).resolves.toMatchObject({
          outcome: "refused",
          code: ALWAYS_USED,
        });
        await expect(readImport(s, id)).resolves.toEqual(before);
        expect(
          (await view(id)).columnModes.find(
            ({ label }) => label === labelOf(key),
          ),
        ).toMatchObject({ mode: "fill_empty", mayChoose: false, note });

        await run(id);
        expect(s.asked.map(({ restrictions }) => restrictions)).toEqual([
          ["no_mail"],
        ]);
      });

      it("uses a column again whose field became a restriction after it was ignored", async () => {
        const { id } = await plan([
          { first_name: "Ana", tag: "yes" },
          { first_name: "Ben", tag: "maybe" },
        ]);

        await ignoring(id, "tag");
        await expect(groupsOf(id)).resolves.toEqual({ new: 2 });

        s.offer(
          FIELDS.map((field) =>
            field.key === "tag" ? { ...field, kind: "restriction" } : field,
          ),
        );
        s.changeCatalog();

        const pressed = await pressConfirm(s, id);
        expect(pressed).toMatchObject({ started: false });

        if ("job" in pressed && pressed.job !== undefined) {
          await sendJob(pressed.job, s.planBox.dispatcher);
        }

        await drain(world.work, s.planJob, s.planBox);

        await expect(groupsOf(id)).resolves.toEqual({
          needs_fixing: 1,
          new: 1,
        });
        await expect(modeOf(id, "tag")).resolves.toBe("fill_empty");
        expect(s.asked).toEqual([]);
      });

      it("doesn't change a column the person may not edit, and names no field", async () => {
        const { id } = await plan([
          { first_name: "Ana", employer: "Northside", no_mail: "yes" },
        ]);

        s.answers.mayEdit = (field) =>
          field !== "employer" && field !== "no_mail";

        const answers = [
          await press(id, "employer", "ignore"),
          await press(id, "no_mail", "ignore"),
        ];

        expect(answers).toMatchObject([
          { outcome: "refused", code: "access_refused" },
          { outcome: "refused", code: "access_refused" },
        ]);
        expect(JSON.stringify(answers)).not.toMatch(/employer|no_mail|mail/iu);

        const { columnModes } = await view(id);

        expect(
          columnModes.map(({ label, mayChoose }) => [label, mayChoose]),
        ).toEqual([
          ["First name", false],
          ["Employer", false],
        ]);
      });
    });

    describe("the plan", () => {
      const two = [
        { first_name: "Ana", employer: "Northside", phone: "555-0199" },
        { first_name: "New", employer: "Eastside", phone: "555-0198" },
      ];

      it("asks for a new check after a choice, and can't be started before it", async () => {
        people.know("Ana");
        const { id } = await plan(two);
        const groups = await groupsOf(id);
        const changed = await choose(id, "employer");

        expect(changed.plan).toMatchObject({ revision: 1, needsCheck: true });
        await expect(groupsOf(id)).resolves.toEqual(groups);
        await expect(view(id)).resolves.toMatchObject({
          confirm: undefined,
          plan: { needsCheck: true },
        });
        await expect(pressConfirm(s, id)).resolves.toMatchObject({
          code: "check_out_of_date",
        });

        const checked = await checkAgain(id);
        expect(checked.plan).toMatchObject({ revision: 2 });
        expect(checked.plan?.needsCheck).toBeUndefined();
        await expect(pressConfirm(s, id)).resolves.toMatchObject({
          outcome: "recorded",
        });
      });

      it("stores the choice with its own revision", async () => {
        const { id } = await plan(two);
        await ignoring(id, "phone");

        const first = await world.storedPlan(id, 1);
        const second = await world.storedPlan(id, 2);

        expect(first).toBeDefined();
        expect(first).not.toContain("columnModes");
        expect(second).toContain(
          '"columnModes":[{"column":3,"mode":"ignore"}]',
        );
      });

      it("gives the same answer to the same request, and says nothing changed for the same choice", async () => {
        const { id } = await plan(two);
        const operationId = randomUUID();
        const { revision } = await readImport(s, id);

        const first = await press(id, "employer", "ignore", { operationId });

        const again = await press(id, "employer", "ignore", {
          operationId,
          expectedRevision: revision,
        });

        expect(first).toMatchObject({
          outcome: "recorded",
          import: { revision: revision + 1 },
        });
        expect(again).toMatchObject({
          outcome: "existing",
          import: { revision: revision + 1 },
        });

        await expect(press(id, "employer", "ignore")).resolves.toMatchObject({
          outcome: "existing",
          import: { revision: revision + 1 },
        });
        await expect(press(id, "phone", "fill_empty")).resolves.toMatchObject({
          outcome: "existing",
          import: { revision: revision + 1 },
        });
      });

      it.each(["saveColumns", "confirmColumns"] as const)(
        "keeps a mapping receipt with the original fields for %s",
        async (command) => {
          const { id } = await plan(two);
          const request = target(await readImport(s, id));
          const { columns } = csv(two);

          const submit = async (
            field: string,
            expectedRevision = request.expectedRevision,
          ) =>
            await s.commands[command](s.caller(), {
              ...request,
              expectedRevision,
              columns: columns.map((column) =>
                column.field === "employer" ? { ...column, field } : column,
              ),
            });

          const first = saved(await submit("tag"));
          await expect(submit("tag")).resolves.toMatchObject({
            outcome: "existing",
          });

          for (const revision of [request.expectedRevision, first.revision]) {
            await expect
              .soft(submit("employer", revision))
              .resolves.toMatchObject({
                outcome: "refused",
                code: "request_refused",
              });
          }

          expect((await readImport(s, id)).revision).toBe(first.revision);
          expect(await columnOf(id, "tag")).toBe(2);

          const latest = saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(first),
              columns,
            }),
          );

          await expect(submit("tag")).resolves.toMatchObject({
            outcome: "existing",
            import: { revision: latest.revision },
          });
          await expect(submit("employer")).resolves.toMatchObject({
            outcome: "refused",
            code: "request_refused",
          });
          expect(await columnOf(id, "employer")).toBe(2);
        },
      );

      it("refuses a mapping that reuses the receipt for Ignore", async () => {
        const { id } = await plan(two);
        const operationId = randomUUID();

        const chosen = saved(
          await press(id, "employer", "ignore", { operationId }),
        );

        await expect(
          s.commands.confirmColumns(s.caller(), {
            ...target(chosen),
            operationId,
            columns: csv(two).columns.map((column) =>
              column.field === "employer"
                ? { ...column, field: "tag" }
                : column,
            ),
          }),
        ).resolves.toMatchObject({
          outcome: "refused",
          code: "request_refused",
        });
        expect((await readImport(s, id)).revision).toBe(chosen.revision);
        await expect(modeOf(id, "employer")).resolves.toBe("ignore");
      });

      it("does not report an earlier save as a different column's choice", async () => {
        const { id } = await plan(two);
        const operationId = randomUUID();
        const { revision } = await readImport(s, id);
        const request = { operationId, expectedRevision: revision };
        await expect(
          press(id, "employer", "ignore", request),
        ).resolves.toMatchObject({ outcome: "recorded" });
        await expect(
          press(id, "phone", "ignore", request),
        ).resolves.toMatchObject({
          outcome: "refused",
          code: "request_refused",
        });
        await expect(modeOf(id, "phone")).resolves.toBe("fill_empty");
      });

      it("lets one of two people win, and keeps the choice of the winner", async () => {
        const { id } = await plan(two);
        const { revision } = await readImport(s, id);

        const answers = [
          await press(id, "employer", "ignore"),
          await press(id, "phone", "ignore", { expectedRevision: revision }),
        ];

        expect(answers).toMatchObject([
          { outcome: "recorded" },
          { outcome: "refused", code: "changed_elsewhere" },
        ]);
        await expect(modeOf(id, "employer")).resolves.toBe("ignore");
        await expect(modeOf(id, "phone")).resolves.toBe("fill_empty");
      });

      it("answers the same for an unknown import and for one of another organization", async () => {
        const { id } = await plan(two);
        await turnOn(world, world.B);

        const answers = [
          await press(id, "employer", "ignore", { importId: randomUUID() }),
          await press(id, "employer", "ignore", {}, s.caller(world.B)),
        ];

        expect(answers[0]).toEqual({
          outcome: "refused",
          code: "import_not_found",
        });
        expect(answers[1]).toEqual(answers[0]);
        await expect(modeOf(id, "employer")).resolves.toBe("fill_empty");
      });

      it.each([
        ["an earlier plan", { planRevision: 7 }, "changed_elsewhere"],
        ["a column the file doesn't have", { column: 9 }, "changed_elsewhere"],
        ["a choice Asym doesn't offer", { mode: "clear" }, "request_refused"],
        ["no column", { column: 0 }, "request_refused"],
      ])("refuses %s, and changes nothing", async (_, changes, code) => {
        const { id } = await plan(two);
        const before = await readImport(s, id);

        await expect(
          press(id, "employer", "ignore", changes),
        ).resolves.toMatchObject({ outcome: "refused", code });
        await expect(readImport(s, id)).resolves.toEqual(before);
      });

      it("is changed only by somebody who may prepare an import, and before Confirm", async () => {
        const { id } = await plan(two);
        await ignoring(id, "employer");
        await pressConfirm(s, id);

        await expect(press(id, "phone", "ignore")).resolves.toMatchObject({
          code: "changed_elsewhere",
        });

        s.take("imports.prepare");
        await expect(press(id, "phone", "ignore")).resolves.toMatchObject({
          code: "access_refused",
        });
        await expect(modeOf(id, "employer")).resolves.toBe("ignore");
      });

      it("isn't changed while its rows are being checked", async () => {
        const { id } = await plan(two);
        await startCheck(s, target(await readImport(s, id)));

        await expect(press(id, "employer", "ignore")).resolves.toMatchObject({
          code: "changed_elsewhere",
        });
      });

      it("keeps the decisions people already made", async () => {
        s.crm.emails.set("office@example.org", idOf("Holder"));

        const { id } = await plan([
          { first_name: "Asks", email: "office@example.org", phone: "" },
          { first_name: "New", email: "", phone: "555-0198" },
        ]);

        const decided = await s.commands.decideRow(s.caller(), {
          operationId: randomUUID(),
          importId: id,
          planRevision: 1,
          row: 2,
          seenDecision: null,
          choice: "leave_out",
        });

        expect(decided.outcome).toBe("recorded");
        await ignoring(id, "phone", "email");
        await expect(groupsOf(id)).resolves.toEqual({ left_out: 1, new: 1 });
      });

      it("keeps corrected cells while a column is ignored and after it is used again", async () => {
        const { id } = await plan([
          { first_name: "Ana", employer: "Northside", opted_in: "soon" },
          { first_name: "Ben", employer: "Northside", opted_in: "2021-04-01" },
        ]);

        const fixed = saved(
          await s.commands.editRows(s.caller(), {
            ...target(await readImport(s, id)),
            planRevision: 1,
            action: "fix",
            row: 2,
            column: await columnOf(id, "opted_in"),
            seen: "soon",
            value: "2021-05-02",
          }),
        );

        expect(fixed.plan?.needsCheck).toBe(true);
        await ignoring(id, "employer");
        await expect(groupsOf(id)).resolves.toEqual({ new: 2 });
        await ignoring(id, "opted_in");
        await expect(groupsOf(id)).resolves.toEqual({ new: 2 });
        await choose(id, "opted_in", "fill_empty");
        await checkAgain(id);
        await expect(groupsOf(id)).resolves.toEqual({ new: 2 });
        await run(id);

        expect(
          s.crm.asked.flatMap(({ port, request }) =>
            port === "keepOptInEvidence" ? [request.given.value] : [],
          ),
        ).toEqual(["2021-05-02", "2021-04-01"]);
        expect(written()).not.toContain("Northside");
      });

      it("keeps the choice when Columns are confirmed again, and starts again for another field", async () => {
        const { id } = await plan(two);
        await ignoring(id, "employer", "phone");

        const { columns } = csv(two);

        const confirmAgain = async (field: string) =>
          await checkRows(
            s,
            target(
              saved(
                await s.commands.confirmColumns(s.caller(), {
                  ...target(await readImport(s, id)),
                  columns: columns.map((column) =>
                    column.field === "employer" ? { ...column, field } : column,
                  ),
                }),
              ),
            ),
          );

        await confirmAgain("employer");
        await expect(modeOf(id, "employer")).resolves.toBe("ignore");
        await expect(modeOf(id, "phone")).resolves.toBe("ignore");

        await confirmAgain("tag");
        await expect(modeOf(id, "tag")).resolves.toBe("fill_empty");
        await expect(modeOf(id, "phone")).resolves.toBe("ignore");
        await run(id);
        expect(written()).toContain("Northside");
        expect(written()).not.toContain("555-01");
      });
    });

    describe("rights", () => {
      it("starts an import whose only closed field is ignored, and names no field that won't be written", async () => {
        const { id } = await plan([
          { first_name: "New", employer: "Northside", phone: "555-0198" },
        ]);

        await ignoring(id, "employer");
        s.answers.mayEdit = (field) => field !== "employer";

        await expect(view(id)).resolves.toMatchObject({
          notWritten: [],
          cannotConfirm: undefined,
        });
        await run(id);
        expect(s.asked).toHaveLength(1);
        expect(written()).not.toContain("Northside");
      });

      it.each(["employer", "email", "donor"] as const)(
        "resumes after losing edit access to an ignored %s column",
        async (key) => {
          const source = key === "donor";

          if (source) {
            await open(true);
          }

          const { id } = await plan(
            Array.from({ length: 102 }, (_, index) => ({
              first_name: `New${index}`,
              phone: `555-${1000 + index}`,
              [key]:
                key === "email"
                  ? `ignored-${index}@example.org`
                  : `ignored-${index}`,
            })),
            source ? { more: { source: { name: "SiteStacker" } } } : {},
          );

          await ignoring(id, key);
          const job = await start(id);
          const box = s.planBox;
          await deliver(world.work, job, box, nextEvent({ box }));
          expect(s.asked).toHaveLength(100);

          await expect(
            s.commands.end(s.caller(), {
              operationId: randomUUID(),
              importId: id,
              wish: "stop",
            }),
          ).resolves.toMatchObject({ outcome: "recorded" });

          s.answers.mayEdit = (field) => field !== key;
          await expect.soft(view(id)).resolves.toMatchObject({
            resume: { remaining: 2 },
          });

          const resumed = await s.commands.resume(
            s.caller(),
            target(await readImport(s, id)),
          );

          if (resumed.outcome === "refused" || resumed.job === undefined) {
            throw new Error(
              resumed.outcome === "refused" ? resumed.code : "No job",
            );
          }

          await sendJob(resumed.job, box.dispatcher);
          await drain(world.work, job, box);
          expect(s.asked).toHaveLength(102);
          expect(written()).not.toContain("ignored-");
          expect(bindings?.saved() ?? []).toEqual([]);
          await expect(readImport(s, id)).resolves.toMatchObject({
            status: "done",
          });
        },
      );

      it("writes as an import, and sends nothing", async () => {
        people.know("Ana");

        const { id } = await plan([
          { first_name: "Ana", phone: "555-0199", list: "News" },
          { first_name: "New", phone: "555-0198", list: "News" },
        ]);

        await ignoring(id, "list");
        await run(id);

        for (const { origin } of [
          ...s.asked,
          ...s.crm.asked.map(({ request }) => request),
        ]) {
          expect(origin).toMatchObject({ kind: "import", importId: id });
        }

        expect(s.crm.outbox).toEqual([]);
      });

      it("shows no heading of the file to somebody who may not prepare it", async () => {
        const { id } = await plan([{ first_name: "Ana", employer: "North" }]);
        const { columnModes } = await view(id);

        expect(columnModes.map(({ header }) => header)).toEqual([
          "First name",
          "Employer",
        ]);

        s.take("imports.prepare");

        expect(
          (await view(id)).columnModes.map(({ header, mayChoose }) => [
            header,
            mayChoose,
          ]),
        ).toEqual([
          [null, false],
          [null, false],
        ]);
      });
    });
  });
}
