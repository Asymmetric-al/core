import type { PostgrestError } from "@supabase/supabase-js";
import type { z } from "zod";

import { SupportHubDbError } from "./adapter/db-error";
import {
  getSupportHubRequestSessionClient,
  getSupportHubRequestTenantId,
} from "./request-context";
import type { RequestSessionClient } from "../../shared/request-session-client";

export type SupportCommandPorts = {
  session: RequestSessionClient;
  tenantId: string;
};

export function supportCommandPorts(): SupportCommandPorts {
  const session = getSupportHubRequestSessionClient();
  const tenantId = getSupportHubRequestTenantId();

  if (!session || !tenantId) {
    throw new Error("SUPPORT_HUB_SESSION_REQUIRED");
  }

  return { session, tenantId };
}

export class SupportConflictError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "SupportConflictError";
    this.code = code;
  }
}

export function assignmentOutdated() {
  return new SupportConflictError(
    "assignment_outdated",
    "This page is out of date. Reload it, then assign the conversation again.",
  );
}

export function commandAnswer<Schema extends z.ZodType>(
  command: string,
  schema: Schema,
  { data, error }: { data: unknown; error: PostgrestError | null },
): z.output<Schema> {
  if (error) {
    throw new SupportHubDbError(`${command}: ${error.message}`, error.code);
  }

  const answer = schema.safeParse(data);

  if (!answer.success) {
    throw new SupportHubDbError(`${command}: unreadable answer`);
  }

  return answer.data;
}
