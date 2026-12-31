import { readFileSync } from "node:fs";

import { laterWorkflowReaders } from "../issue-2674/harness";

const NAME = "20270276230000_al2671_crm_kept_giving_list.sql";

const transactionOf = (file: string) => {
  const sql = readFileSync(`supabase/migrations/${file}`, "utf-8");
  const start = sql.indexOf("\nBEGIN;\n");
  const end = sql.lastIndexOf("\nCOMMIT;");

  if (start === -1 || end < start) {
    throw new Error(`${file} has no BEGIN; ... COMMIT; block`);
  }

  return sql.slice(start + "\nBEGIN;\n".length, end);
};

export const KEPT_GIVING = {
  up: transactionOf(NAME),
  down: transactionOf(`rollback_${NAME}`),
  laterDown: [
    laterWorkflowReaders.back,
    "SET LOCAL search_path TO DEFAULT;",
    ...[
      "rollback_20270357366694_al2671_missionary_named_givers.sql",
      "rollback_20270357366584_al2671_note_author_on_record.sql",
      "rollback_20270357366546_al2671_person_record_notes.sql",
      "rollback_20270357366405_al2671_r36b_task_search_without_accents.sql",
      "rollback_20270357366401_al2671_search_without_accents.sql",
    ].map(transactionOf),
  ].join("\n"),
} as const;
