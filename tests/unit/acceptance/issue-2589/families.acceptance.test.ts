import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  createFamilyRoutes,
  FAMILY_REASONS,
  familyImportable,
  LIVE_FAMILY_ROUTES,
} from "../../../../packages/api/src/admin/imports-migration/reversal-families";
import {
  RECORD_FAMILIES,
  REVERSAL_BUCKETS,
} from "../../../../packages/api/src/admin/imports-migration/reversal-groups";
import type { FamilyUse } from "../../../../packages/api/src/admin/imports-migration/reversal-families";
import type { RecordFamily } from "../../../../packages/api/src/admin/imports-migration/reversal-groups";
import {
  routesWith,
  routesWithout,
  WORKING_OWNERS,
  WORKING_ROUTES,
} from "./owners";
import type { OwnerName } from "./owners";

const SCOPE = { tenantId: randomUUID() };

const TABLE: readonly {
  readonly family: RecordFamily;
  readonly path: string;
  readonly buckets: readonly string[];
  readonly owners: readonly OwnerName[];
}[] = [
  {
    family: "people",
    path: "command",
    buckets: ["now", "stays"],
    owners: ["people"],
  },
  {
    family: "gift_batches",
    path: "link",
    buckets: ["owner"],
    owners: ["gift_batches"],
  },
  {
    family: "website",
    path: "plan",
    buckets: ["now", "owner", "stays"],
    owners: ["website"],
  },
  {
    family: "giving_history",
    path: "link",
    buckets: ["owner"],
    owners: ["giving_history"],
  },
  {
    family: "recurring_tail",
    path: "link",
    buckets: ["owner"],
    owners: ["recurring_tail"],
  },
  {
    family: "records",
    path: "link",
    buckets: ["owner"],
    owners: ["notes", "interactions", "files", "applications", "care"],
  },
  {
    family: "created_fields",
    path: "link",
    buckets: ["owner"],
    owners: ["created_fields"],
  },
  {
    family: "retired_designations",
    path: "none",
    buckets: ["stays"],
    owners: [],
  },
  { family: "protections", path: "none", buckets: ["stays"], owners: [] },
];

const USES: readonly { readonly owner: OwnerName; readonly use: FamilyUse }[] =
  [
    { owner: "people", use: { family: "people" } },
    { owner: "gift_batches", use: { family: "gift_batches" } },
    { owner: "website", use: { family: "website" } },
    { owner: "giving_history", use: { family: "giving_history" } },
    { owner: "recurring_tail", use: { family: "recurring_tail" } },
    { owner: "created_fields", use: { family: "created_fields" } },
    ...(
      ["notes", "interactions", "files", "applications", "care"] as const
    ).map((records) => ({
      owner: records,
      use: { family: "records" as const, records },
    })),
  ];

describe("#2589 routing row of each record family", () => {
  it("has exactly one row for each of the nine families", () => {
    expect([...LIVE_FAMILY_ROUTES.keys()]).toEqual(
      TABLE.map(({ family }) => family),
    );
    expect(RECORD_FAMILIES).toHaveLength(9);
  });

  it.each(TABLE)("names the groups and the way of $family", (row) => {
    const route = LIVE_FAMILY_ROUTES.get(row.family);

    expect(route).toMatchObject({ path: row.path, buckets: row.buckets });
    expect(
      route === undefined || route.path === "none"
        ? []
        : [...route.owners.keys()],
    ).toEqual(row.owners);
  });

  it("says why nobody corrects a retired designation or a restriction", () => {
    expect(LIVE_FAMILY_ROUTES.get("retired_designations")).toMatchObject({
      reason: "kept_for_history",
    });
    expect(LIVE_FAMILY_ROUTES.get("protections")).toMatchObject({
      reason: "never_removed",
    });
  });

  it("places the seven groupings of the website plan in the three groups", () => {
    expect(FAMILY_REASONS.website).toEqual({
      now: ["trash", "private_revision"],
      owner: ["owner_correction"],
      stays: ["edited", "referenced", "scheduled_or_candidate", "released"],
    });
  });

  it.each(TABLE)("has a reason in each group of $family", (row) => {
    expect(
      REVERSAL_BUCKETS.filter(
        (bucket) => FAMILY_REASONS[row.family][bucket].length > 0,
      ),
    ).toEqual(row.buckets);
  });
});

describe("#2589 one question whether a family may come in", () => {
  it.each(TABLE)("says yes to $family while its way works", async (row) => {
    await expect(
      familyImportable(WORKING_ROUTES, SCOPE, { family: row.family }),
    ).resolves.toEqual({ ok: true });
  });

  it.each(TABLE)("says no, by name, without a row for $family", async (row) => {
    const use = { family: row.family };

    await expect(
      familyImportable(routesWithout(row.family), SCOPE, use),
    ).resolves.toEqual({ ok: false, ...use, code: "unpublished" });
  });

  it.each(USES)(
    "says no, by name, while the owner of $owner has no working way",
    async ({ owner, use }) => {
      const without = [
        undefined,
        {
          ...WORKING_OWNERS[owner],
          works: async () => await Promise.resolve(false),
        },
        {
          ...WORKING_OWNERS[owner],
          works: async () => await Promise.reject(new Error("no answer")),
        },
      ];

      for (const connection of without) {
        const routes = routesWith({ [owner]: connection });

        await expect(familyImportable(routes, SCOPE, use)).resolves.toEqual({
          ok: false,
          ...use,
          code: "not_working",
        });
        await expect(
          familyImportable(routes, SCOPE, { family: use.family }),
        ).resolves.toMatchObject({ ok: false, family: use.family });
      }
    },
  );

  it("keeps applications out while notes, files and care come in", async () => {
    const routes = routesWith({ applications: undefined });

    const answers = await Promise.all(
      (["notes", "interactions", "files", "applications", "care"] as const).map(
        async (records) => {
          const { ok } = await familyImportable(routes, SCOPE, {
            family: "records",
            records,
          });

          return [records, ok];
        },
      ),
    );

    expect(answers).toEqual([
      ["notes", true],
      ["interactions", true],
      ["files", true],
      ["applications", false],
      ["care", true],
    ]);
  });

  it("asks the owner for this organization, every time", async () => {
    const works = vi.fn(async () => await Promise.resolve(true));
    const routes = routesWith({ people: { works } });
    const other = { tenantId: randomUUID() };

    await familyImportable(routes, SCOPE, { family: "people" });
    await familyImportable(routes, other, { family: "people" });
    await familyImportable(routes, SCOPE, { family: "people" });

    expect(works.mock.calls).toEqual([[SCOPE], [other], [SCOPE]]);
  });

  it("lets nothing in that an owner has to correct, as long as no owner is connected", async () => {
    const answers = await Promise.all(
      RECORD_FAMILIES.map(async (family) => {
        const live = await familyImportable(LIVE_FAMILY_ROUTES, SCOPE, {
          family,
        });

        return live.ok ? [family] : [];
      }),
    );

    expect(answers.flat()).toEqual(["retired_designations", "protections"]);
    expect([...createFamilyRoutes({}).keys()]).toEqual([
      ...LIVE_FAMILY_ROUTES.keys(),
    ]);
  });
});
