import { z } from "zod";

import type { RequestSessionClient } from "../shared/request-session-client";
import type { HumanProjectionContext } from "./types";

const entityIds = z.array(z.guid());

export async function loadLegalEntityFacts(
  sessionClient: RequestSessionClient,
  revision: string,
): Promise<HumanProjectionContext["legalEntities"]> {
  const { data, error } = await sessionClient.rpc(
    "current_assignment_legal_entities",
  );

  if (error) {
    throw new Error("Unable to load the assignment's Legal Entities");
  }

  return { revision, currentRevision: revision, ids: entityIds.parse(data) };
}
