import { describe, expect, it } from "vitest";

import {
  admissionSummary,
  applyRequest,
  describeOperation,
  issueControl,
} from "../src/components/console-requests";

import type { ProposedOperation } from "../src/lib/factory";

function operation(
  kind: ProposedOperation["kind"],
  {
    issue = 0,
    issues = [],
    endState = "unchanged",
  }: Partial<Pick<ProposedOperation, "issue" | "issues" | "endState">> = {},
): ProposedOperation {
  return { kind, issue, issues, endState, reason: "Samson's reason" };
}

describe("admission reason summary", () => {
  it.each([
    ['{"summary":"Admitted from the scope"}', "Admitted from the scope"],
    ['{"summary":"Kept","by":"selector","rank":3}', "Kept"],
    ['{"summary":"  padded  "}', "  padded  "],
  ])("reads the summary of %s", (raw, summary) => {
    expect(admissionSummary(raw)).toBe(summary);
  });

  it.each([
    "Plain text reason",
    "",
    "{not json",
    '{"summary":"   "}',
    '{"summary":""}',
    '{"summary":7}',
    '{"summary":null}',
    '{"reason":"no summary"}',
    '["summary"]',
    "null",
    "42",
    '"summary"',
    "true",
  ])("leaves %j to be shown as written", (raw) => {
    expect(admissionSummary(raw)).toBeNull();
  });
});

describe("issue control request", () => {
  it("omits the reason key when no reason was typed", () => {
    expect(JSON.stringify(issueControl(12, "hold", ""))).toBe(
      '{"kind":"issue","issue":12,"action":"hold"}',
    );
  });

  it("adds the typed reason after the action", () => {
    expect(JSON.stringify(issueControl(12, "retry", "flaky check"))).toBe(
      '{"kind":"issue","issue":12,"action":"retry","reason":"flaky check"}',
    );
  });
});

describe("proposal apply request", () => {
  it("sends only the conversation and message when nothing else applies", () => {
    expect(
      JSON.stringify(
        applyRequest("chat-1", "req-1", {
          priority: null,
          endState: null,
          confirmed: false,
        }),
      ),
    ).toBe('{"conversation":"chat-1","message":"req-1"}');
  });

  it("keeps a zero priority and orders every optional field", () => {
    expect(
      JSON.stringify(
        applyRequest("chat-1", "req-1", {
          priority: 0,
          endState: "MERGED",
          confirmed: true,
        }),
      ),
    ).toBe(
      '{"conversation":"chat-1","message":"req-1","priority":0,"endState":"MERGED","confirmed":true}',
    );
  });

  it("adds the end state without a priority or confirmation", () => {
    expect(
      JSON.stringify(
        applyRequest("chat-1", "req-1", {
          priority: null,
          endState: "PR_READY",
          confirmed: false,
        }),
      ),
    ).toBe('{"conversation":"chat-1","message":"req-1","endState":"PR_READY"}');
  });
});

describe("proposed operation description", () => {
  it.each([
    ["hold", "Hold issue #5"],
    ["release", "Release issue #5"],
    ["retry", "Retry issue #5"],
    ["reopen", "Reopen issue #5"],
  ] as const)("describes %s on a named issue", (kind, text) => {
    expect(describeOperation(operation(kind, { issue: 5 }), null)).toBe(text);
  });

  it.each([
    ["hold", "Hold issue (no issue named)"],
    ["release", "Release issue (no issue named)"],
    ["retry", "Retry issue (no issue named)"],
    ["reopen", "Reopen issue (no issue named)"],
    ["reprioritize", "Reprioritize issue (no issue named)"],
  ] as const)("describes %s without an issue", (kind, text) => {
    expect(describeOperation(operation(kind), null)).toBe(text);
  });

  it("describes a reprioritize on a named issue", () => {
    expect(
      describeOperation(operation("reprioritize", { issue: 7 }), null),
    ).toBe("Reprioritize issue #7");
  });

  it.each([
    [[3, 4], "MERGED", null, "Assign scope #3, #4 → MERGED"],
    [
      [3],
      "unchanged",
      "PR_READY",
      "Assign scope #3 → PR_READY (current end state)",
    ],
    [[3], "unchanged", null, "Assign scope #3 → an end state you choose"],
    [[], "PR_READY", "MERGED", "Assign scope (no issues named) → PR_READY"],
  ] as const)(
    "describes assign-scope %j to %s with current end %s",
    (issues, endState, current, text) => {
      expect(
        describeOperation(
          operation("assign-scope", { issues: [...issues], endState }),
          current,
        ),
      ).toBe(text);
    },
  );

  it.each([
    ["pause-intake", "Pause intake"],
    ["resume-intake", "Resume intake"],
    ["drain", "Drain the factory"],
    ["stop", "Stop the factory"],
    ["resume", "Resume the factory"],
    ["hold-merge", "Hold merges"],
    ["release-merge", "Release the merge hold"],
  ] as const)("describes the factory operation %s", (kind, text) => {
    expect(describeOperation(operation(kind, { issue: 9 }), "MERGED")).toBe(
      text,
    );
  });
});
