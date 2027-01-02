"use client";

import { useState } from "react";

export function useChangesSince(version: string | null, form = "") {
  const [seen, setSeen] = useState({ version, form, changes: 0 });

  if (version !== seen.version || form !== seen.form) {
    const isNew =
      version === null || seen.version === null || form !== seen.form;

    setSeen({ version, form, changes: isNew ? 0 : seen.changes + 1 });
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
