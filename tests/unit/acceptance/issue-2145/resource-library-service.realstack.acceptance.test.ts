import { randomUUID } from "node:crypto";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { publicLink } from "../../../../packages/api/src/resource-library/link";
import { createResourceLibraryService } from "../../../../packages/api/src/resource-library/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { ADMIN_URL, inTx, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { readRow } from "../issue-2681/postgres-result";
import { callLibrary, libraryOrg, resource } from "./resource-library-harness";

function serviceFor(db: Client, who: Staff, kind: "staff" | "missionary") {
  const database = createClient<Database>("http://database.test", "fixture", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: {
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      },
      fetch: rpcFetch(
        {
          tenantId: who.tenant,
          userId: who.user,
          profileId: randomUUID(),
          email: "member@example.test",
          assignmentId: who.assignment,
          role: kind,
          staffRole: kind === "staff" ? "finance" : null,
          isTenantAdmin: kind === "staff",
          revision: "1",
        },
        async (name, args) => await callLibrary(db, who, name, args),
      ),
    },
  });

  return createResourceLibraryService(
    { tenantId: who.tenant, correlationId: randomUUID() },
    database,
  );
}

const LINKS = [
  ["https://help.example.org/a?b=c#d", "https://help.example.org/a?b=c#d"],
  ["https://help.example.org", "https://help.example.org/"],
  ["  https://Help.Example.org/A b  ", "https://help.example.org/A%20b"],
  ["https://help.example.org:443/", "https://help.example.org/"],
  ["https://help.example.org./", "https://help.example.org/"],
  ["https://bücher.example.org/", "https://xn--bcher-kva.example.org/"],
  [
    "https://help.example.org/%C3%A9té",
    "https://help.example.org/%C3%A9t%C3%A9",
  ],
  ["http://help.example.org/", null],
  ["help.example.org", null],
  ["//help.example.org/", null],
  ["https://help.example.org:8443/", null],
  ["https://someone@help.example.org/", null],
  ["https://someone:secret@help.example.org/", null],
  ["https://localhost/", null],
  ["https://app.localhost/", null],
  ["https://intranet/", null],
  ["https://files.internal/", null],
  ["https://printer.local/", null],
  ["https://127.0.0.1/", null],
  ["https://2130706433/", null],
  ["https://0x7f.1/", null],
  ["https://[::1]/", null],
  ["ftp://help.example.org/", null],
  ["data:text/html,hello", null],
] as const;

describe("AL-2145: the web address rule (AC28-C38-05)", () => {
  it.each(LINKS)("reads %s as %s", (typed, kept) => {
    expect(publicLink(typed)).toBe(kept);
  });
});

describe.skipIf(!ADMIN_URL)(
  "AL-2145: the library's service on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("keeps every address the service lets through, and refuses in the database what the service refuses", async () => {
      await inTx(db, async () => {
        await role(db, null);

        for (const [typed, kept] of LINKS) {
          const { host } = readRow(
            (
              await db.query(
                "SELECT private.workspace_resource_link_host($1) AS host",
                [kept ?? typed],
              )
            ).rows[0],
          );

          expect(host, typed).toBe(kept ? new URL(kept).hostname : null);
        }
      });
    });

    it("carries a resource from a first draft to a missionary's screen, and away again", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const staff = serviceFor(db, org.curator, "staff");
        const missionary = serviceFor(db, org.missionary, "missionary");
        const id = randomUUID();

        const draft = {
          ...resource("Writing home 🙂"),
          link: "https://Help.Example.org/letters",
        };

        const everything = { search: null, category: null, after: null };

        await expect(staff.readForStaff(id)).resolves.toMatchObject({
          outcome: "found",
          answer: {
            standing: { state: "unpublished", revision: 0 },
            draft: null,
          },
        });
        await expect(
          staff.saveDraft(id, {
            draft,
            expectedRevision: 0,
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({
          outcome: "applied",
          standing: { state: "unpublished", unpublishedChanges: true },
          draft: { link: "https://help.example.org/letters" },
        });
        await expect(missionary.findOffered(everything)).resolves.toMatchObject(
          { outcome: "found", answer: { offered: false, total: 0 } },
        );
        await expect(
          staff.changeOffer(id, {
            action: "publish",
            expectedRevision: 1,
            accessibleConfirmed: true,
            sharingConfirmed: true,
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({
          outcome: "applied",
          standing: { state: "published", unpublishedChanges: false },
        });

        const { audience: _audience, ...words } = draft;

        const offered = {
          ...words,
          id,
          link: "https://help.example.org/letters",
        };

        await expect(
          missionary.findOffered({ ...everything, search: "WRITING" }),
        ).resolves.toEqual({
          outcome: "found",
          answer: {
            offered: true,
            resources: [offered],
            categories: ["Fundraising"],
            total: 1,
            next: null,
          },
        });
        await expect(missionary.openOffered(id)).resolves.toEqual({
          outcome: "found",
          answer: { state: "offered", resource: offered },
        });
        await expect(
          staff.changeOffer(id, {
            action: "withdraw",
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({
          outcome: "applied",
          standing: { state: "withdrawn" },
        });
        await expect(missionary.openOffered(id)).resolves.toEqual({
          outcome: "found",
          answer: { state: "not_available" },
        });
        await expect(
          staff.listForStaff({ search: null, after: null }),
        ).resolves.toMatchObject({
          outcome: "found",
          answer: {
            total: 1,
            resources: [{ id, standing: { state: "withdrawn" } }],
          },
        });
      });
    });

    it("follows the next page it hands out to the last resource, once each", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        const staff = serviceFor(db, org.curator, "staff");
        const missionary = serviceFor(db, org.missionary, "missionary");

        for (let number = 1; number <= 27; number += 1) {
          const id = randomUUID();
          await staff.saveDraft(id, {
            draft: resource(`Page ${String(number).padStart(2, "0")}`),
            expectedRevision: 0,
            commandId: randomUUID(),
          });
          await staff.changeOffer(id, {
            action: "publish",
            expectedRevision: 1,
            accessibleConfirmed: true,
            sharingConfirmed: true,
            commandId: randomUUID(),
          });
        }

        const titles: string[] = [];
        let after: string | null = null;

        do {
          const page: Awaited<ReturnType<typeof missionary.findOffered>> =
            await missionary.findOffered({
              search: "page",
              category: null,
              after,
            });

          if (page.outcome !== "found") {
            throw new Error(page.outcome);
          }

          expect(page.answer.total).toBe(27);
          titles.push(...page.answer.resources.map(({ title }) => title));
          after = page.answer.next;
        } while (after);

        expect(titles).toHaveLength(27);
        expect(new Set(titles).size).toBe(27);
        expect(titles).toEqual(titles.toSorted());
      });
    });

    it("tells a refused right from a failed read", async () => {
      await inTx(db, async () => {
        const org = await libraryOrg(db);
        await expect(
          serviceFor(db, org.missionary, "missionary").listForStaff({
            search: null,
            after: null,
          }),
        ).resolves.toEqual({ outcome: "not_permitted" });
        await expect(
          serviceFor(db, org.curator, "staff").openOffered(randomUUID()),
        ).resolves.toEqual({ outcome: "not_permitted" });
      });
    });
  },
);
