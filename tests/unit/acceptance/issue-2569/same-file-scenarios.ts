import { randomUUID } from "node:crypto";
import type {
  AddressClaim,
  ImportOwners,
} from "../../../../packages/api/src/admin/imports-migration/import-owners";
import type { World } from "../issue-2557/harness";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import { sendJob } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { drain } from "../issue-2547/harness";
import { REGISTRY } from "../issue-2552/harness";
import { describe, it, expect } from "vitest";

import {
  checkRows,
  saved,
  confirmHeader,
  upload,
  target,
  readImport,
  stage,
  turnOn,
  toReview,
  pressConfirm,
} from "../issue-2557/harness";

import { rowsFor } from "../issue-2567/after-confirm-scenarios";
import { boundSources, COLUMNS, directory, FIELDS, fileOf } from "./people";

export function describeSameFile(
  title: string,
  makeWorld: () => Promise<World> | World,
) {
  describe(title, () => {
    it.each([
      ["D-1", "D-2", 0],
      ["D-2", "D-1", 0],
      ["D-1", "D-2", 100],
    ] as const)(
      "asks staff to choose for %s then %s with %i intervening rows",
      async (first, last, gap) => {
        const world = await makeWorld();
        await turnOn(world);
        const bindings = boundSources();
        const s = stage(world, undefined, bindings);
        s.offer(FIELDS);
        directory(s);

        const content = fileOf(
          `John,Smith,office@example.org,${first}`,
          ...Array.from(
            { length: gap },
            (_, i) => `Rob,Fields,rob${i}@example.org,R-${i}`,
          ),
          `John,Brown,office@example.org,${last}`,
        );

        const { id, plan } = await toReview(s, content, 1, COLUMNS, {
          name: "SiteStacker",
        });

        const request = { importId: id, planRevision: plan?.revision ?? 1 };

        const view = await s.queries.readImport(s.caller(), id);

        const page = await s.queries.readRows(s.caller(), {
          ...request,
          group: "needs_decision",
        });

        const fresh = await s.queries.readRows(s.caller(), {
          ...request,
          group: "new",
        });

        if (
          view.outcome === "refused" ||
          page.outcome === "refused" ||
          fresh.outcome === "refused"
        ) {
          throw new Error("Review failed");
        }

        const decision = await s.commands.decideRow(s.caller(), {
          ...request,
          operationId: randomUUID(),
          row: 2,
          seenDecision: null,
          choice: "add_as_new",
        });

        await expect(
          s.commands.decideReason(s.caller(), {
            ...request,
            operationId: randomUUID(),
            reason: "same_address",
            choice: "add_as_new",
            seenRevision: (await readImport(s, id)).revision,
          }),
        ).resolves.toMatchObject({ outcome: "refused" });
        const confirm = await pressConfirm(s, id);
        expect(s.asked).toEqual([]);
        expect(bindings.saved()).toEqual([]);
        expect({
          newRows: plan?.new,
          needsDecision: plan?.groups.needs_decision,
          listed: page.rows.map(({ row }) => row),
          firstRowHasChoice: Boolean(fresh.rows[0]?.choices?.length),
          firstRowNotice: fresh.rows[0]?.notice ?? null,
          genericAdd:
            decision.outcome === "refused" ? decision.code : decision.outcome,
          button: view.confirm ?? null,
          confirmationStarted:
            confirm.outcome !== "refused" && Boolean(confirm.job),
        }).toMatchObject({
          newRows: gap,
          needsDecision: 2,
          listed: [2, gap + 3],
          genericAdd: "changed_elsewhere",
          button: null,
          confirmationStarted: false,
        });
      },
    );

    it("an existing shared address already reaches Review and holds Confirm", async () => {
      const world = await makeWorld();
      await turnOn(world);
      const bindings = boundSources();
      const s = stage(world, undefined, bindings);
      s.offer(FIELDS);
      const known = directory(s);
      known.add("John", "office@example.org");
      known.share("office@example.org");

      const { id } = await toReview(
        s,
        fileOf(
          "John,Smith,office@example.org,D-1",
          "John,Brown,office@example.org,D-2",
        ),
        1,
        COLUMNS,
        { name: "SiteStacker" },
      );

      const page = await s.queries.readRows(s.caller(), {
        importId: id,
        planRevision: 1,
        group: "needs_decision",
      });

      expect(page).toMatchObject({
        rows: [
          { row: 2, reason: { code: "shared_mailbox" } },
          { row: 3, reason: { code: "shared_mailbox" } },
        ],
      });
      await expect(pressConfirm(s, id)).resolves.toMatchObject({
        outcome: "refused",
      });
      expect(s.asked).toEqual([]);
      expect(bindings.saved()).toEqual([]);
    });

    const prepared = async (
      rows: string[],
      setup?: (s: ReturnType<typeof stage>) => void,
    ) => {
      const world = await makeWorld();
      await turnOn(world);
      const bindings = boundSources();
      const s = stage(world, undefined, bindings);
      s.offer(FIELDS);
      directory(s);
      setup?.(s);

      const { id, plan } = await toReview(s, fileOf(...rows), 1, COLUMNS, {
        name: "SiteStacker",
      });

      return {
        s,
        bindings,
        world,
        id,
        plan,
        request: { importId: id, planRevision: 1 },
      };
    };

    const open = async (...rows: string[]) => await prepared(rows);

    it("lists a repeated source person once as related even with another address", async () => {
      const { s, request } = await open(
        "Ana,Reyes,a@example.org,1",
        "Ben,Reyes,b@example.org,2",
        "Ana,Reyes,c@example.org,1",
      );

      await expect(
        s.queries.readRows(s.caller(), {
          ...request,
          group: "new",
          reason: "related",
        }),
      ).resolves.toMatchObject({
        rows: [
          {
            row: 4,
            related: {
              row: 2,
              summary:
                "Same source ID as row 2. Asym adds or updates this person once.",
            },
          },
        ],
      });
    });
    it("keeps an unanswered address open on another check", async () => {
      const { s, id } = await open(
        "Ana,Reyes,x@e.org,1",
        "Ben,Reyes,x@e.org,2",
      );

      await checkRows(s, target(await readImport(s, id)));
      await expect(
        s.queries.readRows(s.caller(), {
          importId: id,
          planRevision: 2,
          group: "needs_decision",
        }),
      ).resolves.toMatchObject({
        rows: [
          { row: 2, sharedAddress: { state: "open" } },
          { row: 3, sharedAddress: { state: "open" } },
        ],
      });
    });
    it.each([500, 501, 600])(
      "counts people asking for a free address across %i rows",
      async (count) => {
        const { plan, s, id } = await open(
          ...Array.from(
            { length: count },
            (_, i) => `Ana,Reyes,x@e.org,${count === 600 ? 1 : i + 1}`,
          ),
        );

        if (count === 501) {
          expect(plan).toBeUndefined();
          await expect(
            s.queries.readImport(s.caller(), id),
          ).resolves.toMatchObject({
            check: {
              happened: "More than 500 rows have the same email address.",
              nextStep:
                "Remove it from those rows in your file, or ignore the Email column. Then check the rows again.",
            },
          });
          await expect(readImport(s, id)).resolves.toMatchObject({
            check: { stopped: "address_in_too_many_rows" },
          });
        } else {
          expect(plan?.groups.needs_decision).toBe(count === 600 ? 0 : 500);
        }
      },
    );

    it("chooses once for three people, refuses an old page and carries the last choice", async () => {
      const { s, id, request } = await open(
        "Ana,Reyes,x@e.org,1",
        "Ben,Reyes,x@e.org,2",
        "Cam,Reyes,x@e.org,3",
      );

      const view = async (group: string, planRevision = 1) =>
        await s.queries.readRows(s.caller(), {
          ...request,
          planRevision,
          group,
        });

      const rows = await view("needs_decision");

      if (rows.outcome === "refused") {
        throw new Error(rows.code);
      }

      expect(rows.reasons).toMatchObject([{ code: "same_address", rows: 3 }]);

      const choose = {
        ...request,
        operationId: randomUUID(),
        row: 3,
        seenAddress: rows.rows[0]?.sharedAddress?.seen ?? 0,
        keepsAddress: true,
      };

      const decide = async (row: number) =>
        await s.commands.decideHolder(s.caller(), {
          ...choose,
          row,
          operationId: randomUUID(),
        });

      const answers = await Promise.all([decide(2), decide(3)]);
      expect(answers.filter((a) => a.outcome === "refused")).toMatchObject([
        { code: "changed_elsewhere" },
      ]);
      const after = await view("new");

      if (after.outcome === "refused") {
        throw new Error(after.code);
      }

      const change = {
        ...choose,
        row: 4,
        seenAddress: after.rows[0]?.sharedAddress?.seen ?? 0,
      };

      await expect(
        s.commands.decideHolder(s.caller(), change),
      ).resolves.toMatchObject({ outcome: "recorded" });
      await expect(
        s.commands.decideHolder(s.caller(), change),
      ).resolves.toMatchObject({ outcome: "existing" });
      await expect(decide(2)).resolves.toMatchObject({
        code: "changed_elsewhere",
      });
      await checkRows(s, target(await readImport(s, id)));
      await expect(view("new", 2)).resolves.toMatchObject({
        rows: [
          { sharedAddress: { state: "shares", holderRow: 4 } },
          { sharedAddress: { state: "shares", holderRow: 4 } },
          { sharedAddress: { state: "holds", yours: true } },
        ],
      });
    });
    it("does not ask twice about one person with a missing ID", async () => {
      const { s, request } = await open(
        "Ana,Reyes,x@e.org,1",
        "Ana,Reyes,x@e.org,",
      );

      await expect(
        s.queries.readRows(s.caller(), { ...request, group: "new" }),
      ).resolves.toMatchObject({
        rows: [
          { row: 2 },
          { row: 3, related: { row: 2, relation: "same_person" } },
        ],
      });
    });

    type Opened = Awaited<ReturnType<typeof open>>;

    const run = async (
      { s, world, id, bindings }: Opened,
      notWritten: string[] = [],
      afterConfirm?: () => void,
    ) => {
      const confirmed = await pressConfirm(s, id, { notWritten });

      if (confirmed.outcome === "refused" || !confirmed.job) {
        throw new Error(confirmed.outcome);
      }

      afterConfirm?.();
      await sendJob(confirmed.job, s.planBox.dispatcher);

      const job = createPeopleImportJob({
        owners: s.owners,
        sources: bindings.sources,
        access: s.ports.access,
        registry: REGISTRY,
      });

      await drain(world.work, job, s.planBox);

      return await world.outcomes(id);
    };

    const choose = async ({ s, request }: Opened, row: number) => {
      const view = await s.queries.readRows(s.caller(), {
        ...request,
        group: "needs_decision",
      });

      if (view.outcome === "refused") {
        throw new Error(view.code);
      }

      return await s.commands.decideHolder(s.caller(), {
        ...request,
        row,
        operationId: randomUUID(),
        keepsAddress: true,
        seenAddress:
          view.rows.find((r) => r.row === row)?.sharedAddress?.seen ?? 0,
      });
    };

    it.each([2, 3])(
      "gives the address only to row %i and files one pair",
      async (row) => {
        const opened = await open("Ana,Reyes,x@e.org,1", "Ana,Liu,x@e.org,2");
        const { s, world, id } = opened;
        await expect(choose(opened, row)).resolves.toMatchObject({
          outcome: "recorded",
        });
        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.toMatchObject({ confirm: "Add 2 people" });
        const outcomes = await run(opened);
        expect(outcomes).toMatchObject(
          [2, 3].map((n) => ({
            outcome: "added",
            left_out_fields: n === row ? null : ["email"],
          })),
        );
        expect(s.asked.map((person) => person.sharedAddress)).toMatchObject(
          [2, 3].map((n) => ({
            keeps: n === row,
            holder: {
              row,
              identity: `import/${id}/row/${row}`,
              sourceId: String(row - 1),
            },
          })),
        );
        expect(s.filed).toMatchObject([
          {
            people: [
              {
                reason: "same_in_file",
                row: 3,
                personId: outcomes[1]?.added_record_id,
                matchedId: outcomes[0]?.added_record_id,
              },
            ],
          },
        ]);
        await expect(world.duplicates(id)).resolves.toHaveLength(1);
      },
    );

    it("does not promote a sharer when the chosen holder fails", async () => {
      const opened = await open(
        "Ana,Reyes,x@e.org,1",
        "Ben,Liu,x@e.org,2",
        "Cam,Liu,x@e.org,3",
      );

      await choose(opened, 2);
      opened.s.answers.next = ({ origin }) =>
        origin.row === 2
          ? { outcome: "refused", code: "owner_refused" }
          : undefined;
      await expect(run(opened)).resolves.toMatchObject([
        { outcome: "not_added" },
        { outcome: "added", left_out_fields: ["email"] },
        { outcome: "added", left_out_fields: ["email"] },
      ]);
      await expect(
        opened.s.queries.readOutcomes(opened.s.caller(), {
          importId: opened.id,
          outcome: "added",
        }),
      ).resolves.toMatchObject({
        rows: [3, 4].map((row) => ({
          row,
          notes: [
            "Added without the email address, which another row in your file also has.",
          ],
        })),
      });
    });

    it("skips a chain of repeats without asking People again", async () => {
      const opened = await open(
        "Ana,Reyes,x@e.org,",
        "Ana,Reyes,x@e.org,2",
        "Ben,Liu,y@e.org,2",
      );

      await expect(
        opened.s.queries.readImport(opened.s.caller(), opened.id),
      ).resolves.toMatchObject({ confirm: "Add 1 person" });
      await expect(run(opened)).resolves.toMatchObject([
        { outcome: "added" },
        { reason_code: "same_person_in_file" },
        { reason_code: "same_person_in_file" },
      ]);
      expect(opened.s.asked).toHaveLength(1);
      const rows = await rowsFor(opened.world, opened.s, opened.id);
      expect(rows.map((row) => row.at(-1))).toEqual([
        "Reason",
        "This person came in from another row. Check the other row in Results.",
        "This person came in from another row. Check the other row in Results.",
      ]);
    });
    it("withholds the choice when Email is closed", async () => {
      const opened = await open("Ana,Reyes,x@e.org,1", "Ben,Liu,x@e.org,2");
      const { s, request } = opened;
      s.answers.mayEdit = (field) => field !== "email";
      await expect(choose(opened, 2)).resolves.toMatchObject({
        code: "access_refused",
      });

      const page = await s.queries.readRows(s.caller(), {
        ...request,
        group: "needs_decision",
      });

      if (page.outcome === "refused") {
        throw new Error(page.code);
      }

      expect(page.rows[0]?.sharedAddress?.action).toBeUndefined();
      expect(JSON.stringify(page)).not.toContain("x@e.org");
    });

    const address = ["Ana,Reyes,x@e.org,1", "Ben,Liu,x@e.org,2"];

    const withClaims =
      (a: AddressClaim[], b: AddressClaim[]) => (s: Opened["s"]) => {
        const addressClaims: ImportOwners["addressClaims"] = async ({
          people,
        }) => {
          expect(people).toEqual([
            { row: 2, sourceId: "1" },
            { row: 3, sourceId: "2" },
          ]);

          return await Promise.resolve([
            { row: 2, claims: a },
            { row: 3, claims: b },
          ]);
        };

        Object.assign(s.owners, { addressClaims });
      };

    it.each([
      [
        ["legacy_payer", "source_primary"],
        ["source"],
        "The source names this person for the address.",
      ],
      [
        ["source", "source_primary"],
        ["source", "legacy_payer"],
        "This person pays an active recurring gift.",
      ],
      [
        ["source", "legacy_payer"],
        ["source", "legacy_payer", "source_primary"],
        "This is the source's main person.",
      ],
    ] satisfies [AddressClaim[], AddressClaim[], string][])(
      "resolves %j against %j before asking staff",
      async (a, b, evidence) => {
        const opened = await prepared(address, withClaims(a, b));
        const { s, request } = opened;

        const page = await s.queries.readRows(s.caller(), {
          ...request,
          group: "new",
        });

        expect(page).toMatchObject({
          rows: [
            { sharedAddress: { state: "shares", holderRow: 3 } },
            { sharedAddress: { state: "holds", evidence } },
          ],
        });

        if (page.outcome === "refused") {
          throw new Error(page.code);
        }

        expect(page.rows[0]?.sharedAddress?.action).toBeUndefined();
        await expect(
          s.commands.decideHolder(s.caller(), {
            ...request,
            row: 2,
            operationId: randomUUID(),
            keepsAddress: true,
            seenAddress: page.rows[0]?.sharedAddress?.seen,
          }),
        ).resolves.toMatchObject({ code: "changed_elsewhere" });
      },
    );
    it("requires a choice on a tie and takes new evidence on the next check", async () => {
      const claims: AddressClaim[] = [
        "source",
        "legacy_payer",
        "source_primary",
      ];

      const opened = await prepared(address, withClaims(claims, claims));
      expect(opened.plan?.groups.needs_decision).toBe(2);
      await choose(opened, 2);
      const { s, id } = opened;
      withClaims([], ["legacy_payer"])(s);
      await checkRows(s, target(await readImport(s, id)));
      await expect(
        s.queries.readRows(s.caller(), {
          importId: id,
          planRevision: 2,
          group: "new",
        }),
      ).resolves.toMatchObject({
        rows: [
          { sharedAddress: { state: "shares", holderRow: 3 } },
          { sharedAddress: { state: "holds" } },
        ],
      });
    });

    const withMatch = (s: Opened["s"]) => {
      const id = randomUUID();
      s.answers.find = ({ values }) =>
        values.some((v) => v.value === "Ben")
          ? {
              found: "one_person",
              record: { id, revision: "r1", firstName: "agrees" },
            }
          : { found: "nobody" };
      s.answers.validate = ({ record }) => ({
        outcome: "accepted",
        changes: record
          ? [{ field: "email", kept: false, result: "x@e.org" }]
          : [],
      });
    };

    it.each([2, 3])(
      "honours row %i with a matched person and a new person",
      async (row) => {
        const opened = await prepared(address, withMatch);
        expect(opened.plan?.groups.needs_decision).toBe(2);
        await expect(choose(opened, row)).resolves.toMatchObject({
          outcome: "recorded",
        });
        await expect(run(opened)).resolves.toMatchObject([
          { outcome: "added", left_out_fields: row === 2 ? null : ["email"] },
          {
            outcome: "filled_in",
            left_out_fields: row === 3 ? null : ["email"],
          },
        ]);
      },
    );

    it.each([
      ["same address", "Ana,Reyes,x@e.org,1"],
      ["same source ID", "Ana,Reyes,y@e.org,2"],
      ["unrelated", "Ana,Reyes,y@e.org,1"],
    ] as const)(
      "resumes only when a hidden match is unrelated to the pending row (%s)",
      async (relation, pending) => {
        const opened = await prepared(
          ["Ben,Liu,x@e.org,2", pending],
          withMatch,
        );

        if (relation === "same address") {
          await expect(choose(opened, 2)).resolves.toMatchObject({
            outcome: "recorded",
          });
        }

        const { s, id } = opened;
        const omitted = relation === "same source ID" ? ["constituent_id"] : [];
        s.answers.mayEdit = (field) => !omitted.includes(field);
        s.answers.next = ({ origin }) =>
          origin.row === 3 ? { outcome: "authority_lost" } : undefined;
        await expect(run(opened, omitted)).resolves.toMatchObject([
          { outcome: "filled_in" },
        ]);
        await s.handToColleague();
        const request = target(await readImport(s, id));
        const view = async () => await s.queries.readImport(s.caller(), id);

        await expect(view()).resolves.toMatchObject({
          resume: { remaining: 1 },
        });
        s.answers.sight = () => ({ sight: "hidden" });

        if (relation === "unrelated") {
          await expect(view()).resolves.toMatchObject({
            resume: { remaining: 1 },
          });
          await expect(
            s.commands.resume(s.caller(), request),
          ).resolves.toMatchObject({
            outcome: "recorded",
          });

          return;
        }

        await expect
          .soft(view())
          .resolves.not.toHaveProperty("resume.remaining");
        await expect(
          s.commands.resume(s.caller(), request),
        ).resolves.toMatchObject({
          outcome: "refused",
          code: "access_refused",
        });
      },
    );

    const withAnotherFirstName = (wanted: number) => (s: Opened["s"]) => {
      const record = randomUUID();
      s.answers.find = ({ row }) =>
        row === wanted
          ? {
              found: "one_person",
              record: { id: record, revision: "r1", firstName: "differs" },
            }
          : { found: "nobody" };
    };

    it.each([
      ["with a source ID", "3", 2],
      ["without a source ID", "", 2],
      ["that keeps the address", "3", 4],
    ])(
      "reopens the set when the decision on a row %s changes who comes in",
      async (_, sourceId, holder) => {
        const found = await prepared(
          [...address, `Cia,Li,x@e.org,${sourceId}`],
          withAnotherFirstName(4),
        );

        const { s, request } = found;
        expect(found.plan?.groups.needs_decision).toBe(1);

        const decide = async (choice: string, seenDecision: number | null) =>
          await s.commands.decideRow(s.caller(), {
            ...request,
            operationId: randomUUID(),
            row: 4,
            choice,
            seenDecision,
          });

        const first = saved(await decide("add_as_new", null));
        expect(first.plan?.groups.needs_decision).toBe(3);
        const settled = saved(await choose(found, holder));
        expect(settled.plan?.new).toBe(3);
        const changed = saved(await decide("leave_out", first.revision));
        expect(changed.plan?.groups).toMatchObject({
          needs_decision: 2,
          left_out: 1,
        });
        await expect(pressConfirm(s, found.id)).resolves.toMatchObject({
          outcome: "refused",
        });
        await expect(choose(found, 3)).resolves.toMatchObject({
          outcome: "recorded",
        });
      },
    );

    it("asks about the other address of a person whose first row is left out", async () => {
      const found = await prepared(
        ["Ana,Reyes,x@e.org,1", "Ana,Reyes,y@e.org,1", "Ben,Liu,y@e.org,2"],
        withAnotherFirstName(2),
      );

      const { s, request } = found;
      expect(found.plan?.groups.needs_decision).toBe(1);

      const decide = async (choice: string, seenDecision: number | null) =>
        saved(
          await s.commands.decideRow(s.caller(), {
            ...request,
            operationId: randomUUID(),
            row: 2,
            choice,
            seenDecision,
          }),
        );

      const leftOut = await decide("leave_out", null);

      await expect(
        s.queries.readRows(s.caller(), {
          ...request,
          group: "needs_decision",
        }),
      ).resolves.toMatchObject({
        rows: [
          { row: 3, sharedAddress: { state: "open" } },
          { row: 4, sharedAddress: { state: "open" } },
        ],
      });
      await expect(pressConfirm(s, found.id)).resolves.toMatchObject({
        outcome: "refused",
      });

      const added = await decide("add_as_new", leftOut.revision);
      expect(added.plan?.groups.needs_decision).toBe(0);
    });

    it("names likely spouses only for a shared household ID", async () => {
      const world = await makeWorld();
      await turnOn(world);
      const s = stage(world, undefined, boundSources());
      s.offer([
        ...FIELDS,
        {
          key: "household",
          label: "Household ID",
          kind: "household_id",
          cardinality: "single",
          required: false,
        },
      ]);
      directory(s);

      const content = [
        "First name,Last name,Email,Donor ID,Household ID",
        "Ana,Li,x@e.org,1,H1",
        "Ana,Lee,x@e.org,2,H1",
        "Ana,Liu,x@e.org,3,H2",
      ].join("\n");

      const { id } = await toReview(
        s,
        content,
        1,
        [...COLUMNS, { column: 5, field: "household" }],
        { name: "SiteStacker" },
      );

      const page = await s.queries.readRows(s.caller(), {
        importId: id,
        planRevision: 1,
        group: "needs_decision",
      });

      if (page.outcome === "refused") {
        throw new Error(page.code);
      }

      expect(page.rows[1]?.related?.household).toContain("likely spouses");
      expect(page.rows[2]?.related?.household).toBeUndefined();
    });

    it.each(["another match", "another file", "an edited cell"])(
      "asks again after %s",
      async (what) => {
        const opened = await prepared(
          what === "an edited cell" ? [...address, "Cam,,x@e.org,3"] : address,
          what === "another match" ? withMatch : undefined,
        );

        await expect(choose(opened, 2)).resolves.toMatchObject({
          outcome: "recorded",
        });
        const { s, id } = opened;
        let record = await readImport(s, id);

        if (what === "another match") {
          withMatch(s);
        } else if (what === "another file") {
          const file = saved(
            await upload(s, record, `${fileOf(...address)}\n`),
          );

          const columns = saved(await confirmHeader(s, file, 1));
          record = saved(
            await s.commands.confirmColumns(s.caller(), {
              ...target(columns),
              columns: COLUMNS,
              source: { name: "SiteStacker" },
            }),
          );
        } else {
          record = saved(
            await s.commands.editRows(s.caller(), {
              ...target(record),
              planRevision: 1,
              action: "fix",
              row: 4,
              column: 2,
              seen: "",
              value: "Mei",
            }),
          );
        }

        const checked = await checkRows(s, target(record));
        expect(checked.plan?.groups.needs_decision).toBe(
          what === "an edited cell" ? 3 : 2,
        );
      },
    );

    it("keeps held and left-out people out of the decision", async () => {
      const found = await prepared(
        [...address, "Cam,Li,x@e.org,3", "Dan,Li,x@e.org,4"],
        (s) => {
          const staff = randomUUID();
          const other = randomUUID();
          s.answers.staff = (id) => id === staff;
          s.answers.find = ({ row }) =>
            row >= 4
              ? {
                  found: "one_person",
                  record: {
                    id: row === 4 ? staff : other,
                    revision: "r1",
                    firstName: "differs",
                  },
                }
              : { found: "nobody" };
        },
      );

      const { s, request } = found;
      expect(found.plan?.groups.held).toBe(1);
      await expect(
        s.commands.decideRow(s.caller(), {
          ...request,
          operationId: randomUUID(),
          row: 5,
          choice: "leave_out",
          seenDecision: null,
        }),
      ).resolves.toMatchObject({ outcome: "recorded" });

      const page = await s.queries.readRows(s.caller(), {
        ...request,
        group: "needs_decision",
      });

      if (page.outcome === "refused") {
        throw new Error(page.code);
      }

      expect(page.rows.map((r) => r.row)).toEqual([2, 3]);
      expect(page.rows[0]?.sharedAddress?.summary).toBe(
        "Rows 2 and 3 have the same email address.",
      );
      await expect(choose(found, 2)).resolves.toMatchObject({
        outcome: "recorded",
      });
    });

    it("hides a matched person's whole set including repeats and omits it at Confirm", async () => {
      const opened = await prepared(
        [...address, "Ana,Reyes,x@e.org,1", "Cia,Min,y@e.org,7"],
        withMatch,
      );

      const { s, request, id } = opened;

      const show = async (group: string) =>
        await s.queries.readRows(s.caller(), { ...request, group });

      const { sight } = s.answers;
      const before = await readImport(s, id);
      s.answers.sight = () => ({ sight: "hidden" });
      await expect(show("needs_decision")).resolves.toMatchObject({
        rows: [],
        notOpen: { rows: 2 },
      });
      await expect(show("new")).resolves.toMatchObject({
        rows: [{ row: 5 }],
        notOpen: { rows: 1 },
      });
      expect((await readImport(s, id)).plan?.groups).toEqual(
        before.plan?.groups,
      );
      await expect(
        s.commands.decideHolder(s.caller(), {
          ...request,
          row: 2,
          seenAddress: before.revision,
          keepsAddress: true,
          operationId: randomUUID(),
        }),
      ).resolves.toMatchObject({ outcome: "refused" });
      s.answers.sight = sight;
      await choose(opened, 2);
      s.answers.sight = () => ({ sight: "hidden" });
      await run(opened);
      expect(s.asked.map((p) => p.origin.row)).toEqual([5]);
      expect(s.crm.asked).toEqual([]);
    });
    it("finds another row by number even with Email closed", async () => {
      const opened = await open(...address);
      const { s, request } = opened;
      s.answers.mayEdit = (field) => field !== "email";
      await expect(
        s.queries.readRows(s.caller(), {
          ...request,
          group: "needs_decision",
          search: "#3",
        }),
      ).resolves.toMatchObject({ rows: [{ row: 3 }] });
    });
    it.each(["at Confirm", "after Confirm"])(
      "uses the fields left out %s to name the repeated person in Review and Results",
      async (when) => {
        const opened = await prepared(
          [
            "Ana,Reyes,x@e.org,1",
            "Ben,Lin,y@e.org,1",
            "Ana,Reyes,x@e.org,",
            "Ana,Reyes,x@e.org,",
          ],
          (s) => {
            const id = randomUUID();
            s.answers.find = ({ row }) =>
              row === 2
                ? {
                    found: "one_person",
                    record: { id, revision: "r1", firstName: "differs" },
                  }
                : { found: "nobody" };
          },
        );

        const { s, request, id } = opened;
        await expect(
          s.commands.decideRow(s.caller(), {
            ...request,
            row: 2,
            choice: "leave_out",
            seenDecision: null,
            operationId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "recorded" });
        s.answers.mayEdit = (field) => field !== "constituent_id";

        const review = async () => {
          const page = await s.queries.readRows(s.caller(), {
            ...request,
            group: "new",
          });

          if (page.outcome === "refused") {
            throw new Error(page.code);
          }

          return page.rows.map((row) => row.related?.summary);
        };

        const notice =
          "This person comes in from row 4. Asym adds this person once.";

        expect((await review()).at(-1)).toBe(notice);

        if (when === "at Confirm") {
          await run(opened, ["constituent_id"]);
        } else {
          s.answers.mayEdit = () => true;
          await run(opened, [], () => {
            s.answers.mayEdit = (field) => field !== "constituent_id";
          });
        }

        expect(s.asked.map((p) => p.origin.row)).toEqual([3, 4]);
        s.answers.mayEdit = () => true;

        const verify = async () => {
          const words = await review();
          expect.soft(words.at(-1)).toBe(notice);
          expect.soft(words.at(-2)).not.toContain("comes in from row 3");
          await expect
            .soft(
              s.queries.readOutcomes(s.caller(), {
                importId: id,
                outcome: "not_added",
              }),
            )
            .resolves.toMatchObject({
              rows: [{ row: 5, happened: "This person came in from row 4." }],
            });
        };

        await verify();
        s.take("imports.prepare");
        s.take("imports.run");
        await verify();
      },
    );

    it("does not promise a single write to a viewer before Confirm", async () => {
      const { s, request } = await open(
        "Ana,Reyes,x@e.org,1",
        "Ben,Liu,y@e.org,1",
      );

      s.take("imports.prepare");
      s.take("imports.run");
      await expect(
        s.queries.readRows(s.caller(), { ...request, group: "new" }),
      ).resolves.toMatchObject({
        rows: [
          { row: 2 },
          { row: 3, related: { summary: "Same source ID as row 2." } },
        ],
      });
    });

    it("keeps the holder who got Email before the right ended", async () => {
      const opened = await open(...address, "Cat,Lee,c@e.org,3");
      const { s, request } = opened;
      await choose(opened, 2);
      await run(opened, [], () => {
        s.answers.mayEdit = (field) => field !== "email" || s.asked.length < 2;
      });
      s.answers.mayEdit = () => true;

      expect(s.asked.map((p) => p.origin.row)).toEqual([2, 3, 4]);
      expect(s.asked[0]?.values.some(({ field }) => field === "email")).toBe(
        true,
      );
      expect(s.asked[2]?.values.some(({ field }) => field === "email")).toBe(
        false,
      );
      await expect(
        s.queries.readRows(s.caller(), { ...request, group: "new" }),
      ).resolves.toMatchObject({
        rows: [
          { row: 2, sharedAddress: { holderRow: 2 } },
          { row: 3, sharedAddress: { holderRow: 2 } },
          { row: 4 },
        ],
      });
      await expect(
        s.queries.readOutcomes(s.caller(), {
          importId: opened.id,
          outcome: "added",
        }),
      ).resolves.toMatchObject({
        rows: [
          { row: 2 },
          {
            row: 3,
            notes: [
              "Added without the email address, which another row in your file also has.",
            ],
          },
          { row: 4 },
        ],
      });
    });

    it("does not claim another person has Email when access ends before the holder", async () => {
      const opened = await open(...address, "Cat,Lee,x@e.org,3");
      const { s, id } = opened;
      await choose(opened, 4);
      await run(opened, [], () => {
        s.answers.mayEdit = (field) => field !== "email" || s.asked.length < 1;
      });
      s.answers.mayEdit = () => true;

      expect(s.asked[0]?.sharedAddress).toMatchObject({
        keeps: false,
        holder: { row: 4 },
      });
      expect(s.asked[2]?.values.some(({ field }) => field === "email")).toBe(
        false,
      );

      for (const hidden of [false, true]) {
        await expect(
          s.queries.readOutcomes(
            s.caller(),
            { importId: id, outcome: "added" },
            { hidden },
          ),
        ).resolves.toMatchObject({
          rows: [
            { row: 2, notes: ["Added without the email address."] },
            { row: 3 },
            { row: 4 },
          ],
        });
      }
    });

    it("adds a source ID repeat when the earlier repeat relied on Email and that right ended", async () => {
      const opened = await open(
        "Ana,Reyes,x@e.org,1",
        "Ana,Reyes,x@e.org,",
        "Cat,Lee,c@e.org,3",
        "Ben,Lin,y@e.org,1",
      );

      const { s } = opened;
      s.answers.next = ({ origin }) =>
        origin.row === 2
          ? { outcome: "refused", code: "owner_refused" }
          : undefined;

      const outcomes = await run(opened, [], () => {
        s.answers.mayEdit = (field) => field !== "email" || s.asked.length < 2;
      });

      expect(outcomes).toMatchObject([
        { row_number: 2, reason_code: "owner_refused" },
        { row_number: 3, outcome: "added" },
        { row_number: 4, outcome: "added" },
        { row_number: 5, outcome: "added", reason_code: null },
      ]);
      expect(s.asked.map((p) => p.origin.row)).toEqual([2, 3, 4, 5]);
    });

    it("names the added row across a chain of repeats in Results", async () => {
      const opened = await open(
        "Ana,Reyes,x@e.org,",
        "Ana,Reyes,x@e.org,2",
        "Ben,Liu,y@e.org,2",
      );

      const { s, id } = opened;
      await run(opened);
      expect(s.asked.map((p) => p.origin.row)).toEqual([2]);
      await expect(
        s.queries.readOutcomes(s.caller(), {
          importId: id,
          outcome: "not_added",
        }),
      ).resolves.toMatchObject({
        rows: [
          { row: 3, happened: "This person came in from row 2." },
          { row: 4, happened: "This person came in from row 2." },
        ],
      });
    });

    it("does not name an address holder after the right to Email ends", async () => {
      const opened = await prepared(address, withClaims([], ["legacy_payer"]));
      const { s, request } = opened;
      await run(opened, [], () => {
        s.answers.mayEdit = (field) => field !== "email";
      });
      expect(s.asked.map((p) => p.origin.row)).toEqual([2, 3]);
      s.answers.mayEdit = () => true;

      const page = await s.queries.readRows(s.caller(), {
        ...request,
        group: "new",
      });

      if (page.outcome === "refused") {
        throw new Error(page.code);
      }

      for (const row of page.rows) {
        expect.soft(row.sharedAddress).toMatchObject({
          holderRow: null,
          summary: "Email was left out from row 2 on.",
        });
        expect.soft(row.sharedAddress?.evidence).toBeUndefined();
      }
    });

    it("does not promise one write when Donor ID is left out", async () => {
      const opened = await open("Ana,Reyes,x@e.org,1", "Ben,Lin,y@e.org,1");
      const { s, request } = opened;
      s.answers.mayEdit = (field) => field !== "constituent_id";

      const check = async () => {
        await expect
          .soft(s.queries.readRows(s.caller(), { ...request, group: "new" }))
          .resolves.toMatchObject({
            rows: [
              { row: 2 },
              { row: 3, related: { summary: "Same source ID as row 2." } },
            ],
          });
      };

      await check();
      await run(opened, ["constituent_id"]);
      expect(s.asked.map((p) => p.origin.row)).toEqual([2, 3]);
      s.answers.mayEdit = () => true;
      await check();
    });

    it("does not name a holder for Email left out at Confirm", async () => {
      const opened = await prepared(address, withClaims([], ["legacy_payer"]));
      const { s, request } = opened;
      s.answers.mayEdit = (field) => field !== "email";
      await run(opened, ["email"]);
      s.answers.mayEdit = () => true;

      const page = await s.queries.readRows(s.caller(), {
        ...request,
        group: "new",
      });

      if (page.outcome === "refused") {
        throw new Error(page.code);
      }

      expect(page.rows.map((r) => r.sharedAddress?.summary)).toEqual([
        "Email was left out of this import.",
        "Email was left out of this import.",
      ]);
      expect(page.rows[1]?.sharedAddress?.evidence).toBeUndefined();
    });

    it.each(["before", "after"])(
      "uses neutral sharing words with Email closed %s Confirm",
      async (when) => {
        const opened = await prepared(
          address,
          withClaims([], ["legacy_payer"]),
        );

        const { s, request } = opened;

        if (when === "after") {
          await run(opened);
        }

        s.answers.mayEdit = (field) => field !== "email";

        const check = async () => {
          const page = await s.queries.readRows(s.caller(), {
            ...request,
            group: "new",
          });

          if (page.outcome === "refused") {
            throw new Error(page.code);
          }

          expect(page.rows).toHaveLength(2);

          for (const { sharedAddress } of page.rows) {
            expect
              .soft(sharedAddress?.summary)
              .toBe(
                "This row shares an address with other rows. Ask a person who may edit Email.",
              );
            expect.soft(sharedAddress?.evidence).toBeUndefined();
            expect.soft(sharedAddress?.action).toBeUndefined();
          }
        };

        await check();
        s.take("imports.prepare");
        s.take("imports.run");
        await check();
      },
    );

    it.each(["first", "both", "hidden"])(
      "points a repeat at the person that takes the place of a left-out row (%s)",
      async (mode) => {
        const rows = [
          "Ana,Reyes,x@e.org,1",
          "Ben,Lin,y@e.org,1",
          "Ana,Reyes,x@e.org,",
        ];

        const opened = await prepared(rows, (s) => {
          const id = randomUUID();
          s.answers.find = ({ row }) =>
            row === 2 || (mode === "both" && row === 3)
              ? {
                  found: "one_person",
                  record: { id, revision: "r1", firstName: "differs" },
                }
              : { found: "nobody" };
        });

        const { s, request, id } = opened;

        for (const row of mode === "both" ? [2, 3] : [2]) {
          await expect(
            s.commands.decideRow(s.caller(), {
              ...request,
              row,
              choice: "leave_out",
              seenDecision: null,
              operationId: randomUUID(),
            }),
          ).resolves.toMatchObject({ outcome: "recorded" });
        }

        if (mode === "hidden") {
          s.answers.mayEdit = (field) => field !== "constituent_id";
        }

        const page = await s.queries.readRows(s.caller(), {
          ...request,
          group: "new",
        });

        if (page.outcome === "refused") {
          throw new Error(page.code);
        }

        if (mode === "first") {
          expect(page.rows.at(-1)?.related?.row).toBe(3);
        }

        await expect(
          s.queries.readImport(s.caller(), id),
        ).resolves.toMatchObject({
          confirm: mode === "hidden" ? "Add 2 people" : "Add 1 person",
        });
        await run(opened, mode === "hidden" ? ["constituent_id"] : []);
        expect(s.asked.map((p) => p.origin.row)).toEqual(
          { first: [3], both: [4], hidden: [3, 4] }[mode],
        );
      },
    );
  });
}
