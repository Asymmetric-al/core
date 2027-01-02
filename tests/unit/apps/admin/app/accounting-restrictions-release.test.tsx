// @vitest-environment jsdom
import { fireEvent, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ENTRY_REFUSED } from "../../../../../packages/api/src/admin/accounting/entries-answer";
import { ENTITY } from "./accounting-chart-fixture";
import {
  ANY_ID,
  OTHER_FUND,
  PIPES,
  PUMP,
  REASON,
  RELEASE,
  RELEASED,
  json,
  ROUTE,
  SHA,
  TITLE,
  WHY,
  asked,
  click,
  createRestrictionsHarness,
  evidence,
  evidenceLine,
  failed,
  found,
  item,
  lost,
  pick,
  preview,
  pump,
  quiet,
  rent,
  type,
  usual,
  wells,
} from "./accounting-restrictions-harness";
import type { RestrictionsHarness } from "./accounting-restrictions-harness";

let harness: RestrictionsHarness;
let answers: RestrictionsHarness["answers"];
let sent: RestrictionsHarness["sent"];
let read: RestrictionsHarness["read"];
let show: RestrictionsHarness["show"];
let releasing: RestrictionsHarness["releasing"];
let checking: RestrictionsHarness["checking"];
let bodyTo: RestrictionsHarness["bodyTo"];

beforeEach(() => {
  harness = createRestrictionsHarness();
  ({ answers, sent, read, show, releasing, checking, bodyTo } = harness);
});

afterEach(() => {
  harness.end();
});

