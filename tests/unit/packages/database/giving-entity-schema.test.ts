import { expect, test } from "vitest";

import { fundSchema } from "../../../../packages/database/collections/schemas/giving";
import {
  donorSchema,
  missionarySchema,
} from "../../../../packages/database/collections/schemas/people";

test("preserves giving target identity in browser collection rows", () => {
  const entity = "00000000-0000-4000-8000-000000000001";
  expect(
    fundSchema
      .pick({ legal_entity_id: true, system_purpose: true })
      .parse({ legal_entity_id: entity, system_purpose: null }),
  ).toEqual({ legal_entity_id: entity, system_purpose: null });
  expect(
    missionarySchema
      .pick({ legal_entity_id: true })
      .parse({ legal_entity_id: entity }),
  ).toEqual({ legal_entity_id: entity });
});

test("refuses a missionary row that names no legal entity", () => {
  expect(
    missionarySchema.pick({ legal_entity_id: true }).safeParse({}).success,
  ).toBe(false);
});

test("accepts unlinked workers and donors with null or omitted profile_id while keeping non-empty ids valid", () => {
  const baseMissionary = {
    id: "00000000-0000-4000-8000-000000000010",
    tenant_id: "00000000-0000-4000-8000-000000000001",
    legal_entity_id: "00000000-0000-4000-8000-000000000002",
    bio: null,
    mission_field: "Kenya",
    funding_goal: 5000,
    current_funding: 2500,
    phone: null,
    location: null,
    tagline: null,
    social_links: {},
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
  };

  expect(
    missionarySchema.parse({ ...baseMissionary, profile_id: null }).profile_id,
  ).toBeNull();
  expect(missionarySchema.parse(baseMissionary).profile_id).toBeUndefined();
  expect(
    missionarySchema.parse({ ...baseMissionary, profile_id: "profile-1" })
      .profile_id,
  ).toBe("profile-1");
  expect(
    missionarySchema.safeParse({ ...baseMissionary, profile_id: "" }).success,
  ).toBe(false);

  expect(
    donorSchema.pick({ profile_id: true }).parse({ profile_id: null })
      .profile_id,
  ).toBeNull();
  expect(
    donorSchema.pick({ profile_id: true }).parse({}).profile_id,
  ).toBeUndefined();
  expect(
    donorSchema.pick({ profile_id: true }).parse({ profile_id: "profile-2" })
      .profile_id,
  ).toBe("profile-2");
  expect(
    donorSchema.pick({ profile_id: true }).safeParse({ profile_id: "" })
      .success,
  ).toBe(false);
});
