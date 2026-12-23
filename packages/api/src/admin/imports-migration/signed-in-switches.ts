import { requestScopeOf } from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { createClient } from "@asym/database/supabase/server";

import { staffSwitchReader } from "./switch-state";
import type { SwitchReader } from "./switch-state";

export const signedInSwitchReader =
  (auth: AuthContext): SwitchReader =>
  async (tenantId) =>
    await staffSwitchReader(await createClient(requestScopeOf(auth)))(tenantId);
