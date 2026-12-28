import { FILE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useRef } from "react";

import { FileLetters, FileSummary } from "./file-summary";
import { HeaderRow } from "./header-row";
import { confirmLetters, readFileAgain } from "./import-api";
import { IdReport } from "./id-report";
import type { RowDraft } from "./kept-step";
import { Notice } from "./parts";
import type { PreparedFile, PreparedStepProps } from "./step-props";

const isUnderWay = ({ state }: PreparedFile) =>
  state === "waiting" || state === "reading";

const hasNotice = (file: PreparedFile) =>
  file.advice !== null &&
  !isUnderWay(file) &&
  file.state !== "separator_needed";

function useFileNews(file: PreparedFile) {
  const announce = useStatusAnnouncer();
  const { id, state, advice } = file;
  const known = useRef({ id, state });

  useEffect(() => {
    const before = known.current;
    known.current = { id, state };

    if (before.id === id && before.state !== state && !hasNotice(file)) {
      announce(
        advice === null
          ? FILE_WORDS.wasRead
          : `${advice.happened} ${advice.nextStep}`,
      );
    }
  }, [advice, announce, file, id, state]);
}

function FileNews({
  file,
  advice: { happened, nextStep },
  busy,
  onReadAgain,
}: Pick<PreparedStepProps, "busy"> & {
  file: PreparedFile;
  advice: NonNullable<PreparedFile["advice"]>;
  onReadAgain: () => void;
}) {
  if (isUnderWay(file)) {
    return (
      <div className="text-sm">
        <p className="font-medium">{happened}</p>
        <p className="text-muted-foreground">{nextStep}</p>
      </div>
    );
  }

  return (
    <Notice title={happened} nextStep={nextStep}>
      {file.readAgain ? (
        <Button
          type="button"
          variant="outline"
          size="multiline"
          className="mt-2"
          aria-disabled={busy ? true : undefined}
          onClick={onReadAgain}
        >
          {FILE_WORDS.readAgain}
        </Button>
      ) : null}
    </Notice>
  );
}

export function FileStep({
  file,
  kept,
  onKeep,
  onReplace,
  ...step
}: PreparedStepProps & {
  file: PreparedFile;
  kept: RowDraft | undefined;
  onKeep: (row: RowDraft) => void;
  onReplace: () => void;
}) {
  const { view, busy, change } = step;
  const { advice, letters, separator, state, summary } = file;
  useFileNews(file);

  const readAgain = () => {
    if (!busy) {
      change({
        requestedRead: { fileId: file.id },
        same: `read/${view.revision}/${file.id}/${file.readRevision}`,
        carryOut: async (operationId) =>
          await readFileAgain(
            {
              importId: view.id,
              operationId: operationId(0),
              expectedRevision: view.revision,
              readRevision: file.readRevision,
            },
            file.id,
          ),
      });
    }
  };

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-sm wrap-anywhere">
          <span className="font-medium">{FILE_WORDS.yourFile}</span>{" "}
          <span className="text-muted-foreground">
            {file.name ?? FILE_WORDS.hiddenName}
          </span>
        </p>
        <Button
          type="button"
          variant="outline"
          size="multiline"
          onClick={onReplace}
        >
          {FILE_WORDS.replace}
        </Button>
      </div>
      {advice === null || state === "separator_needed" ? null : (
        <FileNews
          file={file}
          advice={advice}
          busy={busy}
          onReadAgain={readAgain}
        />
      )}
      {summary === null ? null : <FileSummary summary={summary} />}
      <IdReport report={step.prepared.idReport ?? []} />
      {letters === null ? null : (
        <FileLetters
          samples={letters.samples}
          busy={busy}
          onConfirm={() => {
            change({
              same: `letters/${file.id}`,
              carryOut: async () => await confirmLetters(view.id, file.id),
            });
          }}
        />
      )}
      {(state === "read" && letters === null) || file.otherSeparator ? (
        <HeaderRow
          key={`${file.id}/${separator}`}
          {...step}
          file={file}
          kept={kept}
          onKeep={onKeep}
        />
      ) : null}
    </div>
  );
}