describe("AL-3702: a release from the page", () => {
  it("starts from what Core suggests, checks it, and posts exactly what was checked", async () => {
    const view = await checking();
    expect(bodyTo("/releases/preview")).toEqual([
      { legalEntityId: ENTITY, release: asked },
    ]);
    const table = within(view.getByRole("table"));
    expect(
      table.getAllByText(/Rests on the entry of March 5, 2026/u),
    ).toHaveLength(1);
    const named = "Gifts to the fund: Wells in the north";
    expect(table.getAllByText(new RegExp(named, "u"))).toHaveLength(1);
    expect(bodyTo("/releases")).toEqual([]);
    click(view, "Post release");
    await view.findByText("The release was posted");
    expect(document.activeElement).toBe(
      view.getByRole("heading", { name: TITLE }),
    );
    expect(
      within(await view.findByRole("table")).getAllByText(
        new RegExp(named, "u"),
      ),
    ).toHaveLength(1);
    expect(bodyTo("/releases")).toEqual([
      {
        legalEntityId: ENTITY,
        release: asked,
        previewSha256: SHA,
        commandId: ANY_ID,
      },
    ]);
    await expect(
      view.findByText(/A release can’t be changed/u),
    ).resolves.toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Post a correction" }),
    ).toBeNull();
  });

  it("says that the release was posted when the list can't be read again", async () => {
    const view = await checking();
    answers.list = failed;
    click(view, "Post release");
    await view.findByText("The release was posted");
    click(view, "Back to donor restrictions");
    await expect(
      view.findByText("These restrictions may be old"),
    ).resolves.toBeTruthy();
  });

  it("recognizes the first release after Cancel and a new check", async () => {
    const view = await checking();
    answers.release = lost;
    click(view, "Post release");
    await view.findByText("The release isn’t confirmed");
    click(view, "Cancel");
    fireEvent.click(await view.findByRole("button", { name: RELEASE }));
    await view.findByText("What it was spent on");
    type(view, REASON, WHY);
    answers.release = json({
      outcome: "exact_replay",
      legalEntityId: ENTITY,
      entryId: RELEASED,
    });
    click(view, "Check release");
    await view.findByRole("heading", { name: "Check this release" });
    click(view, "Post release");
    await view.findByText("The release was already posted");
    const ids = bodyTo("/releases").map(({ commandId }) => commandId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
  });

  it("posts a release once when the answer got lost and it is sent again", async () => {
    const view = await checking();
    answers.release = lost;
    click(view, "Post release");
    await view.findByText("The release isn’t confirmed");
    answers.release = usual.release;
    click(view, "Post release");
    await view.findByText("The release was posted");
    const ids = bodyTo("/releases").map(({ commandId }) => commandId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(1);
  });

  it("asks for a reason, an amount and an expense before it checks anything", async () => {
    const view = await show();
    click(view, RELEASE);
    await view.findByText("What it was spent on");
    type(view, "Amount to release", "0", 0);
    expect(
      view.getByText(
        /If money for an expense came back, or its cost moved to another fund, enter it as a correction of that expense\./u,
      ),
    ).toBeTruthy();
    click(view, /^Remove April 2, 2026/u);
    click(view, "Check release");

    const links = view
      .getAllByRole("link")
      .map(({ textContent }) => textContent);

    expect(links).toEqual([
      "March 5, 2026 · 5000 Expenses · INV-204: Enter an amount in dollars and cents.",
      expect.stringMatching(/reason|why/iu),
    ]);
    click(view, /^Remove March 5, 2026/u);
    click(view, "Check release");
    expect(
      view.getByRole("link", {
        name: "Add at least one expense that this release rests on.",
      }),
    ).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
  });

  it("takes an expense that another fund paid", async () => {
    answers.list = found([quiet]);
    const view = await releasing();
    answers.evidence = evidence([
      { ...evidenceLine, entryId: PIPES, ordinal: 4, remainingCents: 20_050 },
      { ...evidenceLine, entryId: PUMP, otherSource: true },
    ]);
    await pick(view.getByLabelText("Fund that paid"), "General");
    await pick(await view.findByLabelText("Add an expense"), /\$200\.50 left/u);
    expect(read).toHaveBeenCalledWith(
      `${ROUTE}/evidence?legalEntityId=${ENTITY}&fundId=${OTHER_FUND}`,
    );
    expect(
      view.getByText("This fund has nothing more that fits."),
    ).toBeTruthy();
    click(view, "Check release");
    await view.findByRole("heading", { name: "Check this release" });
    expect(bodyTo("/releases/preview")).toEqual([
      {
        legalEntityId: ENTITY,
        release: {
          ...asked,
          evidence: [
            { entryId: PIPES, ordinal: 4, placedOn: null, amountCents: 20_050 },
          ],
        },
      },
    ]);
  });

  it("says when the lines of one expense share what is left", async () => {
    answers.list = found([quiet]);
    answers.evidence = evidence([
      { ...evidenceLine, remainingCents: 5000, leftTogetherCents: 5000 },
      {
        ...evidenceLine,
        ordinal: 2,
        remainingCents: 4000,
        leftTogetherCents: 5000,
      },
    ]);
    const view = await releasing();
    await pick(
      await view.findByLabelText("Add an expense"),
      /\$40\.00 left, \$50\.00 with the other lines of this expense/u,
    );
    expect(view.getByDisplayValue("40.00")).toBeTruthy();
  });

  it("asks for the day an asset was placed in service, and offers no expense for it", async () => {
    answers.list = found([{ ...quiet, endsBy: "placed_in_service" }]);
    answers.evidence = evidence([evidenceLine, pump]);
    const view = await releasing();
    await pick(
      await view.findByLabelText("Add a purchase"),
      /^May 20, 2026 · 1500 Equipment/u,
    );
    expect(
      view.getByText("This fund has nothing more that fits."),
    ).toBeTruthy();
    click(view, "Check release");
    expect(
      view.getByRole("link", {
        name: `May 20, 2026 · 1500 Equipment: ${ENTRY_REFUSED.service_day_missing}`,
      }),
    ).toBeTruthy();
    type(view, "Placed in service on", "2026-06-01");
    click(view, "Check release");
    await view.findByRole("heading", { name: "Check this release" });
    expect(bodyTo("/releases/preview")).toMatchObject([
      {
        release: {
          evidence: [
            {
              entryId: PUMP,
              ordinal: 3,
              placedOn: "2026-06-01",
              amountCents: 80_000,
            },
          ],
        },
      },
    ]);
  });

  it("releases all that is left once the last day has passed, without an expense", async () => {
    answers.list = found([
      {
        ...wells,
        endsBy: "date",
        endsOn: "2026-05-31",
        dueCount: 1,
        dueCents: 100_000,
        due: [
          {
            ...rent,
            entryId: null,
            ordinal: null,
            entryDate: null,
            accountNumber: null,
            accountName: null,
            reference: null,
            since: "2026-06-01",
            amountCents: 100_000,
          },
        ],
      },
    ]);
    const view = await show();
    expect(item(view).textContent).toMatch(
      /Its last day has passed\$1,000\.00/u,
    );
    click(view, RELEASE);
    type(view, REASON, WHY);
    click(view, "Check release");
    await view.findByRole("heading", { name: "Check this release" });
    expect(bodyTo("/releases/preview")).toEqual([
      {
        legalEntityId: ENTITY,
        release: {
          ...asked,
          evidence: [{ passedOn: "2026-05-31", amountCents: 100_000 }],
        },
      },
    ]);
  });

  it("asks to confirm another order only when one that ends sooner was refused", async () => {
    answers.preview = preview([{ reason: "other_restriction_ends_first" }]);
    const view = await releasing();
    expect(view.queryByRole("checkbox")).toBeNull();
    click(view, "Check release");
    await view.findByText("This can’t be posted yet");
    expect(view.queryByRole("button", { name: "Post release" })).toBeNull();
    click(view, "Change it");
    answers.preview = preview();
    fireEvent.click(
      view.getByRole("checkbox", { name: /another that fits ends sooner/u }),
    );
    click(view, "Check release");
    await view.findByRole("button", { name: "Post release" });
    expect(bodyTo("/releases/preview").at(-1)).toEqual({
      legalEntityId: ENTITY,
      release: { ...asked, otherOrder: true },
    });
  });

  it("says how much of an expense is left when a release asks for more", async () => {
    answers.preview = preview([
      { reason: "evidence_used_up", line: 1, amountCents: 1050 },
    ]);
    const view = await checking();
    expect(view.getByText(/At most \$10\.50 can be used/u)).toBeTruthy();
  });

  it("marks every mandatory release control required and leaves optional reference optional", async () => {
    answers.list = found([{ ...quiet, endsBy: "placed_in_service" }]);
    answers.evidence = evidence([pump]);
    const view = await releasing();
    expect(view.getByLabelText("Date").hasAttribute("required")).toBe(true);
    expect(
      view.getByLabelText("Reference (optional)").hasAttribute("required"),
    ).toBe(false);
    expect(
      view
        .getByRole("radiogroup", { name: "What kind of entry is it?" })
        .getAttribute("aria-required"),
    ).toBe("true");

    const picker = await view.findByLabelText("Add a purchase");
    expect(picker.getAttribute("aria-required")).toBe("true");
    expect(
      view.getByLabelText("Why can this be released?").hasAttribute("required"),
    ).toBe(true);
    await pick(picker, /^May 20, 2026 · 1500 Equipment/u);
    expect(
      view.getByLabelText("Amount to release").hasAttribute("required"),
    ).toBe(true);
    expect(
      view.getByLabelText("Placed in service on").hasAttribute("required"),
    ).toBe(true);
  });
});
