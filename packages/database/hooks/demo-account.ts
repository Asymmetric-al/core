"use client";

import { useQuery } from "@tanstack/react-query";
import { z } from "zod";

import { ownApiFetch } from "@asym/database/own-api";

export type DemoRole = "admin" | "missionary" | "donor";

export type DemoAvailability = Record<DemoRole, boolean>;

export const DEMO_AVAILABILITY_FALLBACK: Readonly<DemoAvailability> =
  Object.freeze({
    admin: false,
    missionary: false,
    donor: false,
  });

const demoRoleFlagsSchema = z.object({
  admin: z.coerce.boolean().default(false),
  missionary: z.coerce.boolean().default(false),
  donor: z.coerce.boolean().default(false),
}) satisfies z.ZodType<DemoAvailability>;

const demoAccountStatusSchema = z.object({
  roles: demoRoleFlagsSchema.nullish().catch(undefined),
  availableRoles: demoRoleFlagsSchema.nullish().catch(undefined),
});

export async function fetchDemoAvailability(): Promise<DemoAvailability> {
  const response = await ownApiFetch("/api/auth/demo-account");

  if (!response.ok) {
    throw new Error("Demo status unavailable");
  }

  const data = demoAccountStatusSchema.parse(await response.json());

  return data.roles ?? data.availableRoles ?? { ...DEMO_AVAILABILITY_FALLBACK };
}

export function useDemoAvailability() {
  return useQuery({
    queryKey: ["auth", "demo-account", "availability"],
    queryFn: fetchDemoAvailability,
    staleTime: 60 * 1000,
    gcTime: 5 * 60 * 1000,
    retry: 1,
  });
}
