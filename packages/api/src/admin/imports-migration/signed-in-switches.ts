import { requestScopeOf } from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { createClient } from "@asym/database/supabase/server";

import { checkAnyDataToolsKind, staffSwitchReader } from "./switch-state";
import type { SwitchAnswer } from "./switch-state";

export const signedInKindCheck =
  (auth: AuthContext) =>
  async (tenantId: string): Promise<SwitchAnswer> => {
    try {
      const client = await createClient(requestScopeOf(auth));

      return await checkAnyDataToolsKind(staffSwitchReader(client), tenantId);
    } catch {
      return { on: false, code: "switch_unreadable" };
    }
  };
