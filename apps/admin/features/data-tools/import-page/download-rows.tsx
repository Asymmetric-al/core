import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect, useRef, useState } from "react";
import { downloadRows, refusalOf } from "./import-api";
import { Notice } from "./parts";
import { isWithdrawn } from "./polling";

export function DownloadRows({
  view,
  chosen,
  onRowAccess,
}: {
  view: ImportAnswer;
  chosen: string | null;
  onRowAccess: (current: boolean) => void;
}) {
  const [problem, setProblem] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);

  const group =
    chosen === "held" || chosen === "needs_fixing" || chosen === "left_out"
      ? chosen
      : undefined;

  const count = view.groups.reduce(
    (sum, each) =>
      sum +
      ((
        group
          ? each.group === group
          : ["held", "needs_fixing", "left_out"].includes(each.group)
      )
        ? each.rows
        : 0),
    0,
  );

  const revision = view.plan?.revision;
  useEffect(() => () => active.current?.abort(), []);

  if (!revision || !count || view.hidden || !view.prepared) {
    return null;
  }

  const begin = async () => {
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setProblem(undefined);

    try {
      await downloadRows(view.id, revision, group, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) {
        return;
      }

      if (error instanceof Error && isWithdrawn(error)) {
        onRowAccess(false);
      } else {
        setProblem(
          error instanceof Error ? error : new Error("Download failed"),
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const refusal = refusalOf(problem ?? null);

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        variant="outline"
        size="multiline"
        disabled={busy}
        onClick={begin}
      >
        {busy
          ? "Preparing download…"
          : `Download ${count.toLocaleString("en-US")} ${count === 1 ? "row" : "rows"}`}
      </Button>
      <p className="text-sm text-muted-foreground">
        {group
          ? "Only rows in this group."
          : "Includes rows that need fixing, were left out or are held for review."}{" "}
        The spreadsheet contains only file values and a reason for each row.
      </p>
      {problem ? (
        <Notice
          title={refusal?.error ?? "The rows couldn’t be downloaded."}
          nextStep={refusal?.nextStep ?? "Try the download again."}
        />
      ) : null}
    </div>
  );
}
