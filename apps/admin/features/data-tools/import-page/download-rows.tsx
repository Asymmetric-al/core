import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  CORRECTION_WORDS,
  rowsDownload,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";

import { downloadRows, refusalOf } from "./import-api";
import { Notice } from "./parts";
import { isWithdrawn } from "./polling";
import { useDownload } from "./use-download";

const FILE_GROUPS = ["held", "needs_fixing", "left_out"] as const;

type Offered = "did_not_come_in" | (typeof FILE_GROUPS)[number];

const missingRows = ({ didNotComeIn, resume }: ImportAnswer) => {
  const { rows = 0, open = 0 } = didNotComeIn ?? {};

  const nextStep = resume
    ? CORRECTION_WORDS.goOnFirst
    : CORRECTION_WORDS.sendAgain;

  return {
    count: rows,
    group: "did_not_come_in" as const,
    about: CORRECTION_WORDS.rowsAfterEnd,
    next: open === 0 ? undefined : nextStep,
  };
};

const rowsOfGroups = ({ groups }: ImportAnswer, chosen: string | null) => {
  const group: Offered | undefined = FILE_GROUPS.find(
    (each) => each === chosen,
  );

  const offered: readonly string[] = group ? [group] : FILE_GROUPS;

  return {
    count: groups.reduce(
      (sum, each) => sum + (offered.includes(each.group) ? each.rows : 0),
      0,
    ),
    group,
    about: group
      ? CORRECTION_WORDS.onlyThisGroup
      : CORRECTION_WORDS.everyDownloadGroup,
    next: undefined,
  };
};

export function DownloadRows({
  view,
  chosen,
  inResults,
  onRowAccess,
}: {
  view: ImportAnswer;
  chosen: string | null;
  inResults: boolean;
  onRowAccess: (current: boolean, error?: Error | null) => void;
}) {
  const { count, group, about, next } =
    inResults && view.finishedAt
      ? missingRows(view)
      : rowsOfGroups(view, chosen);

  const revision = view.plan?.revision;

  const { busy, problem, start } = useDownload(async (_form, signal) => {
    if (revision === undefined) {
      return;
    }

    try {
      await downloadRows(view.id, revision, group, signal);
    } catch (error) {
      if (signal.aborted || !(error instanceof Error && isWithdrawn(error))) {
        throw error;
      }

      onRowAccess(false, error);
    }
  });

  if (revision === undefined || count === 0 || view.hidden || !view.prepared) {
    return null;
  }

  const refusal = refusalOf(problem ?? null);

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        variant="outline"
        size="multiline"
        disabled={busy !== undefined}
        focusableWhenDisabled
        onClick={() => {
          start("xlsx");
        }}
      >
        {busy === "xlsx"
          ? CORRECTION_WORDS.preparingDownload
          : rowsDownload(count)}
      </Button>
      {next === undefined ? null : <p className="text-sm">{next}</p>}
      <p className="text-sm text-muted-foreground">
        {about} {CORRECTION_WORDS.downloadHolds}
      </p>
      {problem ? (
        <Notice
          title={refusal?.error ?? CORRECTION_WORDS.notDownloaded}
          nextStep={refusal?.nextStep ?? CORRECTION_WORDS.downloadAgain}
        />
      ) : null}
    </div>
  );
}
