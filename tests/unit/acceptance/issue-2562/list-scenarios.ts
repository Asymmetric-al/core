import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import { createImportsList } from "../../../../packages/api/src/admin/imports-migration/import-list";
import { wantedIn } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import type { ListAnswer } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import { stage, turnOn } from "../issue-2557/harness";
import { NAMES, STATUS_NEEDS_ATTENTION } from "./list-world";
import type { ListWorld } from "./list-world";

const names = ({ imports }: ListAnswer) => imports.map(({ name }) => name);

const byName = (first: string | null, second: string | null) =>
  (first ?? "").localeCompare(second ?? "");

export function describeImportsList(open: () => Promise<ListWorld>) {
  const opened = async (held?: readonly DataToolsKey[]) => {
    const list = await open();
    const s = stage(list.world, held);

    const ask = async (address = "", tenantId?: string) =>
      await createImportsList(s.ports).read(
        s.caller(tenantId),
        wantedIn(new URLSearchParams(address)),
      );

    return {
      ...list,
      ask,
      show: async (address = "", tenantId?: string) => {
        const answer = await ask(address, tenantId);

        if ("outcome" in answer) {
          throw new Error(answer.code);
        }

        return answer;
      },
    };
  };

  describe("which imports are listed", () => {
    it("lists every kind of this ministry, also a colleague's draft, newest first", async () => {
      const { seed, show } = await opened();

      await seed(
        { name: "Oldest", at: "2026-11-01T03:00:00Z", by: "colleague" },
        { name: "Newest", at: "2026-11-03T03:00:00Z", kind: "switch_run" },
        { name: "Middle", at: "2026-11-02T03:00:00Z", kind: "gift_file" },
      );

      const answer = await show();

      expect(names(answer)).toEqual(["Newest", "Middle", "Oldest"]);
      expect(answer).toMatchObject({ total: 3, any: true });
      expect(answer.imports.map(({ kind }) => kind.label)).toEqual([
        "Switch run",
        "Gift file",
        "People import",
      ]);
      expect(answer.imports[2]).toMatchObject({
        status: { code: "draft", label: "Draft" },
        startedBy: NAMES.colleague,
      });
    });

    it("orders imports of the same moment by their ID, on every page", async () => {
      const { seed, show } = await opened();

      const ids = Array.from(
        { length: 11 },
        (_value, index) =>
          `00000000-0000-4000-8000-${String(index + 10).padStart(12, "0")}`,
      );

      await seed(...ids.map((id) => ({ id })));

      const pages = [await show("?size=10"), await show("?size=10&page=2")].map(
        ({ imports }) => imports.map(({ id }) => id),
      );

      const newestFirst = ids.toReversed();

      expect(pages).toEqual([newestFirst.slice(0, 10), newestFirst.slice(10)]);
    });

    it("leaves Practice runs and imports of other owners out of rows, total and filters", async () => {
      const { seed, show } = await opened();

      await seed(
        { name: "Own" },
        ...[
          "practice_run",
          "website_content",
          "missionary_self_import",
          "field_account_opening",
          "church_remittance",
        ].map((kind) => ({
          kind,
          status: "done",
          by: "colleague" as const,
          rows: 2,
          added: 2,
        })),
        { name: "Elsewhere", environment: "other" },
      );

      const answer = await show();

      expect(names(answer)).toEqual(["Own"]);
      expect(answer.total).toBe(1);
      expect(answer.filters.kinds.map(({ label }) => label)).toEqual([
        "People import",
      ]);
      expect(answer.filters.statuses.map(({ label }) => label)).toEqual([
        "Draft",
      ]);
      expect(answer.filters.people.map(({ label }) => label)).toEqual([
        NAMES.staff,
      ]);
    });

    it("lists nothing of another ministry", async () => {
      const { seed, show, world } = await opened();
      await seed({ name: "Ours" }, { name: "Theirs", tenant: "B" });

      expect(names(await show())).toEqual(["Ours"]);
      expect(names(await show("", world.B))).toEqual(["Theirs"]);
    });

    it("still lists imports when their kind is switched off", async () => {
      const { seed, show } = await opened();
      await seed({ name: "Kept" });

      const answer = await show();

      expect(names(answer)).toEqual(["Kept"]);
      expect(answer.offered).toEqual([]);
    });
  });

  describe("what a row says", () => {
    it("shows no outcomes before confirmation, even with a reviewed plan", async () => {
      const { seed, show } = await opened();
      await seed(
        { status: "draft" },
        { status: "checking_file" },
        { status: "ready_to_review", rows: 3, kept: 1, leftOut: 1 },
      );

      const { imports } = await show();

      expect(imports.map(({ outcomes }) => outcomes)).toEqual([[], [], []]);
    });

    it("names when it started in the ministry's own time zone", async () => {
      const { seed, show } = await opened();
      await seed({ at: "2026-11-04T03:42:00Z" });

      const { imports } = await show();

      expect(imports[0]).toMatchObject({
        name: "People import, 4 Nov 2026, 10:42",
        when: "4 Nov 2026, 10:42 Indochina Time",
        reversalDeadline: null,
      });
    });

    it("gives rows and outcome counts from the import, and none before it has them", async () => {
      const { seed, show } = await opened();

      await seed(
        { at: "2026-11-02T03:00:00Z" },
        {
          at: "2026-11-03T03:00:00Z",
          status: "needs_attention",
          rows: 12,
          added: 9,
          notAdded: 3,
        },
      );

      const { imports } = await show();

      expect(imports.map(({ rows, outcomes }) => ({ rows, outcomes }))).toEqual(
        [
          {
            rows: 12,
            outcomes: [
              { code: "added", label: "Added", count: 9 },
              { code: "not_added", label: "Not added", count: 3 },
            ],
          },
          { rows: null, outcomes: [] },
        ],
      );
    });

    it.each([
      {
        status: "done",
        rows: 1,
        filledIn: 1,
        shown: ["Added 0", "Not added 0", "Filled in 1"],
      },
      {
        status: "done",
        rows: 10,
        added: 2,
        noChange: 7,
        kept: 1,
        shown: ["Added 2", "Not added 0", "No change 7", "Kept 1"],
      },
      {
        status: "needs_attention",
        rows: 20,
        added: 5,
        notAdded: 1,
        filledIn: 3,
        notFilledIn: 4,
        leftOut: 3,
        held: 2,
        noChange: 2,
        shown: [
          "Added 5",
          "Not added 1",
          "Filled in 3",
          "Not filled in 4",
          "No change 2",
          "Left out 3",
          "Held for review 2",
        ],
      },
    ])(
      "gives every row of a finished import a place in the counts: $status",
      async ({ shown, ...given }) => {
        const { seed, show } = await opened();
        await seed(given);

        const { imports } = await show();
        const outcomes = imports[0]?.outcomes ?? [];

        expect(outcomes.map(({ label, count }) => `${label} ${count}`)).toEqual(
          shown.map((words) =>
            words.replace("Kept", "Changed in Asym since: kept"),
          ),
        );
        expect(outcomes.reduce((sum, { count }) => sum + count, 0)).toBe(
          given.rows,
        );
      },
    );

    it.each(["restricted", "highRisk"] as const)(
      "names no starter whose own record is protected: %s",
      async (by) => {
        const { seed, show, starter } = await opened();
        await seed(
          { name: "Theirs", by },
          { name: "Another", by: "colleague" },
        );

        const answer = await show();

        expect(
          answer.imports.map(({ name, startedBy }) => `${name}: ${startedBy}`),
        ).toEqual(
          expect.arrayContaining([
            "Theirs: Name not available",
            `Another: ${NAMES.colleague}`,
          ]),
        );
        expect(answer.filters.people.map(({ label }) => label)).toEqual([
          NAMES.colleague,
        ]);
        expect(JSON.stringify(answer)).not.toContain(NAMES[by]);
        expect(JSON.stringify(answer)).not.toContain(starter(by));

        await expect(show(`person=${starter(by)}`)).resolves.toEqual(answer);
        await expect(show(`person=${randomUUID()}`)).resolves.toEqual(answer);
      },
    );

    it("says a starter's name can't be shown, and never gives their ID or a file name", async () => {
      const { seed, show, starter } = await opened();
      await seed({ by: "unnamed", status: "checking_file" });

      const answer = await show();

      expect(answer.imports[0]?.startedBy).toBe("Name not available");
      expect(JSON.stringify(answer.imports)).not.toContain(starter("unnamed"));
      expect(JSON.stringify(answer)).not.toMatch(/\.csv|file_name|fileName/);
    });
  });

  describe("filters", () => {
    const seeded = async () => {
      const list = await opened();

      await list.seed(
        ...Array.from({ length: 12 }, (_value, index) => ({
          name: `Failed ${index + 1}`,
          at: `2026-10-${String(index + 1).padStart(2, "0")}T03:00:00Z`,
          status: "needs_attention",
          rows: 1,
          notAdded: 1,
        })),
        ...Array.from({ length: 12 }, (_value, index) => ({
          name: `Gifts ${index + 1}`,
          at: `2026-11-${String(index + 1).padStart(2, "0")}T03:00:00Z`,
          kind: "gift_file",
          by: "colleague" as const,
        })),
      );

      return list;
    };

    it("finds everything that needs attention, across pages", async () => {
      const { show } = await seeded();

      const pages = await Promise.all(
        [1, 2].map(
          async (page) => await show(`attention=yes&size=10&page=${page}`),
        ),
      );

      expect(pages.map(({ total }) => total)).toEqual([12, 12]);
      expect(new Set(pages.flatMap(names)).size).toBe(12);
      expect(
        pages.flatMap(names).every((name) => name?.startsWith("Failed")),
      ).toBe(true);
    });

    it("accounts for all confirmed rows without claiming a write before saving starts", async () => {
      const { seed, show } = await opened();
      await seed(
        { status: "waiting_to_start", rows: 2, kept: 1 },
        { status: "stopped", rows: 2, leftOut: 1 },
      );

      for (const [code, label, group, pending] of [
        ["waiting_to_start", "Waiting to start", "kept", "waiting"],
        ["stopped", "Stopped", "left_out", "not_reached"],
      ]) {
        await expect(show(`status=${code}`)).resolves.toMatchObject({
          total: 1,
          imports: [
            {
              status: { code, label },
              rows: 2,
              reversalDeadline: null,
              outcomes: [
                { code: "added", count: 0 },
                { code: "not_added", count: 0 },
                { code: group, count: 1 },
                { code: pending, count: 1 },
              ],
            },
          ],
        });
      }
    });

    it.each(["importing", "stopping"] as const)(
      "finds exactly the statuses that need attention while another import is %s",
      async (active) => {
        const { seed, show } = await opened();

        await seed(
          { name: "draft", status: "draft" },
          { name: "checking_file", status: "checking_file" },
          { name: "ready_to_review", status: "ready_to_review", rows: 1 },
          { name: "discarded", status: "discarded" },
          { name: "waiting_to_start", status: "waiting_to_start", rows: 1 },
          { name: active, status: active, rows: 1 },
          { name: "done", status: "done", rows: 1, added: 1 },
          {
            name: "needs_attention",
            status: "needs_attention",
            rows: 1,
            notAdded: 1,
          },
          { name: "stopped", status: "stopped", rows: 1 },
          { name: "failed", status: "failed", rows: 1 },
        );

        expect(names(await show()).toSorted(byName)).toEqual(
          Object.keys(STATUS_NEEDS_ATTENTION)
            .filter(
              (status) =>
                status !== (active === "importing" ? "stopping" : "importing"),
            )
            .toSorted(byName),
        );
        expect(names(await show("attention=yes")).toSorted(byName)).toEqual(
          Object.entries(STATUS_NEEDS_ATTENTION)
            .flatMap(([status, needs]) => (needs ? [status] : []))
            .toSorted(byName),
        );
      },
    );

    it("narrows by each filter alone", async () => {
      const { seed, show, starter } = await opened();

      await seed(
        { name: "Plain", at: "2026-11-04T03:00:00Z" },
        { name: "Kind", at: "2026-11-04T02:00:00Z", kind: "gift_file" },
        {
          name: "Status",
          at: "2026-11-04T01:00:00Z",
          status: "done",
          rows: 1,
          added: 1,
        },
        { name: "Person", at: "2026-11-04T00:00:00Z", by: "colleague" },
        { name: "Late", at: "2026-11-09T03:00:00Z" },
        { name: "Early", at: "2026-10-09T03:00:00Z" },
      );

      const found = await Promise.all(
        [
          "kind=gift_file",
          "status=done",
          `person=${starter("colleague")}`,
          "from=2026-11-05",
          "to=2026-10-31",
        ].map(async (filter) => names(await show(filter))),
      );

      expect(found).toEqual([
        ["Kind"],
        ["Status"],
        ["Person"],
        ["Late"],
        ["Early"],
      ]);
    });

    it("combines kind, status, person and dates", async () => {
      const { show, starter } = await seeded();

      const answer = await show(
        `kind=gift_file&status=draft&person=${starter("colleague")}&from=2026-11-03&to=2026-11-05`,
      );

      expect(names(answer)).toEqual(["Gifts 5", "Gifts 4", "Gifts 3"]);
      expect(answer.total).toBe(3);

      await expect(
        show(`kind=gift_file&person=${starter("staff")}`),
      ).resolves.toMatchObject({ any: true, total: 0, imports: [] });
    });

    it("reads a date as a day of the ministry", async () => {
      const { seed, show } = await opened();

      await seed(
        { name: "Just before", at: "2026-11-03T16:59:59Z" },
        { name: "First minute", at: "2026-11-03T17:00:00Z" },
        { name: "Last minute", at: "2026-11-04T16:59:59Z" },
        { name: "Just after", at: "2026-11-04T17:00:00Z" },
      );

      expect(names(await show("from=2026-11-04&to=2026-11-04"))).toEqual([
        "Last minute",
        "First minute",
      ]);
    });

    it("shows the last page when the page asked for doesn't exist", async () => {
      const { show } = await seeded();
      const answer = await show("size=10&page=99");

      expect(answer).toMatchObject({ page: 3, pageSize: 10, total: 24 });
      expect(answer.imports).toHaveLength(4);
    });

    it.each([
      "attention=maybe",
      "kind=practice_run",
      "status=waiting",
      "person=nobody",
      `person=${randomUUID()}`,
      "from=2026-02-31",
      "to=0202-01-01",
      "page=-1&size=7",
      "search=Reyes",
      "kind=%00",
    ])("reads %s as no filter", async (address) => {
      const { show } = await seeded();

      await expect(show(address)).resolves.toEqual(await show());
    });

    it("offers a filter value that was asked for, also when no import has it", async () => {
      const { seed, show } = await opened();
      await seed({});

      const { filters } = await show("status=done&kind=gift_file");

      expect(filters.statuses).toEqual([
        { value: "draft", label: "Draft" },
        { value: "done", label: "Done" },
      ]);
      expect(filters.kinds).toEqual([
        { value: "people_import", label: "People import" },
        { value: "gift_file", label: "Gift file" },
      ]);
    });
  });

  describe("who may see it", () => {
    it("offers a start only for a kind that is on, to a person who may prepare", async () => {
      const preparing = await opened();
      expect((await preparing.show()).offered).toEqual([]);
      await turnOn(preparing.world);

      await expect(preparing.show()).resolves.toMatchObject({
        any: false,
        total: 0,
        offered: [{ kind: "people_import", label: "People import" }],
      });

      const viewing = await opened(["imports.view"]);
      await turnOn(viewing.world);
      await viewing.seed({ status: "checking_file" });
      const answer = await viewing.show();

      expect(answer.offered).toEqual([]);
      expect(answer.imports[0]).toMatchObject({
        startedBy: NAMES.staff,
        status: { code: "checking_file", label: "Checking file" },
      });
    });

    it("refuses a person who may not follow imports", async () => {
      const { ask, seed } = await opened(["imports.prepare"]);
      await seed({});

      await expect(ask()).resolves.toEqual({
        outcome: "refused",
        code: "access_refused",
      });
    });
  });
}
