import type { ImportAnswer } from "./import-answers";
import { rowsFinished, savingRows } from "./import-words";

type Code = ImportAnswer["status"]["code"];

interface Followed {
  readonly status: { readonly code: Code };
  readonly confirmed: boolean;
  readonly plan: { readonly new: number; readonly updates: number } | null;
  readonly outcomes: Readonly<
    Record<
      "filledIn" | "kept" | "notFilledIn" | "notWritten" | "written",
      number
    >
  > & { readonly inReview?: number };
}

export interface ImportProgress {
  readonly done: number;
  readonly rows: number;
  readonly words: string | undefined;
}

export function progressOf({
  status,
  confirmed,
  plan,
  outcomes,
}: Followed): ImportProgress {
  const { written, notWritten, filledIn, notFilledIn, kept } = outcomes;

  const done =
    written +
    notWritten +
    filledIn +
    notFilledIn +
    kept -
    (outcomes.inReview ?? 0);

  const rows = plan === null ? 0 : plan.new + plan.updates;
  const say = status.code === "importing" ? savingRows : rowsFinished;

  return {
    done,
    rows,
    words: confirmed && rows > 0 ? say(done, rows) : undefined,
  };
}
