import { expectTypeOf } from "vitest";

import type { acceptMembershipInvitation } from "../src/invitations/accept";

type Client = Parameters<typeof acceptMembershipInvitation>[0];

expectTypeOf<Client>().not.toEqualTypeOf<unknown>();

expectTypeOf<Record<string, never>>().not.toExtend<Client>();
