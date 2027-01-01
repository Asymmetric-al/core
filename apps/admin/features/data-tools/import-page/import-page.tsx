"use client";

import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { useCallback, useState } from "react";
import type { ReactNode } from "react";

import { ImportName } from "./import-name";
import { ImportSteps } from "./import-steps";
import type { ImportRead } from "./import-turns";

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
  const [read, setRead] = useState<ImportRead>();
  const [hiddenId, setHiddenId] = useState<string>();
  const [newest, setNewest] = useState<Pick<ImportAnswer, "id" | "name">>();
  const isHidden = hidden || hiddenId === importId;

  if (newest !== undefined && (hidden || newest.id !== importId)) {
    setNewest(undefined);
  }

  const show = useCallback((next: ImportRead | undefined) => {
    setRead(next);

    if (next !== undefined) {
      const { view } = next;
      setHiddenId(view.hidden ? view.id : undefined);
      setNewest({ id: view.id, name: view.name });
    }
  }, []);

  const hide = useCallback(() => {
    setHiddenId(importId);
  }, [importId]);

  const shown =
    read?.view.id === importId && read.view.hidden === hidden
      ? read
      : undefined;

  return (
    <section className="flex flex-col gap-4">
      <ImportName
        importId={importId}
        hidden={hidden}
        isHidden={isHidden}
        name={isHidden ? null : (newest?.name ?? name)}
        read={shown}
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
