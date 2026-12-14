import { z } from "zod";

export type DemoAvailabilityPayload = {
  roles?: Record<string, boolean>;
  availableRoles?: Record<string, boolean>;
};

const demoAvailabilitySchema = z.looseObject({
  roles: z.record(z.string(), z.boolean()).optional(),
  availableRoles: z.record(z.string(), z.boolean()).optional(),
});

export function getDemoRoleMap(
  payload: unknown,
): Record<string, boolean> | undefined {
  const parsed = demoAvailabilitySchema.safeParse(payload);

  if (!parsed.success) {
    return undefined;
  }

  return parsed.data.availableRoles ?? parsed.data.roles;
}
