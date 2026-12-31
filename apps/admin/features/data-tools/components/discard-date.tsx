import type { DiscardNotice } from "@asym/api/admin/imports-migration/import-list-answer";
import { discardDate } from "@asym/api/admin/imports-migration/import-list-words";

export function DiscardDate({ notice }: { notice: DiscardNotice | undefined }) {
  return notice ? (
    <p className="text-sm wrap-anywhere text-muted-foreground">
      {discardDate(notice)}
    </p>
  ) : null;
}
