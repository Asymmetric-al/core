"use client";

import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { useState } from "react";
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

  const shown =
    view?.id === importId && view.hidden === hidden ? view : undefined;

  return (
    <section className="flex flex-col gap-4">
      <ImportName
        importId={importId}
        hidden={hidden}
        name={name}
        view={shown}
      />
      <ImportSteps
        importId={importId}
        hidden={hidden}
        streamed={streamed}
        onShown={setView}
      />
    </section>
  );
}
