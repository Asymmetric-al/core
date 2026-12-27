import { z } from "zod";

export type DemoAvailabilityPayload = {
  roles?: Record<string, boolean>;
  availableRoles?: Record<string, boolean>;
};

export const demoRoleMapSchema = z
  .looseObject({
    roles: z.record(z.string(), z.boolean()).optional(),
    availableRoles: z.record(z.string(), z.boolean()).optional(),
  })
  .transform(({ availableRoles, roles }) => availableRoles ?? roles);

export function getDemoRoleMap(
  payload: unknown,
): Record<string, boolean> | undefined {
  return demoRoleMapSchema.safeParse(payload).data;
}
