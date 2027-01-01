import { bookChangesRow } from "./book-changes-rows";
import { NOT_FOUND, readOf, scopeSchema } from "./service-answers";

import type { Json } from "@asym/database/types";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { BookChanges } from "./book-changes-answer";
import type { AccountingContext } from "./service";
import type { FoundResult } from "./service-answers";

export function createBookChangesService(
  context: AccountingContext,
  database: Pick<RequestSessionClient, "rpc">,
) {
  return {
    async getBookChanges(input: Json): Promise<FoundResult<BookChanges>> {
      const scope = scopeSchema.safeParse(input);

      if (!scope.success) {
        return NOT_FOUND;
      }

      return readOf(
        await database.rpc("read_accounting_book_changes", {
          p_tenant_id: context.tenantId,
          p_legal_entity_id: scope.data.legalEntityId ?? null,
        }),
        bookChangesRow,
      );
    },
  };
}
