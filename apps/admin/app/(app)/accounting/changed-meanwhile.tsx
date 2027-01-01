"use client";

import { useState } from "react";

export function useChangesSince(version: string | null) {
  const [seen, setSeen] = useState({ version, changes: 0 });

  if (version !== seen.version) {
    setSeen({
      version,
      changes: version === null || seen.version === null ? 0 : seen.changes + 1,
    });
  }

  return seen.changes;
}

export function ChangedMeanwhile({
  changes,
  says,
}: {
  changes: number;
  says: string;
}) {
  return (
    <p role="status" className="text-sm font-medium empty:sr-only">
      {changes > 0 ? <span key={changes}>{says}</span> : null}
    </p>
  );
}
