"use client";

import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { useCallback, useState } from "react";
import type { ReactNode } from "react";

import { ImportName } from "./import-name";
import { ImportSteps } from "./import-steps";

export function ImportPage({
  importId,
  hidden,
  name,
  streamed,
}: {
  importId: string;
  hidden: boolean;
  name: string | null;
  streamed?: ReactNode;
}) {
  const [view, setView] = useState<ImportAnswer>();
  const [hiddenId, setHiddenId] = useState<string>();
  const [newest, setNewest] = useState<Pick<ImportAnswer, "id" | "name">>();
  const isHidden = hidden || hiddenId === importId;

  if (newest !== undefined && (hidden || newest.id !== importId)) {
    setNewest(undefined);
  }

  const show = useCallback((next: ImportAnswer | undefined) => {
    setView(next);

    if (next !== undefined) {
      setHiddenId(next.hidden ? next.id : undefined);
      setNewest({ id: next.id, name: next.name });
    }
  }, []);

  const hide = useCallback(() => {
    setHiddenId(importId);
  }, [importId]);

  const shown =
    view?.id === importId && view.hidden === hidden ? view : undefined;

  return (
    <section className="flex flex-col gap-4">
      <ImportName
        importId={importId}
        hidden={hidden}
        name={isHidden ? null : (newest?.name ?? name)}
        view={shown}
      />
      <ImportSteps
        importId={importId}
        hidden={hidden}
        streamed={streamed}
        onShown={show}
        onHidden={hide}
      />
    </section>
  );
}
