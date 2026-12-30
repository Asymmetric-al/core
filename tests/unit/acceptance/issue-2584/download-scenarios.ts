import { randomUUID } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { z } from "zod";
import type { OutcomeCode } from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { EXPECTED_PROJECT_IDS } from "../../../../packages/api/src/domains/expected-project-ids";
import { isCoreName } from "../../../../packages/auth/core-names";
import { parseTenantAddress } from "../../../../packages/auth/tenant-address";
import { deliver } from "../issue-2547/harness";
import { collectUntilFailure, inspect } from "../issue-2550/harness";
import { readImport, saved, stage, turnOn } from "../issue-2557/harness";
import type { Stage, World } from "../issue-2557/harness";
import {
  askForRows,
  REASONS,
  rowsFor,
} from "../issue-2567/after-confirm-scenarios";
import { idOf, knownPeople, SINGLE_FIELDS } from "../issue-2568/known-people";
import { importRun } from "../issue-2580/import-run";
import type { ImportRun, Row } from "../issue-2580/import-run";
import { viewOf } from "../issue-2580/rename-scenarios";
import { ORIGIN } from "./file-parts";
import { resultsOf, sightsOf } from "./results-file";
import type { AskedResults, ReadPolicies, SightChange } from "./results-file";

const HEADER = ["Row", "Result", "Details", "Person", "Link"];

const NOT_COMPLETE =
  "We couldn't write everything in this row. Check this person in the People list.";

const FORMULAS = [
  "-25.00",
  "+1 555 0100",
  "=SUM(A1:A2)",
  "@home",
  "\tTab",
  "00123",
];

const named = (first_name: string, more: Row = {}): Row => ({
  first_name,
  employer: "North",
  ...more,
});

