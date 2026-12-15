import { isServeUnderPathsEnabled } from "@asym/database/app-base-path";
import { createClient } from "@asym/database/supabase/server";
import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";

import {
  carriesScopeOrFrontHeader,
  isOperationsAddress,
  isOperationsSignIn,
  operationsNamesFromEnv,
} from "./operator-area";

export interface OperatorAdmission {
  readonly admitted: boolean;
}

const REFUSED: OperatorAdmission = { admitted: false };
const ADMITTED: OperatorAdmission = { admitted: true };

export async function readOperationsSignIn(): Promise<boolean> {
  if (!isServeUnderPathsEnabled()) {
    return false;
  }

  const requestHeaders = await headers();

  return (
    !carriesScopeOrFrontHeader(requestHeaders) &&
    isOperationsSignIn(requestHeaders, process.env)
  );
}

function isStrictlyTrue(value: unknown): value is true {
  return value === true;
}

export const readOperatorAdmission = cache(
  async (): Promise<OperatorAdmission> => {
    try {
      await connection();
      const requestHeaders = await headers();

      if (carriesScopeOrFrontHeader(requestHeaders)) {
        return REFUSED;
      }

      if (
        !isOperationsAddress(
          requestHeaders,
          operationsNamesFromEnv(process.env),
        )
      ) {
        return REFUSED;
      }

      const supabase = await createClient(null);

      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        return REFUSED;
      }

      const { data, error } = await supabase.rpc("caller_is_platform_operator");

      return !error && isStrictlyTrue(data) ? ADMITTED : REFUSED;
    } catch (error) {
      unstable_rethrow(error);

      return REFUSED;
    }
  },
);
