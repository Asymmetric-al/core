import { expect, test } from "@playwright/test";
import { z } from "zod";

import { getDemoRoleMap } from "./helpers/demo-auth";

const demoAvailabilitySchema = z.looseObject({
  roles: z.record(z.string(), z.boolean()).optional(),
  availableRoles: z.record(z.string(), z.boolean()).optional(),
});

const roleFlagsSchema = z.object({
  admin: z.boolean(),
  donor: z.boolean(),
  missionary: z.boolean(),
});

test("demo auth availability endpoint returns a role map", async ({
  request,
}) => {
  const response = await request.get("/api/auth/demo-account");
  expect(response.ok()).toBe(true);

  const roles = getDemoRoleMap(
    demoAvailabilitySchema.parse(await response.json()),
  );

  expect(roles).toBeDefined();
  expect(roleFlagsSchema.safeParse(roles).success).toBe(true);
});
