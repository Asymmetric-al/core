"use client";

import type {
  AccountingEntries,
  AskedEntry,
  EntryPosted,
} from "@asym/api/admin/accounting/entries-answer";
import { useId } from "react";
import type { RefObject } from "react";

import { checkEntry, postEntry } from "./accounting-api";
import { EntryForm } from "./entry-form";
import { PostingSteps } from "./posting-steps";

import type { EntryToPost } from "./accounting-api";
import type { Writing } from "./entry-form";
import type { Attempts } from "./use-change";
import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";

const WORDS = {
  checked: "Check this entry",
  notChecked: "The entry wasn’t checked",
  post: "Post entry",
};

const ENTRY = {
  send: postEntry,
  titles: {
    refused: "The entry wasn’t posted",
    lost: "The entry isn’t confirmed",
    saved: "The entry was posted",
  },
};

export function EntryWriter({
  writing,
  chart,
  entries,
  heading,
  unanswered,
  onPosted,
  onCancel,
}: {
  writing: Writing;
  chart: AccountingChart;
  entries: AccountingEntries;
  heading: RefObject<HTMLHeadingElement | null>;
  unanswered?: Attempts<EntryToPost>;
  onPosted: (posted: EntryPosted) => void;
  onCancel: () => void;
}) {
  const id = useId();
  const { legalEntityId } = chart;

  return (
    <PostingSteps<AskedEntry, EntryToPost>
      id={id}
      words={WORDS}
      check={(entry) => checkEntry({ legalEntityId, entry })}
      bodyOf={(entry, previewSha256) => ({
        legalEntityId,
        entry,
        previewSha256,
      })}
      rules={ENTRY}
      heading={heading}
      unanswered={unanswered}
      onPosted={onPosted}
      renderForm={(sending, problem) => (
        <EntryForm
          id={id}
          writing={writing}
          chart={chart}
          entries={entries}
          sending={sending}
          onCancel={onCancel}
        >
          {problem}
        </EntryForm>
      )}
      onCancel={onCancel}
    />
  );
}
