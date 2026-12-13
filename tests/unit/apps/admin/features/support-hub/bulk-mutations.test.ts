import { describe, expect, it, vi } from "vitest";

import { UnknownOutcomeError } from "../../../../../../apps/admin/features/mission-control/route-answer";
import { SupportWriteHeld } from "../../../../../../apps/admin/features/support-hub/lib/api-client";
import {
  describeBulkReport,
  runBulkMutations,
} from "../../../../../../apps/admin/features/support-hub/lib/bulk-mutations";

const MAY_HAVE_BEEN_MADE = "The change may have been made.";
const HELD = "An earlier change here may have been made.";
const FAILURE = "Could not mark every conversation resolved.";
const SUCCESS = "Marked 3 conversations resolved.";

function outcomes(...results: Array<"made" | "unknown" | "refused" | "held">) {
  return runBulkMutations(results, async (result) => {
    if (result === "unknown") {
      throw new UnknownOutcomeError(MAY_HAVE_BEEN_MADE);
    }

    if (result === "held") {
      throw new SupportWriteHeld(HELD);
    }

    if (result === "refused") {
      throw new Error("The Support Hub refused this change.");
    }

    return result;
  });
}

describe("runBulkMutations", () => {
  it("reports partial failures without dropping successful rows", async () => {
    const mutate = vi.fn(async (id: string) => {
      if (id === "row-2") {
        throw new Error("row failed");
      }

      return id;
    });

    const report = await runBulkMutations(["row-1", "row-2", "row-3"], mutate);

    expect(mutate).toHaveBeenCalledTimes(3);
    expect(report).toMatchObject({
      total: 3,
      succeeded: 2,
      failed: 1,
    });
    expect(report.firstError?.message).toBe("row failed");
  });

  it("counts the changes that may have been made apart from the refused ones", async () => {
    await expect(outcomes("made", "unknown", "refused")).resolves.toMatchObject(
      {
        total: 3,
        succeeded: 1,
        failed: 2,
        unknown: 1,
      },
    );
  });

  it("counts a row never sent because an earlier change to it is held apart from the changes that may have been made (red: it was counted as a change that may have been made)", async () => {
    await expect(
      outcomes("made", "unknown", "held", "refused"),
    ).resolves.toMatchObject({
      total: 4,
      succeeded: 1,
      failed: 3,
      unknown: 1,
      held: 1,
    });
  });
});

describe("what a bulk change says when some outcomes are unknown (red: it said the change could not be made to every conversation)", () => {
  it("says which conversations may have been changed, which were changed and which were refused", async () => {
    const said = describeBulkReport(
      await outcomes("made", "unknown", "refused"),
      SUCCESS,
      FAILURE,
    );

    expect(said).toEqual({
      tone: "warning",
      message:
        "The change may have been made to 1 conversation: what is stored is being read again, so check before you try again. It was made to 1 conversation. It could not be made to 1 conversation.",
    });
  });

  it("says the change may have been made, never that it failed, when no conversation answered", async () => {
    const said = describeBulkReport(
      await outcomes("unknown", "unknown"),
      SUCCESS,
      FAILURE,
    );

    expect(said).toEqual({
      tone: "warning",
      message:
        "The change may have been made to 2 conversations: what is stored is being read again, so check before you try again.",
    });
  });

  it("says a row held for an earlier change was not sent, never that this change may have been made to it (red: it said the change may have been made to it)", async () => {
    expect(
      describeBulkReport(await outcomes("held", "held"), SUCCESS, FAILURE),
    ).toEqual({
      tone: "warning",
      message:
        "It was not sent for 2 conversations: an earlier change there may have been made and is being read again, so check before you try again.",
    });
    expect(
      describeBulkReport(
        await outcomes("made", "unknown", "held", "refused"),
        SUCCESS,
        FAILURE,
      ),
    ).toEqual({
      tone: "warning",
      message:
        "The change may have been made to 1 conversation: what is stored is being read again, so check before you try again. It was not sent for 1 conversation: an earlier change there may have been made and is being read again, so check before you try again. It was made to 1 conversation. It could not be made to 1 conversation.",
    });
  });

  it("keeps its words when every outcome is known", async () => {
    expect(
      describeBulkReport(await outcomes("made", "made"), SUCCESS, FAILURE),
    ).toEqual({ tone: "success", message: SUCCESS });
    expect(
      describeBulkReport(await outcomes("made", "refused"), SUCCESS, FAILURE),
    ).toEqual({ tone: "warning", message: `${FAILURE} 1/2 succeeded.` });
    expect(
      describeBulkReport(await outcomes("refused"), SUCCESS, FAILURE),
    ).toEqual({
      tone: "error",
      message: "The Support Hub refused this change.",
    });
    expect(describeBulkReport(await outcomes(), SUCCESS, FAILURE)).toBeNull();
  });
});
