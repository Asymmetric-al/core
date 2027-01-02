import type { JsonObject } from "@asym/database/types";
import { expect } from "vitest";

import { unansweredPostings } from "../../../../apps/admin/app/(app)/accounting/unanswered-postings";
import { readText } from "../issue-2681/postgres-result";

const reviewed = ({
  p_command_id: _id,
  p_correlation_id: _trace,
  p_review_sha256,
  p_preview_sha256,
  ...words
}: JsonObject) => ({
  ...words,
  previewSha256: readText(p_preview_sha256 ?? p_review_sha256),
});

export function lostPosting(before: JsonObject) {
  const tries = unansweredPostings<ReturnType<typeof reviewed>>();
  const body = reviewed(before);
  const { commandId } = tries.next(body);

  return {
    first: { ...before, p_command_id: commandId },
    retry: (after: JsonObject) => {
      tries.lose(body);
      const again = reviewed(after);
      const next = tries.next(again);
      expect(next).toEqual({ commandId, unsure: true });

      return { ...after, p_command_id: next.commandId };
    },
    retryOriginal: () => {
      tries.lose(body);
      const stale = { ...body, previewSha256: "" };
      const original = tries.pending(stale);
      expect(original).toEqual(body);

      return {
        ...before,
        p_command_id: tries.next(stale).commandId,
        p_review_sha256: readText(original?.previewSha256),
      };
    },
  };
}