export function describeResultsDownload(
  title: string,
  makeWorld: () => Promise<World> | World,
  readPolicies: ReadPolicies,
) {
  describe(title, () => {
    let world: World;
    let s: Stage;
    let people: ReturnType<typeof sightsOf>;
    let run: ImportRun;
    let results: ReturnType<typeof resultsOf>;
    let exports: ReturnType<Stage["permissions"]["grant"]>;

    const mayExport = (personId = world.personOf(world.A), endsAt?: Date) =>
      s.permissions.grant(personId, "export_records", {
        tenantId: world.A,
        ...(endsAt !== undefined && { endsAt }),
      });

    const begin = () => {
      s = stage(world);
      people = sightsOf(s, knownPeople(s, SINGLE_FIELDS));
      run = importRun(world, s, 8);
      exports = mayExport();
    };

    beforeEach(async () => {
      vi.stubEnv("NEXT_PUBLIC_APP_URL", ORIGIN);
      world = await makeWorld();
      await turnOn(world);
      await turnOn(world, world.B);
      results = resultsOf(world, readPolicies);
      begin();
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    const refuseNew = (
      code: "email_taken" | "owner_refused",
      ...names: readonly string[]
    ) => {
      s.answers.next = ({ values }) =>
        values.some(({ value }) => names.includes(value))
          ? { outcome: "refused", code }
          : undefined;
    };

    const addedIn = (importId: string, row: number, tenantId = world.A) => {
      const id = s.people.get(`${tenantId}/import/${importId}/row/${row}`);

      if (id === undefined) {
        throw new Error(`Row ${row} added nobody`);
      }

      return id;
    };

    const linkTo = (id: string, tenantId = world.A) =>
      `${ORIGIN}/${tenantId}~finance/crm/people/${id}`;

    const everyList = async () => {
      for (const name of ["Filled", "Refused", "Part"]) {
        people.know(name);
      }

      people.know("Kept", { employer: "South" });
      refuseNew("owner_refused", "Nobody");
      run.refuseWrite("fillInPerson", "changed_since_check", ({ personId }) =>
        [idOf("Refused")].includes(personId),
      );

      return await run.imported([
        named("Ana"),
        named("Nobody"),
        named("Filled"),
        named("Refused"),
        named("Kept"),
        named("Bea"),
      ]);
    };

    const two = async () => await run.imported([named("Ana"), named("Bea")]);

    const written = async (importId: string) =>
      await Promise.all([world.audited(importId), world.activity(importId)]);

    const expectRefused = async (
      importId: string,
      code: OutcomeCode,
      how: AskedResults = {},
    ) => {
      const before = await written(importId);

      await expect(results.ask(s, importId, how)).resolves.toMatchObject({
        outcome: "refused",
        code,
      });
      await expect(written(importId)).resolves.toEqual(before);
    };

    const expectNoOffer = async (importId: string) => {
      await expect(viewOf(s, importId)).resolves.not.toHaveProperty(
        "resultsDownload",
      );
    };

    const expectOffer = async (importId: string) => {
      await expect(viewOf(s, importId)).resolves.toMatchObject({
        resultsDownload: true,
      });
    };

    it("gives every row the page lists one by one, with its result, its reason, its person and their link, in both forms", async () => {
      const id = await everyList();
      await expectOffer(id);

      const rows = [
        HEADER,
        ["2", "Added", "", "Ana", linkTo(addedIn(id, 2))],
        ["7", "Added", "", "Bea", linkTo(addedIn(id, 7))],
        ["3", "Not added", REASONS.unsaved, "", ""],
        ["4", "Filled in", "", "Filled", linkTo(idOf("Filled"))],
        [
          "5",
          "Not filled in",
          REASONS.unsaved,
          "Refused",
          linkTo(idOf("Refused")),
        ],
        ["6", "Changed in Asym since: kept", "", "Kept", linkTo(idOf("Kept"))],
      ];

      await expect(results.csv(s, id)).resolves.toEqual(rows);
      await expect(results.sheet(s, id)).resolves.toEqual(rows);
      await expect(
        results.csv(s, id, { changes: { results: "not_filled_in" } }),
      ).resolves.toEqual([HEADER, rows[5]]);
    });

    it("says of a row that isn't complete only that, whatever its code", async () => {
      people.know("Part");
      run.refuseWrite("fillInPerson", "email_taken", () => true);

      const id = await run.imported([
        named("Ana"),
        named("Part", { no_mail: "yes" }),
      ]);

      const [, outcome] = await world.outcomes(id);
      expect(outcome).toMatchObject({ reason_code: "email_taken" });
      const file = await results.csv(s, id);
      expect(file.at(-1)?.slice(0, 4)).toEqual([
        "3",
        outcome?.outcome === "filled_in"
          ? "Filled in"
          : "Changed in Asym since: kept",
        NOT_COMPLETE,
        "Part",
      ]);
    });

    describe("AC 1 and 11: who may download", () => {
      it("a holder of Run and the export right, without Prepare", async () => {
        const id = await two();
        s.take("imports.prepare");
        await expectOffer(id);
        await expect(results.csv(s, id)).resolves.toHaveLength(3);
      });

      it("nobody whose export right was revoked between the page and the request", async () => {
        const id = await two();
        await expectOffer(id);
        exports.revoke();
        await expectRefused(id, "access_refused");
        await expectNoOffer(id);
        expect(s.permissions.charges).toEqual([]);
      });

      it.each(["csv", "xlsx"])(
        "nobody whose right is revoked in the middle of a %s file",
        async (form) => {
          const id = await everyList();
          s.answers.personLink = () => {
            exports.revoke();

            return { sight: "hidden" };
          };

          const stream = await results.opened(s, id, { changes: { form } });

          await expect(collectUntilFailure(stream)).resolves.toMatchObject({
            error: { safeOutcome: { code: "access_refused" } },
          });
        },
      );

      it("nobody whose export right ended or is of another ministry", async () => {
        const id = await two();
        exports.revoke();
        const { now } = s.permissions.ports;
        mayExport(undefined, new Date(now().getTime() - 1));
        s.permissions.grant(world.personOf(world.A), "export_records", {
          tenantId: world.B,
        });
        await expectRefused(id, "access_refused");
        await expectNoOffer(id);
      });

      it("nobody who can only follow the import, even with the export right", async () => {
        const id = await two();
        s.take("imports.prepare");
        s.take("imports.run");
        await expectNoOffer(id);
        await expectRefused(id, "access_refused");
      });

      it("nobody while the permission service is unavailable", async () => {
        const id = await two();
        s.permissions.setState("unavailable");
        await expectRefused(id, "temporarily_unavailable");
        s.permissions.setState("absent");
        await expectRefused(id, "temporarily_unavailable");
      });
    });

    it("AC 2: Prepare without the export right gives no results, and the file's own rows stay", async () => {
      const id = await everyList();
      exports.revoke();
      await expect(viewOf(s, id)).resolves.toMatchObject({
        didNotComeIn: { rows: 2 },
      });
      await expectNoOffer(id);
      await expectRefused(id, "access_refused");
      await expect(rowsFor(world, s, id)).resolves.toHaveLength(3);
    });

    describe("AC 3 and 4: which people and fields", () => {
      it.each<readonly [string, SightChange]>([
        ["hidden", "hidden"],
        ["restricted", { restricted: true }],
        ["restricted without an answer", { restricted: undefined }],
      ])(
        "leaves out the row of a person who is %s, without a word",
        async (_name, change) => {
          const id = await two();
          people.set(addedIn(id, 2), change);
          const file = await results.csv(s, id);
          expect(file.map(([row]) => row)).toEqual(["Row", "3"]);
          expect(s.permissions.charges).toMatchObject([{ people: 1 }]);
        },
      );

      it.each(["staff", "deceased"] as const)(
        "leaves out the row of a person who is %s, new or known",
        async (protection) => {
          people.know("Filled");

          const id = await run.imported([
            named("Ana"),
            named("Filled"),
            named("Bea"),
          ]);

          const left = new Set([addedIn(id, 2), idOf("Filled")]);
          s.answers[protection] = (person) => left.has(person);
          const file = await results.csv(s, id);
          expect(file.map(([row]) => row)).toEqual(["Row", "4"]);
        },
      );

      it.each([true, false])(
        "names the new person and nothing of the match staff turned down (match seen: %s)",
        async (isSeen) => {
          people.know("Twin");
          s.answers.match = ({ values }) =>
            values.some(({ value }) => value === "New")
              ? {
                  match: "uncertain",
                  reason: "shared_mailbox",
                  record: { id: idOf("Twin"), revision: "r1" },
                }
              : { match: "none" };

          const { id } = await run.planned([named("Ana"), named("New")]);

          saved(
            await s.commands.decideRow(s.caller(), {
              operationId: randomUUID(),
              importId: id,
              planRevision: 1,
              row: 3,
              choice: "add_as_new",
              seenDecision: null,
            }),
          );
          await run.confirm(id);
          await run.drainAll();

          if (!isSeen) {
            people.set(idOf("Twin"), "hidden");
          }

          const file = await results.csv(s, id);
          expect(JSON.stringify(file)).not.toMatch(
            new RegExp(`Twin|${idOf("Twin")}`, "u"),
          );
          expect(file.slice(1).map((row) => row[3])).toEqual(
            isSeen ? ["Ana", "New"] : ["Ana"],
          );
        },
      );

      const variants = {
        nobody: () => {
          refuseNew("owner_refused", "Twin");
        },
        "an address somebody has whom they can't open": () => {
          refuseNew("email_taken", "Twin");
          people.set(idOf("Holder"), "hidden");
        },
        "an address somebody has whom they can open": () => {
          refuseNew("email_taken", "Twin");
        },
        "a person who came in between": () => {
          s.answers.matchesNow = ({ values }) =>
            values.some(({ value }) => value === "Twin") ? [idOf("Twin")] : [];
        },
      };

      it("gives the same bytes whatever Asym knows about the person of a row it didn't add", async () => {
        const files: Buffer[] = [];
        const codes = new Set<unknown>();

        for (const prepare of Object.values(variants)) {
          begin();
          prepare();
          const id = await run.imported([named("Ana"), named("Twin")]);
          people.set(addedIn(id, 2), { restricted: true });
          const outcomes = await world.outcomes(id);
          codes.add(outcomes[1]?.reason_code);
          files.push(await results.bytes(s, id, { changes: { form: "xlsx" } }));
        }

        expect(codes).toEqual(
          new Set(["owner_refused", "email_taken", "changed_since_check"]),
        );
        expect(
          files.map((file) => file.equals(files[0] ?? Buffer.alloc(0))),
        ).toEqual([true, true, true, true]);
      });

      it("has no column that the one export policy keeps in Asym", async () => {
        const id = await two();

        const policies = (await readPolicies()).map((policy) => ({
          ...policy,
          exportable:
            policy.exportable &&
            !["person_link", "row_details"].includes(policy.field_key),
        }));

        await expect(results.sheet(s, id, { policies })).resolves.toEqual([
          ["Row", "Result", "Person"],
          ["2", "Added", "Ana"],
          ["3", "Added", "Bea"],
        ]);
        await expectRefused(id, "unexpected_failure", { policies: [] });
      });

      it("gives no file when the policy refuses a row", async () => {
        const id = await two();

        const stream = await results.opened(s, id, {
          exporter: { userId: "" },
        });

        await expect(collectUntilFailure(stream)).resolves.toMatchObject({
          error: { safeOutcome: { code: "access_refused" } },
        });
      });
    });

    it("needs the export right, an open person without protection and room in the budget, all four", async () => {
      const id = await run.imported([named("Ana")]);
      const person = addedIn(id, 2);
      const yesNo = [true, false];

      const cases = yesNo.flatMap((right) =>
        yesNo.flatMap((seen) =>
          yesNo.flatMap((open) =>
            yesNo.map((room) => ({ right, seen, open, room })),
          ),
        ),
      );

      const expected = ({
        right,
        seen,
        open,
        room,
      }: (typeof cases)[number]) => {
        if (!right) {
          return "access_refused";
        }

        if (!seen || !open) {
          return "changed_elsewhere";
        }

        return room ? "download" : "export_limit_reached";
      };

      exports.revoke();

      for (const each of cases) {
        const grant = each.right ? mayExport() : undefined;
        people.set(person, each.seen ? { restricted: !each.open } : "hidden");
        s.permissions.setBudget(
          async () => await Promise.resolve(each.room ? "within" : "denied"),
        );
        const answer = await results.ask(s, id);
        grant?.revoke();

        expect({
          ...each,
          answer: answer.outcome === "refused" ? answer.code : answer.outcome,
        }).toEqual({ ...each, answer: expected(each) });
      }
    });

    describe("the links", () => {
      it("open the ministry of the import, for a person with two ministries", async () => {
        const first = await two();
        const caller = s.caller(world.B);
        expect(caller.subject.tenantId).toBe(world.B);
        const file = await results.csv(s, first);
        expect(file[1]?.[4]).toBe(linkTo(addedIn(first, 2)));
        expect(file[1]?.[4]).toContain(`/${world.A}~finance/`);
        await expectRefused(first, "access_refused", { caller });
      });

      it.each([
        "https://admin.asymmetric.al",
        "https://imports-preview.vercel.app",
      ])(
        "uses the shared admin address %s without inventing a staff role",
        async (origin) => {
          const id = await two();
          vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
          vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
          vi.stubEnv("NEXT_PUBLIC_APP_URL", origin);
          vi.stubEnv("VERCEL", "1");
          vi.stubEnv("VERCEL_PROJECT_ID", EXPECTED_PROJECT_IDS.admin);
          vi.stubEnv("VERCEL_URL", "imports-preview.vercel.app");

          const how = { exporter: { staffRole: null } };
          const path = `/crm/people/${addedIn(id, 2)}`;

          for (const file of [
            await results.csv(s, id, how),
            await results.sheet(s, id, how),
          ]) {
            const link = new URL(file[1]?.[4] ?? "");

            expect(link.origin).toBe(origin);
            expect(isCoreName(link.hostname)).toBe(true);
            expect(link.pathname).toBe(`/admin/${world.A}${path}`);
            expect(
              parseTenantAddress(link.pathname.slice("/admin".length)),
            ).toMatchObject({
              tenantId: world.A,
              subRole: null,
              innerPathname: path,
            });
          }
        },
      );

      it("leaves out the link column on a ministry's own name", async () => {
        const id = await two();
        vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
        vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
        vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://mission.example.org");

        for (const file of [
          await results.csv(s, id),
          await results.sheet(s, id),
        ]) {
          expect(file).toEqual([
            HEADER.slice(0, 4),
            ["2", "Added", "", "Ana"],
            ["3", "Added", "", "Bea"],
          ]);
        }
      });

      it("are empty for a person whose link is hidden", async () => {
        const id = await two();
        s.answers.personLink = (person) =>
          person === addedIn(id, 2)
            ? { sight: "hidden" }
            : { sight: "seen", path: `/crm?donor=${person}` };
        const file = await results.csv(s, id);
        expect(file.slice(1).map((row) => row[4])).toEqual([
          "",
          `${ORIGIN}/${world.A}~finance/crm?donor=${addedIn(id, 3)}`,
        ]);
      });

      it.each(
        [
          "//evil.example/crm",
          "https://core.example/crm/people/1",
          "/OTHER/crm/people/1",
          "/OTHER~finance/crm/people/1",
          "/OWN~finance/crm/people/1",
          "/~finance/crm/people/1",
        ].flatMap((path) =>
          (["csv", "xlsx"] as const).map((form) => ({ path, form })),
        ),
      )(
        "break the $form file when an owner gives $path",
        async ({ path, form }) => {
          const id = await two();

          s.answers.personLink = () => ({
            sight: "seen",
            path: path.replace("OWN", world.A).replace("OTHER", world.B),
          });

          const { bytes, error } = await collectUntilFailure(
            await results.opened(s, id, { changes: { form } }),
          );

          expect(error).toBeInstanceOf(Error);
          expect(form === "csv" ? bytes : "").toHaveLength(0);
        },
      );

      it("have no column without a configured address", async () => {
        const id = await two();
        vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
        await expect(results.csv(s, id)).resolves.toEqual([
          HEADER.slice(0, 4),
          ["2", "Added", "", "Ana"],
          ["3", "Added", "", "Bea"],
        ]);
      });
    });

    describe("AC 5: the budget", () => {
      it("is asked once before the first byte, with the rows that name a person and an ID of the server", async () => {
        const id = await everyList();
        const stream = await results.opened(s, id);
        const { charges } = s.permissions;
        expect(charges).toEqual([
          {
            tenantId: world.A,
            personId: world.personOf(world.A),
            about: { importId: id, operationId: expect.any(String) as unknown },
            people: 5,
          },
        ]);
        await expect(world.audited(id)).resolves.toMatchObject([
          { facts: { requestId: charges[0]?.about.operationId } },
        ]);
        expect(await results.csv(s, id)).toHaveLength(7);
        await stream.cancel();
      });

      it("lets a download below and exactly at the budget through and asks above it", async () => {
        const id = await everyList();

        s.permissions.setBudget(
          async ({ people: count }) =>
            await Promise.resolve(count <= 2 ? "within" : "step_up"),
        );

        const only = async (list: string) =>
          await results.csv(s, id, { changes: { results: list } });

        await expect(only("filled_in")).resolves.toHaveLength(2);
        await expect(only("added")).resolves.toHaveLength(3);
        await expectRefused(id, "identity_check_needed");
      });

      it("counts the same request twice as two downloads, and takes no ID from a request", async () => {
        const id = await two();
        await results.csv(s, id);
        await results.csv(s, id);
        const { charges } = s.permissions;
        const ids = charges.map(({ about }) => about.operationId);
        expect(new Set(ids).size).toBe(2);
        await expect(world.audited(id)).resolves.toMatchObject(
          ids.map((requestId) => ({ facts: { requestId } })),
        );
        await expectRefused(id, "request_refused", {
          changes: { operationId: randomUUID() },
        });
        expect(charges).toHaveLength(2);
      });

      it("gives the file on the second try, after the password", async () => {
        const id = await two();
        let confirmed = false;
        s.permissions.setBudget(
          async () => await Promise.resolve(confirmed ? "within" : "step_up"),
        );
        await expectRefused(id, "identity_check_needed");
        confirmed = true;
        await expect(results.csv(s, id)).resolves.toHaveLength(3);
      });

      it("refuses above the limit, and when it gives no answer", async () => {
        const id = await two();
        s.permissions.setBudget(async () => await Promise.resolve("denied"));
        await expectRefused(id, "export_limit_reached");
        s.permissions.setBudget(async () => {
          throw new Error("no budget");
        });
        await expectRefused(id, "temporarily_unavailable");
      });

      it("is never asked for the file's own rows", async () => {
        const id = await everyList();
        s.permissions.setBudget(async () => {
          throw new Error("no budget");
        });
        await expect(rowsFor(world, s, id)).resolves.toHaveLength(3);
        expect(s.permissions.charges).toEqual([]);
      });
    });

    it("AC 6: Asym's help access is offered no download and gets none", async () => {
      const id = await everyList();
      s.permissions.markAsym(world.personOf(world.A));
      await expectRefused(id, "access_refused");
      await expect(s.queries.readImport(s.caller(), id)).resolves.not.toEqual(
        expect.objectContaining({ resultsDownload: true }),
      );
    });

    it("AC 7: every name opens as text with exactly its characters", async () => {
      const id = await run.imported(FORMULAS.map((_, row) => named(`P${row}`)));

      for (const [index, label] of FORMULAS.entries()) {
        people.set(addedIn(id, index + 2), { label });
      }

      const bytes = await results.bytes(s, id, { changes: { form: "xlsx" } });
      const cells = inspect(bytes).cells();

      expect(
        FORMULAS.map((_, index) => cells.get(`D${index + 2}`)),
      ).toMatchObject(FORMULAS.map((value) => ({ value, type: "inlineStr" })));

      const file = await results.csv(s, id);
      expect(file.slice(1).map((row) => row[3])).toEqual(
        FORMULAS.map((value) => (value === "00123" ? value : `'${value}`)),
      );
    });

    describe("AC 9: what is written down", () => {
      it("is one entry and one line for each of two downloads at the same moment, with identifiers and counts only", async () => {
        const id = await everyList();
        const { revision } = await readImport(s, id);
        await Promise.all([results.csv(s, id), results.sheet(s, id)]);
        const audited = await world.audited(id);

        const requests = s.permissions.charges.map(
          ({ about }) => about.operationId,
        );

        expect(audited).toHaveLength(2);
        expect(
          new Set(audited.map(({ facts }) => JSON.stringify(facts))).size,
        ).toBe(2);

        for (const { id: _id, facts, ...entry } of audited) {
          expect(entry).toMatchObject({
            action: "import_results_downloaded",
            actor: s.caller().assignment.userId,
            ip_address: null,
            user_agent: null,
          });
          expect(facts).toEqual({
            rowCount: 6,
            planRevision: 1,
            requestId: expect.toBeOneOf(requests) as unknown,
          });
        }

        await expect(world.activity(id)).resolves.toMatchObject([
          {
            sequence: 1,
            activity: "results_downloaded",
            import_revision: revision,
          },
          { sequence: 2, activity: "results_downloaded" },
        ]);
        const { history } = await viewOf(s, id);
        expect(
          history.filter(({ did }) => did === "Downloaded the results"),
        ).toHaveLength(1);
      });

      it("gives no byte when it can't be written", async () => {
        const id = await two();

        await expect(
          results.ask(s, id, {
            audit: {
              record: async () => {
                throw new Error("The audit log is unavailable.");
              },
            },
          }),
        ).rejects.toThrow("The audit log is unavailable.");
        await expect(written(id)).resolves.toEqual([[], []]);
      });
    });

    describe("when there is nothing to give", () => {
      it("answers alike for an empty list and for one in which everybody is left out", async () => {
        const id = await two();
        await expectRefused(id, "changed_elsewhere", {
          changes: { results: "not_added" },
        });
        people.set(addedIn(id, 2), "hidden");
        people.set(addedIn(id, 3), { restricted: true });
        await expectRefused(id, "changed_elsewhere");
        expect(s.permissions.charges).toEqual([]);
      });

      it("asks the budget for nobody when the file has rows and no person", async () => {
        refuseNew("owner_refused", "Bea");
        const id = await two();

        await expect(
          results.csv(s, id, { changes: { results: "not_added" } }),
        ).resolves.toHaveLength(2);
        expect(s.permissions.charges).toMatchObject([{ people: 0 }]);
      });

      it("offers nothing when the import saved nothing for anybody", async () => {
        refuseNew("owner_refused", "Ana");
        const id = await run.imported([named("Ana")]);
        await expectNoOffer(id);
        await expectRefused(id, "no_results_to_download");
      });

      it("refuses before the end of the import and after another check", async () => {
        const { id } = await run.planned([named("Ana")]);
        await expectRefused(id, "changed_elsewhere");
        await run.confirm(id);
        await expectNoOffer(id);
        await expectRefused(id, "changed_elsewhere");
        await run.drainAll();
        await expectOffer(id);
        await expectRefused(id, "changed_elsewhere", {
          changes: { planRevision: 2 },
        });
      });

      it("hides the offer with the values", async () => {
        const id = await two();
        await expect(
          s.queries.readImport(s.caller(), id, { hidden: true }),
        ).resolves.not.toHaveProperty("resultsDownload");
      });

      it("gives an unknown import and one of another ministry the same answer", async () => {
        const id = await two();
        const caller = s.caller(world.B);
        s.permissions.grant(world.personOf(world.B), "export_records", {
          tenantId: world.B,
        });
        await expectRefused(id, "import_not_found", { caller });
        await expectRefused(randomUUID(), "import_not_found", { caller });
      });

      it.each([
        ["half", 2],
        ["all", undefined],
      ] as const)(
        "refuses when the sweep took %s of the rows",
        async (_part, upToRow) => {
          const id = await two();
          await world.sweepRows(id, upToRow);
          await expectRefused(id, "rows_no_longer_kept");
          expect(s.permissions.charges).toEqual([]);
        },
      );
    });

    describe("a held row comes in at the same revision", () => {
      const changeAt = (when: "first" | "before audit" | "stream" | "end") => {
        const { rpc } = world.work;
        let checked = 0;
        vi.spyOn(world.work, "rpc").mockImplementation(async (name, args) => {
          const answer = await rpc(name, args);

          if (name !== "read_import_review_rows" || !("data" in answer)) {
            return answer;
          }

          const probe = args.p_limit === 1;

          if (probe) {
            checked += 1;
          }

          const changed =
            when === "first" ||
            (when === "before audit" && probe) ||
            (when === "stream" && checked > 0 && !probe) ||
            (when === "end" && checked > 1);

          return changed
            ? {
                data: {
                  ...z.record(z.string(), z.json()).parse(answer.data),
                  brought_in_count: 1,
                },
              }
            : answer;
        });
      };

      afterEach(() => {
        vi.restoreAllMocks();
      });

      it.each(["first", "before audit"] as const)(
        "refuses both downloads without recording either at %s",
        async (when) => {
          refuseNew("owner_refused", "Bea");
          const id = await two();
          changeAt(when);
          const before = await written(id);
          await expect(askForRows(world, s, id)).resolves.toMatchObject({
            outcome: "refused",
            code: "changed_elsewhere",
          });
          await expect(written(id)).resolves.toEqual(before);
          await expectRefused(id, "changed_elsewhere");
          expect(s.permissions.charges).toEqual([]);
        },
      );

      it.each(["stream", "end"] as const)(
        "breaks the results file at %s",
        async (when) => {
          const id = await two();
          changeAt(when);
          const stream = await results.opened(s, id);
          await expect(collectUntilFailure(stream)).resolves.toMatchObject({
            error: { safeOutcome: { code: "changed_elsewhere" } },
          });
        },
      );

      it.each(["stream", "end"] as const)(
        "breaks the file of remaining rows at %s",
        async (when) => {
          refuseNew("owner_refused", "Bea");
          const id = await two();
          changeAt(when);
          const file = await askForRows(world, s, id);

          if (file.outcome === "refused") {
            throw new Error(file.code);
          }

          await expect(collectUntilFailure(file.stream)).resolves.toMatchObject(
            { error: { message: "changed_elsewhere" } },
          );
        },
      );
    });

    describe("a change between the count and the file", () => {
      it.each(["csv", "xlsx"])(
        "breaks the %s file when one person comes in and another goes out",
        async (form) => {
          const id = await run.imported([
            named("Ana"),
            named("Bea"),
            named("Cal"),
          ]);

          people.set(addedIn(id, 3), "hidden");
          const stream = await results.opened(s, id, { changes: { form } });
          people.set(addedIn(id, 3), undefined);
          people.set(addedIn(id, 4), "hidden");

          const { bytes, error } = await collectUntilFailure(stream);
          expect(error).toMatchObject({
            safeOutcome: { code: "changed_elsewhere" },
          });
          expect(bytes.toString("latin1")).not.toContain("Bea");
        },
      );

      it.each(["csv", "xlsx"])(
        "breaks the %s file when a counted person went out",
        async (form) => {
          const id = await two();
          const stream = await results.opened(s, id, { changes: { form } });
          people.set(addedIn(id, 3), "hidden");
          await expect(collectUntilFailure(stream)).resolves.toMatchObject({
            error: { safeOutcome: { code: "changed_elsewhere" } },
          });
        },
      );

      it("breaks the file when the import went on", async () => {
        run = importRun(world, s, 2);

        const { id } = await run.planned(
          ["Ana", "Bea", "Cal", "Dan"].map((name) => named(name)),
        );

        await run.confirm(id);
        await deliver(world.work, run.jobOf(), s.planBox, run.nextEvent());
        await run.stop(id);
        await run.drainAll();
        await run.expectStopped(id);
        const stream = await results.opened(s, id);
        await run.goOn(id);
        await run.drainAll();
        await expect(collectUntilFailure(stream)).resolves.toMatchObject({
          error: { safeOutcome: { code: "changed_elsewhere" } },
        });
      });

      it("reads nothing more after a cancel", async () => {
        const id = await everyList();
        const asked = vi.fn();
        const stop = new AbortController();
        const stream = await results.opened(s, id);
        const late = await results.opened(s, id, { signal: stop.signal });
        s.answers.personLink = () => {
          asked();

          return { sight: "hidden" };
        };

        await stream.cancel();
        stop.abort();
        await expect(collectUntilFailure(late)).resolves.toBeDefined();
        expect(asked).not.toHaveBeenCalled();
      });
    });
  });
}
