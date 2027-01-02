"use client";

import type {
  AccountingEntries,
  AskedEntry,
  EntryPosted,
} from "@asym/api/admin/accounting/entries-answer";
import { useId } from "react";
import type { RefObject } from "react";

import { checkEntry, postEntry } from "./accounting-api";
import { ENTRY_STEPS, ENTRY_TITLES } from "./entries-words";
import { EntryForm } from "./entry-form";
import { PostingSteps } from "./posting-steps";

import type { EntryToPost } from "./accounting-api";
import type { Writing } from "./entry-form";
import type { Attempts } from "./use-change";
import type { AccountingChart } from "@asym/api/admin/accounting/chart-answer";

const ENTRY = { send: postEntry, titles: ENTRY_TITLES };

export function EntryWriter({
  writing,
  chart,
  entries,
  heading,
  unanswered,
  onPosted,
  onCancel,
  onOpen,
}: {
  writing: Writing;
  chart: AccountingChart;
  entries: AccountingEntries;
  heading: RefObject<HTMLHeadingElement | null>;
  unanswered?: Attempts<EntryToPost>;
  onPosted: (posted: EntryPosted) => void;
  onCancel: () => void;
  onOpen?: (entryId: string) => void;
}) {
  const id = useId();
  const { legalEntityId } = chart;

  return (
    <PostingSteps<AskedEntry, EntryToPost>
      id={id}
      words={ENTRY_STEPS}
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
      onOpen={onOpen}
    />
  );
}
