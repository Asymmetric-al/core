import { processorMoneyRow } from "./processor-money-rows";
import { foundIn } from "./reconciliation-service";
import { NOT_FOUND, readFailureOf, scopeSchema } from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { ProcessorMoney } from "./processor-money-answer";
import type { ReadResult } from "./reconciliation-service";
import type { AccountingContext } from "./service";

export async function readProcessorMoney(
  { tenantId }: Pick<AccountingContext, "tenantId">,
  database: Pick<RequestSessionClient, "rpc">,
  input: Json,
): Promise<ReadResult<ProcessorMoney>> {
  const query = scopeSchema.safeParse(input);

  if (!query.success) {
    return NOT_FOUND;
  }

  const { data, error } = await database.rpc("read_processor_money", {
    p_tenant_id: tenantId,
    p_legal_entity_id: query.data.legalEntityId ?? null,
  });

  return error ? readFailureOf(error) : foundIn(data, processorMoneyRow);
}
