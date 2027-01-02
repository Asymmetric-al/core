"use client";

import { useCallback, useRef, useState } from "react";

export function useResultLine(scope: string) {
  const ref = useRef<HTMLDivElement>(null);

  const [line, setLine] = useState<{
    text: string;
    scopes: readonly string[];
  } | null>(null);

  if (line !== null && !line.scopes.includes(scope)) {
    setLine(null);
  }

  const say = useCallback(
    (text: string, nextScope = scope) =>
      setLine({ text, scopes: [scope, nextScope] }),
    [scope],
  );

  return { ref, text: line?.text ?? "", say };
}

export type ResultLine = ReturnType<typeof useResultLine>;
