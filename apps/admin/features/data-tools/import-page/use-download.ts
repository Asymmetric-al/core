import { useEffect, useRef, useState } from "react";

const NOT_NAMED = new Error("Download failed");

export type DownloadForm = "csv" | "xlsx";

export function useDownload(
  run: (form: DownloadForm, signal: AbortSignal) => Promise<void>,
) {
  const [problem, setProblem] = useState<Error>();
  const [busy, setBusy] = useState<DownloadForm>();
  const active = useRef<AbortController | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  const begin = async (form: DownloadForm) => {
    const controller = new AbortController();
    active.current = controller;
    setBusy(form);
    setProblem(undefined);

    try {
      await run(form, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        setProblem(error instanceof Error ? error : NOT_NAMED);
      }
    } finally {
      setBusy(undefined);
    }
  };

  return {
    busy,
    problem,
    start: (form: DownloadForm) => {
      begin(form).catch(() => undefined);
    },
  };
}
