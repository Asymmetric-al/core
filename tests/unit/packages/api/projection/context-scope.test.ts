import { assert, describe, expect, it, test } from "vitest";

import { fixture } from "./fixtures";
import { resolveProjection } from "../../../../../packages/api/src/projection/index";
import type { ProjectionInput } from "../../../../../packages/api/src/projection/index";

describe("exact qualified context and scope", () => {
  it.each([
    ["missing scope", (x: ProjectionInput) => ({ ...x, scope: undefined })],
    [
      "wrong tenant with same row ID",
      (x: ProjectionInput) => ({
        ...x,
        row: { ...x.row, tenant_id: "tenant-b" },
      }),
    ],
    [
      "wrong entity",
      (x: ProjectionInput) => ({
        ...x,
        row: { ...x.row, legal_entity_id: "entity-b" },
      }),
    ],
    [
      "missing entity",
      (x: ProjectionInput) => ({
        ...x,
        row: { ...x.row, legal_entity_id: null },
      }),
    ],
    [
      "stale current context",
      (x: ProjectionInput) => ({
        ...x,
        auth: {
          ...x.auth,
          current: {
            contextRevision: "context-v2",
            sourceRevision: "source-v1",
          },
        },
      }),
    ],
    [
      "foreign source",
      (x: ProjectionInput) => {
        const { scope } = x;
        assert.exists(scope);

        return {
          ...x,
          scope: {
            ...scope,
            binding: { ...scope.binding, sourceRef: "source-b" },
          },
        };
      },
    ],
    [
      "wrong owner",
      (x: ProjectionInput) => ({
        ...x,
        row: { ...x.row, owner_id: "person-b" },
      }),
    ],
  ])("refuses %s", (_name, mutate) => {
    expect(resolveProjection(mutate(fixture()))).toEqual({ kind: "refused" });
  });

  it("refuses missing required relationship", () => {
    const x = fixture();
    expect(
      resolveProjection({
        ...x,
        // @ts-expect-error A missing relationship is not an explicit not-applicable disposition.
        scope: { ...x.scope, relationship: undefined },
      }),
    ).toEqual({ kind: "refused" });
  });

  it("refuses old auth context", () => {
    const x = fixture();
    expect(
      resolveProjection({
        ...x,
        // @ts-expect-error Legacy identity and role fields do not constitute a projection context.
        auth: { userId: "person-a", tenantId: "tenant-a", role: "finance" },
      }),
    ).toEqual({ kind: "refused" });
  });

  it("permits explicitly qualified not-applicable restrictions for a non-entity record", () => {
    const x = fixture("donor", "profiles");
    expect(
      resolveProjection({
        ...x,
        row: { id: "record-a", tenant_id: "tenant-a", display_name: "Ada" },
        scope: {
          ...x.scope,
          legalEntity: { kind: "not_applicable" },
          ownership: { kind: "not_applicable" },
        },
      }),
    ).toEqual({ kind: "allowed", projection: { display_name: "Ada" } });
  });

  it.each(["public", "nhi", "operator", "unknown"])(
    "refuses unavailable %s variants without converting them to humans",
    (kind) => {
      const x = fixture();
      expect(
        resolveProjection({
          ...x,
          // @ts-expect-error A human context cannot be relabeled as an unavailable context kind.
          auth: { ...x.auth, kind },
        }),
      ).toEqual({ kind: "refused" });
    },
  );
});

test("unrelated hats, roles, mutable defaults and dormant overrides cannot widen the chosen assignment", () => {
  const x = fixture();

  const added = {
    ...x,
    auth: {
      ...x.auth,
      memberships: [{ role: "finance", tenantId: "tenant-b" }],
      roles: ["super_admin"],
      tenantOverrides: { visible: true },
      tenantDefaultEntity: "entity-b",
    },
  };

  expect(resolveProjection(added)).toEqual({
    kind: "allowed",
    projection: { display_name: "Ada", amount: 1250 },
  });
});

test("supports an explicit current two-entity set but still checks exact row entity", () => {
  const x = fixture();
  expect(
    resolveProjection({
      ...x,
      row: { ...x.row, legal_entity_id: "entity-b" },
      auth: {
        ...x.auth,
        legalEntities: {
          ...x.auth.legalEntities,
          ids: ["entity-a", "entity-b"],
        },
      },
      scope: {
        ...x.scope,
        legalEntity: {
          kind: "applicable",
          entityId: "entity-b",
          scopeRevision: "entities-v1",
        },
      },
    }),
  ).toEqual({
    kind: "allowed",
    projection: { display_name: "Ada", amount: 1250 },
  });
});

test.each([
  "contextRef",
  "principalId",
  "tenantId",
  "purpose",
  "recordType",
  "recordId",
  "sourceRef",
  "sourceRevision",
] as const)("a substituted %s scope binding refuses", (key) => {
  const x = fixture();
  expect(
    resolveProjection({
      ...x,
      scope: {
        ...x.scope,
        binding: { ...x.scope.binding, [key]: "foreign" },
      },
    }),
  ).toEqual({ kind: "refused" });
});

test("a substituted operation scope binding refuses", () => {
  const x = fixture();
  expect(
    resolveProjection({
      ...x,
      scope: {
        ...x.scope,
        // @ts-expect-error A substituted operation outside read and bulk_export must be refused.
        binding: { ...x.scope.binding, operation: "foreign" },
      },
    }),
  ).toEqual({ kind: "refused" });
});

test("a stale Legal Entity revision refuses even when record ID and entity match", () => {
  const x = fixture();
  expect(
    resolveProjection({
      ...x,
      auth: {
        ...x.auth,
        legalEntities: {
          ...x.auth.legalEntities,
          currentRevision: "entities-v2",
        },
      },
    }),
  ).toEqual({ kind: "refused" });
});
