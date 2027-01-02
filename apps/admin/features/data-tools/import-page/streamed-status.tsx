import type { ReadImportStatus } from "@asym/api/admin/imports-migration/signed-in-import-status";

import { ReversalBadge, StatusBadge } from "./status-badge";

export async function StreamedStatus({
  read,
}: {
  read: () => ReturnType<ReadImportStatus>;
}) {
  const found = await read();

  if (found === null) {
    return null;
  }

  const { status, progress, reversalLabel } = found;

  return (
    <div className="flex min-h-12 flex-col items-start gap-2">
      <div className="flex flex-wrap gap-2">
        <StatusBadge status={status} />
        <ReversalBadge label={reversalLabel} />
      </div>
      {progress === undefined ? null : <p className="text-sm">{progress}</p>}
    </div>
  );
}
