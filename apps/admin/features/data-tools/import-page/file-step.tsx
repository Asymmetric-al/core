import { FILE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { displayFileName } from "./display-file-name";
import { FileLetters, FileSummary } from "./file-summary";
import { HeaderRow } from "./header-row";
import { confirmLetters, readFileAgain } from "./import-api";
import { IdReport } from "./id-report";
import type { KeptRow } from "./kept-step";
import { Notice } from "./parts";
import { SheetPicker } from "./sheet-picker";
import type { PreparedFile, PreparedStepProps } from "./step-props";

const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function FileName({
  name: rawName,
  visible,
}: {
  name: string;
  visible: boolean;
}) {
  const [full, setFull] = useState(false);
  const id = useId();

  if (!visible) {
    return FILE_WORDS.hiddenName;
  }

  const name = displayFileName(rawName);
  const letters = [...segments.segment(name)].map((part) => part.segment);

  if (letters.length <= 32) {
    return <bdi>{name}</bdi>;
  }

  const short = `${letters.slice(0, 18).join("")}…${letters.slice(-10).join("")}`;

  return (
    <>
      <bdi id={id} aria-live="polite">
        {full ? name : short}
      </bdi>{" "}
      <Button
        type="button"
        size="sm"
        variant="link"
        aria-expanded={full}
        aria-controls={id}
        onClick={() => setFull(!full)}
      >
        {full ? FILE_WORDS.shortenName : FILE_WORDS.showFullName}
      </Button>
    </>
  );
}

const isUnderWay = ({ state }: PreparedFile) =>
  state === "waiting" || state === "reading";

const isQuestion = ({ state, sheets }: PreparedFile) =>
  state === "separator_needed" ||
  (state === "sheet_needed" && sheets.length > 1);

const hasNotice = (file: PreparedFile) =>
  file.advice !== null && !isUnderWay(file) && !isQuestion(file);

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
  row,
  resetsEdits,
  onReset,
  onReplace,
  children,
  ...step
}: PreparedStepProps & {
  children: ReactNode;
  file: PreparedFile;
  reading: boolean;
  revalidate: () => void;
  onRowAccess: (current: boolean) => void;
  row: KeptRow;
  resetsEdits: boolean;
  onReset: (isChosen: boolean) => void;
  onReplace: () => void;
}) {
  const { view, busy, change, newest } = step;
  const { advice, letters, separator, sheet, sheets, state, summary } = file;
  const [preview, setPreview] = useState(false);
  const fit = `${file.id}/${sheet}`;
  const [picked, setPicked] = useState({ fit, sheet: sheet ?? undefined });
  const chosen = picked.fit === fit ? picked.sheet : (sheet ?? undefined);
  useFileNews(file);

  const asksForSheet =
    !isUnderWay(file) && (sheets.length > 1 || state === "sheet_needed");

  const asksForRows =
    (state === "read" && letters === null && chosen === (sheet ?? undefined)) ||
    file.otherSeparator;

  const visible = !step.reading && !view.hidden && (!asksForRows || preview);

  const readAgain = (other?: number) => {
    if (!busy) {
      change({
        requestedRead: {
          fileId: file.id,
          ...(other !== undefined && { sheet: other }),
        },
        same: `read/${view.revision}/${file.id}/${file.readRevision}/${other}`,
        carryOut: async (operationId) =>
          await readFileAgain(
            {
              importId: view.id,
              operationId: operationId(0),
              expectedRevision: await newest(),
              readRevision: file.readRevision,
            },
            file.id,
            other === undefined ? undefined : { sheet: other },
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
            {file.name === null ? (
              FILE_WORDS.hiddenName
            ) : (
              <FileName name={file.name} visible={visible} />
            )}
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
      {advice === null || isQuestion(file) ? null : (
        <FileNews
          file={file}
          advice={advice}
          busy={busy}
          onReadAgain={() => {
            readAgain();
          }}
        />
      )}
      {summary === null ? null : (
        <FileSummary sheet={sheet} summary={summary} />
      )}
      {asksForSheet ? (
        <SheetPicker
          file={file}
          chosen={chosen}
          busy={busy}
          onChoose={(next) => {
            setPicked({ fit, sheet: next });
          }}
          onRead={readAgain}
        />
      ) : null}
      {!step.reading && !view.hidden ? (
        <IdReport
          report={step.prepared.idReport ?? []}
          workbook={file.sheet !== null}
        />
      ) : null}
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
      {asksForRows ? (
        <HeaderRow
          key={`${fit}/${separator}`}
          {...step}
          onPreview={setPreview}
          file={file}
          row={row}
          resetsEdits={resetsEdits}
          onReset={onReset}
        >
          {children}
        </HeaderRow>
      ) : null}
    </div>
  );
}
