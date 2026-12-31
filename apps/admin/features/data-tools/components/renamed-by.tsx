import { LIST_WORDS } from "@asym/api/admin/imports-migration/import-list-words";
import type { Renamed } from "@asym/api/admin/imports-migration/import-list-words";

export function RenamedBy({
  renamed,
}: {
  renamed: Renamed | null | undefined;
}) {
  return renamed ? (
    <p className="text-sm font-normal wrap-anywhere text-muted-foreground">
      {LIST_WORDS.renamedBy} <bdi>{renamed.by}</bdi>, {renamed.when}
    </p>
  ) : null;
}
