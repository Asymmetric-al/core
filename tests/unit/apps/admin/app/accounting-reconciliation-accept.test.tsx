// @vitest-environment jsdom
import { fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { EXCEPTION_NEEDS_AUTHORITY } from "../../../../../packages/api/src/admin/accounting/close-answer";
import { EVIDENCE_CHANGED_AGAIN } from "../../../../../packages/api/src/admin/accounting/reconciliation-answer";
import type { BankEvidence } from "../../../../../packages/api/src/admin/accounting/reconciliation-answer";
import { ENTITY } from "./accounting-chart-fixture";
import {
  DEPOSIT,
  EVIDENCE,
  FINISHED,
  WORK,
} from "./accounting-reconciliation-fixture";
import {
  answers,
  click,
  commands,
  endPage,
  json,
  lastSent,
  lost,
  one,
  refused,
  reload,
  saved,
  startPage,
  type,
  work,
} from "./accounting-reconciliation-harness";

beforeEach(startPage);

afterEach(endPage);

const ACCEPT = "Accept this change";

const WHY = "Why do you accept it?";

const REASON = "The bank only corrected the wording.";

const AGAIN = "I checked the rows listed above again.";

const evidence = (extra: Partial<BankEvidence> = {}) =>
  json({
    state: "found",
    found: {
      ...EVIDENCE,
      closedMonth: "2026-02-01",
      mayAccept: true,
      ...extra,
    },
  });

const changedAgain = (sha = "d", description = "Replacement") =>
  evidence({
    changesSha256: sha.repeat(64),
    found: 2,
    items: [
      ...EVIDENCE.items,
      {
        observationId: "second",
        change: "added",
        date: "2026-02-07",
        amountCents: 7123,
        description,
      },
    ],
  });

const accepted = (
  extra: Partial<BankEvidence["exceptions"][number]> = {},
): BankEvidence["exceptions"][number] => ({
  sequence: 1,
  reason: REASON,
  acceptedAt: "2026-03-20T10:00:00Z",
  acceptedByName: "Ada Finance",
  commandId: "aaaaaaaa-0000-4000-8000-000000000001",
  countsNow: true,
  ...extra,
});

const open = async () => await work("finish", "This one is finished");

async function written() {
  const view = await open();
  await view.findByRole("button", { name: ACCEPT });
  click(view, ACCEPT);
  type(view, WHY, REASON);

  return view;
}

const storedNow = () =>
  evidence({
    isAccepted: true,
    exceptions: [accepted({ commandId: commands()[0] ?? "" })],
  });

describe("AL-3702: bank evidence that changed after a month closed for good", () => {
  beforeEach(() => {
    answers.one = one(
      {
        canReopen: false,
        evidenceChanges: [
          {
            observationId: DEPOSIT,
            change: "gone",
            date: "2026-02-05",
            amountCents: 35_050,
            description: "Deposit",
          },
        ],
      },
      FINISHED,
    );
    answers.evidence = evidence();
  });

  it("names both ways: reopen the month, or accept the change with a reason", async () => {
    const view = await open();
    await view.findByText(
      "February 2026 is closed for good, so there are two ways. Reopen that month under “Periods”, then this reconciliation, and put it right. Or accept the change with a reason: the month stays closed, and later reconciliations count again.",
    );
    expect(view.queryByLabelText(WHY)).toBeNull();
  });

  it("sends the change that the person saw, with their reason, and shows who accepted it", async () => {
    const view = await written();
    answers.evidence = async (url) => await storedNow()(url);
    click(view, ACCEPT);
    await view.findByText("The bank evidence changed, and it was accepted");
    expect(lastSent()).toStrictEqual({
      path: "evidence",
      body: {
        legalEntityId: ENTITY,
        reconciliationId: WORK,
        expectedRevision: 4,
        changesSha256: "c".repeat(64),
        reason: REASON,
      },
    });
    expect(view.getByText("The change was accepted")).toBeTruthy();
    const list = view.getByRole("list", { name: "What was accepted" });
    expect(list.textContent).toContain("by Ada Finance");
    expect(list.textContent).toContain(REASON);
    expect(view.queryByRole("button", { name: ACCEPT })).toBeNull();
  });

  it("asks for a reason first", async () => {
    const view = await open();
    await view.findByRole("button", { name: ACCEPT });
    click(view, ACCEPT);
    click(view, ACCEPT);
    await view.findByText("This can’t be saved yet");
    expect(commands()).toHaveLength(0);
  });

  it("keeps the reason when the evidence changed again, and sends the new change once it was checked", async () => {
    const view = await written();
    answers.write = refused("stale", EVIDENCE_CHANGED_AGAIN);
    answers.evidence = changedAgain();
    click(view, ACCEPT);
    await view.findByText(EVIDENCE_CHANGED_AGAIN);
    expect(view.getByLabelText(WHY)).toHaveProperty("value", REASON);
    expect(view.getByText(/Replacement/u).textContent).toContain("$71.23");
    answers.write = saved;
    click(view, ACCEPT);
    await view.findByText("This can’t be saved yet");
    expect(commands()).toHaveLength(1);
    fireEvent.click(view.getByRole("checkbox", { name: AGAIN }));
    click(view, ACCEPT);
    await waitFor(() => {
      expect(commands()).toHaveLength(2);
    });
    expect(lastSent().body).toMatchObject({ changesSha256: "d".repeat(64) });
  });

  it("never sends a change that arrived while the person was writing, until they checked it", async () => {
    const view = await written();
    expect(view.queryByRole("checkbox", { name: AGAIN })).toBeNull();
    answers.evidence = changedAgain();
    await reload();
    await view.findByText(/Replacement/u);
    click(view, ACCEPT);
    await view.findByText("This can’t be saved yet");
    expect(commands()).toHaveLength(0);
    expect(
      view.getByText(/The bank evidence changed while you were writing/u),
    ).toBeTruthy();
    expect(view.getByLabelText(WHY)).toHaveProperty("value", REASON);

    fireEvent.click(view.getByRole("checkbox", { name: AGAIN }));
    answers.evidence = changedAgain("e", "Third");
    await reload();
    await view.findByText(/Third/u);
    expect(
      view.getByRole("checkbox", { name: AGAIN }).getAttribute("aria-checked"),
    ).toBe("false");
    click(view, ACCEPT);
    expect(commands()).toHaveLength(0);

    fireEvent.click(view.getByRole("checkbox", { name: AGAIN }));
    click(view, ACCEPT);
    await waitFor(() => {
      expect(commands()).toHaveLength(1);
    });
    expect(lastSent().body).toMatchObject({
      changesSha256: "e".repeat(64),
      reason: REASON,
    });
  });

  it("asks again when the first change comes back after another one was shown", async () => {
    const view = await written();
    answers.evidence = changedAgain();
    await reload();
    await view.findByText(/Replacement/u);
    fireEvent.click(view.getByRole("checkbox", { name: AGAIN }));
    type(view, WHY, "The replacement is the same deposit.");
    answers.evidence = evidence();
    await reload();
    await waitFor(() => {
      expect(view.queryByText(/Replacement/u)).toBeNull();
    });
    click(view, ACCEPT);
    await view.findByText("This can’t be saved yet");
    expect(commands()).toHaveLength(0);
    fireEvent.click(view.getByRole("checkbox", { name: AGAIN }));
    click(view, ACCEPT);
    await waitFor(() => {
      expect(commands()).toHaveLength(1);
    });
    expect(lastSent().body).toMatchObject({ changesSha256: "c".repeat(64) });
  });

  it("starts clean after Cancel", async () => {
    const view = await written();
    answers.evidence = changedAgain();
    await reload();
    await view.findByRole("checkbox", { name: AGAIN });
    click(view, "Cancel");
    click(view, ACCEPT);
    expect(view.queryByRole("checkbox", { name: AGAIN })).toBeNull();
    type(view, WHY, REASON);
    click(view, ACCEPT);
    await waitFor(() => {
      expect(commands()).toHaveLength(1);
    });
    expect(lastSent().body).toMatchObject({ changesSha256: "d".repeat(64) });
  });

  it("asks nothing more when a reload brings the same change", async () => {
    const view = await written();
    await reload();
    expect(view.queryByRole("checkbox", { name: AGAIN })).toBeNull();
    click(view, ACCEPT);
    await waitFor(() => {
      expect(commands()).toHaveLength(1);
    });
    expect(lastSent().body).toMatchObject({ changesSha256: "c".repeat(64) });
  });

  it("repeats a lost request with the same number", async () => {
    const view = await written();
    answers.write = lost;
    click(view, ACCEPT);
    await view.findByText("Accepting the change isn’t confirmed");
    answers.write = saved;
    answers.evidence = async (url) => await storedNow()(url);
    click(view, ACCEPT);
    await view.findByText("The change was accepted");
    const [first, second] = commands();
    expect(second).toBe(first);
  });

  it("asks again for a change that came after an accepted one, and keeps the earlier reason", async () => {
    answers.evidence = evidence({
      exceptions: [accepted({ countsNow: false })],
    });
    const view = await open();
    await view.findByRole("button", { name: ACCEPT });
    expect(
      view.getByRole("list", { name: "What was accepted" }).textContent,
    ).toContain("The bank evidence changed again since.");
  });

  it("tells a person who may not accept it who may", async () => {
    answers.evidence = evidence({ mayAccept: false });
    const view = await open();
    await view.findByText(EXCEPTION_NEEDS_AUTHORITY);
    expect(view.queryByRole("button", { name: ACCEPT })).toBeNull();
  });

  it("offers nothing while no month it covers is closed for good", async () => {
    answers.evidence = evidence({ closedMonth: null });
    const view = await open();
    await view.findByText(/so it doesn’t count as reconciled/u);
    expect(view.queryByRole("button", { name: ACCEPT })).toBeNull();
    expect(view.queryByText(EXCEPTION_NEEDS_AUTHORITY)).toBeNull();
  });

  it("lets a failed read be tried again", async () => {
    answers.evidence = json({ error: "No" }, { status: 500 });
    const view = await open();
    await view.findByText("Whether this can be accepted couldn’t load");
    answers.evidence = evidence();
    click(view, "Try again");
    await expect(
      view.findByRole("button", { name: ACCEPT }),
    ).resolves.toBeTruthy();
  });
});
