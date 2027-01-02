import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { GET } from "../../../../apps/admin/app/api/admin/data-tools/imports/route";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import {
  listAnswer,
  wantedIn,
} from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import { momentIn } from "../../../../packages/api/src/admin/imports-migration/import-list-words";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { refusalBody } from "../issue-2545/harness";
import { answerRpc } from "../issue-2552/harness";
import { stage } from "../issue-2557/harness";

import { createImportsList } from "../../../../packages/api/src/admin/imports-migration/import-list";
import { describeImportsList } from "./list-scenarios";
import { listMemoryWorld, NAMES } from "./list-world";
import type { ListWorld } from "./list-world";

describe("#2562 the Imports list", () => {
  describeImportsList(async () => await Promise.resolve(listMemoryWorld()));

  it("asks for another try if Prepare cannot be read after View admitted the list", async () => {
    const { world } = listMemoryWorld();
    const s = stage(world);
    const access = s.permissions.ports;

    const list = createImportsList({
      ...s.ports,
      access: {
        ...access,
        readAccess: async (subject) => {
          const answer = await access.readAccess(subject);
          s.permissions.setState("unavailable");

          return answer;
        },
      },
    });

    await expect(
      list.read(s.caller(), wantedIn(new URLSearchParams())),
    ).resolves.toEqual({ outcome: "refused", code: "temporarily_unavailable" });
  });

  it("accepts an older list without a filled-in count and preserves missing outcomes", async () => {
    const { world } = listMemoryWorld();

    const backend: typeof world.backend = async (caller, name, args) =>
      name === "read_data_imports"
        ? {
            data: {
              outcome: "found",
              tenant_id: world.A,
              time_zone: "Asia/Bangkok",
              any: true,
              total: 1,
              page: 1,
              kinds: ["people_import"],
              statuses: ["needs_attention"],
              people: [],
              imports: [
                {
                  id: "00000000-0000-4000-8000-000000000012",
                  kind: "people_import",
                  name: "Earlier import",
                  status: "needs_attention",
                  started_by_name: null,
                  created_at: "2026-11-04T03:42:00Z",
                  row_count: 2,
                  outcomes: { added: 1, not_added: 0, not_filled_in: 1 },
                  reversal_deadline: null,
                },
              ],
            },
          }
        : await world.backend(caller, name, args);

    const s = stage({ ...world, backend });

    const answer = await createImportsList(s.ports).read(
      s.caller(),
      wantedIn(new URLSearchParams()),
    );

    expect(listAnswer.parse(answer).imports[0]?.outcomes).toEqual([
      { code: "added", label: "Added", count: 1 },
      { code: "not_added", label: "Not added", count: 0 },
      { code: "not_filled_in", label: "Not filled in", count: 1 },
    ]);
  });

  it("keeps a status it doesn't know on the list, and offers no filter for it", async () => {
    const list = listMemoryWorld();
    await list.seed({ status: "waiting_for_the_moon", rows: 3 });
    const s = stage(list.world);

    await expect(
      createImportsList(s.ports).read(
        s.caller(),
        wantedIn(new URLSearchParams()),
      ),
    ).resolves.toMatchObject({
      total: 1,
      imports: [
        { status: { code: "waiting_for_the_moon", label: "Status not known" } },
      ],
      filters: { statuses: [] },
    });
  });

  it("shows nothing of an answer about another ministry", async () => {
    const { world } = listMemoryWorld();

    const backend: typeof world.backend = async (caller, name, args) =>
      name === "read_data_imports"
        ? {
            data: {
              outcome: "found",
              tenant_id: world.B,
              time_zone: "Asia/Bangkok",
              any: false,
              total: 0,
              page: 1,
              kinds: [],
              statuses: [],
              people: [],
              imports: [],
            },
          }
        : await world.backend(caller, name, args);

    const s = stage({ ...world, backend });

    await expect(
      createImportsList(s.ports).read(
        s.caller(),
        wantedIn(new URLSearchParams()),
      ),
    ).resolves.toMatchObject({
      outcome: "refused",
      code: "unexpected_failure",
    });
  });

  it.each([
    ["Asia/Bangkok", "4 Nov 2026, 10:42 Indochina Time"],
    ["America/New_York", "3 Nov 2026, 22:42 Eastern Standard Time"],
    ["Mars/Base", "4 Nov 2026, 03:42 Coordinated Universal Time"],
  ])("writes a moment in the time zone %s and names it", (zone, words) => {
    expect(momentIn("2026-11-04T03:42:00Z", zone)).toBe(words);
  });

  it("writes a reversal deadline as a day, a time and a time zone", async () => {
    const list = listMemoryWorld();
    await list.seed({
      status: "done",
      rows: 1,
      added: 1,
      deadline: "2026-12-04T03:42:00Z",
    });

    const s = stage(list.world);

    await expect(
      createImportsList(s.ports).read(
        s.caller(),
        wantedIn(new URLSearchParams()),
      ),
    ).resolves.toMatchObject({
      imports: [
        { reversalDeadline: "4 December 2026, 10:42 AM Indochina Time" },
      ],
    });
  });

  describe("its route", () => {
    const seededList = () =>
      listMemoryWorld(tenantId, "00000000-0000-4000-8000-000000000011", {
        assignmentId,
        userId,
      });

    const askOf = async (
      list: ListWorld,
      address: string,
      held?: Parameters<typeof stage>[1],
      hidden = false,
    ) => {
      offlineCaller(
        async (_url, request) =>
          await answerRpc(list.world.backend, { staffOf: tenantId }, request),
      );

      return await runWithImportPorts(
        {
          ...stage(list.world, held).ports,
          hidesValues: async () => await Promise.resolve(hidden),
          later: () => {
            throw new Error("A read starts no job");
          },
        },
        async () =>
          await GET(
            new NextRequest(
              `http://localhost/api/admin/data-tools/imports${address}`,
              { headers: callerHeaders() },
            ),
          ),
      );
    };

    const ask = async (
      address: string,
      held?: Parameters<typeof stage>[1],
      hidden = false,
    ) => {
      const list = seededList();
      await list.seed({ name: "Ours" }, { name: "Theirs", tenant: "B" });

      return await askOf(list, address, held, hidden);
    };

    it("answers with this ministry's list, and is never kept", async () => {
      const response = await ask("?size=10");

      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(listAnswer.parse(await response.json())).toMatchObject({
        total: 1,
        pageSize: 10,
        imports: [{ name: "Ours" }],
      });
    });

    it("names no import and no starter while values are hidden, and keeps the counts", async () => {
      const open = await (await ask("")).text();
      expect(open).toContain(NAMES.staff);
      const starter = listAnswer.parse(JSON.parse(open)).filters.people[0];
      const response = await ask("", undefined, true);
      const body = await response.text();

      expect(starter?.label).toBe(NAMES.staff);

      for (const name of ["Ours", ...Object.values(NAMES)]) {
        expect(body).not.toContain(name);
      }

      expect(listAnswer.parse(JSON.parse(body))).toMatchObject({
        total: 1,
        imports: [
          {
            name: null,
            startedBy: "Name not available",
            status: { code: "draft" },
          },
        ],
        filters: { people: [] },
      });
    });

    it("keeps the chosen person in the filter without a name while values are hidden", async () => {
      const list = seededList();
      await list.seed({ by: "staff" }, { by: "colleague" });

      const response = await askOf(
        list,
        `?person=${list.starter("colleague")}`,
        undefined,
        true,
      );

      expect(listAnswer.parse(await response.json())).toMatchObject({
        total: 1,
        filters: {
          people: [
            { value: list.starter("colleague"), label: "Name not available" },
          ],
        },
      });
    });

    it("reads the filters from the address", async () => {
      const response = await ask("?attention=yes");

      await expect(response.json()).resolves.toMatchObject({
        any: true,
        total: 0,
      });
    });

    it("refuses a person without View", async () => {
      const response = await ask("", ["imports.prepare"]);

      expect(response.status).toBe(403);
      expect(refusalBody.parse(await response.json()).code).toBe(
        "access_refused",
      );
    });
  });
});
