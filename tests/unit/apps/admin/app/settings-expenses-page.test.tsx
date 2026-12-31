// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import ExpensesPage from "../../../../../apps/admin/app/(app)/settings/expenses/page-client";
import SettingsPage from "../../../../../apps/admin/app/(app)/settings/page-client";
import {
  ENTITY,
  OMAR,
  RIGHTS,
  RITA,
  TODAY,
  answerOf,
  button,
  choose,
  day,
  off,
  offFrom,
  on,
  planned,
  press,
  refused,
  reviewer,
  saved,
  turnOff,
  expensesPage,
} from "./settings-expenses-harness";

import type { ExpenseProgramSetup } from "@asym/api/field-accounts/expenses/program-answer";

const { page, reads, write, sent, show } = expensesPage();

describe("where expenses are found", () => {
  it("lists Expenses in Settings for the people who may set it up, and for nobody else", () => {
    show(<SettingsPage />);
    expect(
      screen.getByRole("link", { name: /Expenses/u }).getAttribute("href"),
    ).toContain("/settings/expenses");
    cleanup();
    show(<SettingsPage />, [
      "expenses.review",
      "contributions.manage_settings",
    ]);
    expect(screen.getByText("Funds")).toBeTruthy();
    expect(screen.queryByText(/expense/iu)).toBeNull();
  });

  it("answers as an unknown address, and asks for nothing, without the right", () => {
    vi.spyOn(console, "error").mockReturnValue();
    expect(() => show(<ExpensesPage />, ["expenses.review"])).toThrow(
      expect.objectContaining({ digest: "NEXT_HTTP_ERROR_FALLBACK;404" }),
    );
    expect(reads).not.toHaveBeenCalled();
  });
});

describe("the four steps", () => {
  it("say who can send, what is required, who reviews, and what turning on does", async () => {
    show();
    await screen.findByText("Off.");

    expect(
      screen
        .getAllByRole("heading", { level: 2 })
        .map(({ textContent }) => textContent),
    ).toEqual([
      "1. Who can send expenses",
      "2. What is required",
      "3. Who reviews",
      "4. Review and turn on",
    ]);
    expect(
      screen.getByText(
        /take part in a support assignment of this legal entity/u,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/staff at the home office/u)).toBeTruthy();
    expect(screen.getByText("Receipts can’t be added yet.")).toBeTruthy();
    expect(screen.getByText(/time zone America\/New_York/u)).toBeTruthy();
    expect(screen.queryByText("Not available yet")).toBeNull();
    expect(document.body.textContent).not.toMatch(
      /\b(?:approved|owed|reimbursed)\b/iu,
    );
  });

  it("turn on with the chosen reviewer and day, say so, and put focus there", async () => {
    show();
    await screen.findByText("Off.");
    expect(day().value).toBe(TODAY);
    await choose("Rita Chen");
    fireEvent.change(day(), { target: { value: "2027-04-01" } });
    write.mockImplementation(() => {
      page.stored = answerOf({
        ...off,
        version: 1,
        planned: {
          state: "on",
          startsOn: "2027-04-01",
          currency: "usd",
          reviewerId: RITA,
        },
      });

      return saved("on", 1, "2027-04-01");
    });
    fireEvent.click(button("Turn on"));

    const notice = await screen.findByText("Saved");
    expect(notice.closest('[role="status"]')).toBe(document.activeElement);
    expect(sent(0)).toMatchObject({
      legalEntityId: ENTITY,
      expectedVersion: 0,
      expectedTimeZone: "America/New_York",
      expectedCurrency: "usd",
      state: "on",
      startsOn: "2027-04-01",
      reviewerId: RITA,
    });
    expect(
      within(screen.getByRole("region", { name: "Now" })).getByText(
        /on\. Rita Chen reviews\./u,
      ),
    ).toBeTruthy();
    expect(button("Save changes")).toBeTruthy();
    expect(day().value).toBe("2027-04-01");
  });

  it("name each missing answer beside its field and in one list, and send nothing", async () => {
    show();
    await screen.findByText("Off.");
    fireEvent.change(day(), { target: { value: "2027-03-09" } });
    fireEvent.click(button("Turn on"));

    const list = (
      await screen.findByText("It wasn’t saved")
    ).closest<HTMLElement>('[role="alert"]');

    if (!list) {
      throw new Error("The list of problems is missing");
    }

    expect(
      within(list)
        .getAllByRole("link")
        .map(({ textContent }) => textContent),
    ).toEqual(["Choose who reviews.", "Choose today or a later day."]);
    await waitFor(() => expect(document.activeElement).toBe(list));
    expect(day().getAttribute("aria-invalid")).toBe("true");
    expect(reviewer().getAttribute("aria-invalid")).toBe("true");

    fireEvent.click(
      within(list).getByRole("link", { name: "Choose who reviews." }),
    );
    expect(document.activeElement).toBe(reviewer());
    expect(write).not.toHaveBeenCalled();
  });

  it.each<[string, ExpenseProgramSetup]>([
    ["expenses are off", off],
    ["expenses are on", on],
    ["nobody can review", { ...off, reviewers: [] }],
    ["they are not available yet", { ...off, canStart: false }],
  ])(
    "mark the reviewer and the day as required when %s",
    async (_when, setup) => {
      page.stored = answerOf(setup);
      show();
      await screen.findByRole("form", { name: "Set up expenses" });
      expect(reviewer().getAttribute("aria-required")).toBe("true");
      expect(day()).toHaveProperty("required", true);
    },
  );

  it("answer an empty required day in their own words, not in the browser’s", async () => {
    page.stored = answerOf({ ...off, reviewers: [] });
    show();
    await screen.findByText("Off.");
    fireEvent.change(day(), { target: { value: "" } });
    expect(day().validity.valueMissing).toBe(true);
    fireEvent.click(button("Turn on"));

    const list = (await screen.findByText("It wasn’t saved")).closest(
      '[role="alert"]',
    );

    await waitFor(() => expect(document.activeElement).toBe(list));
    expect(
      screen.getByRole("link", { name: "Choose who reviews." }),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Enter the day." })).toBeTruthy();
    expect(day().getAttribute("aria-invalid")).toBe("true");
    expect(write).not.toHaveBeenCalled();
  });

  it("say Not available yet, before anything is typed, and send nothing", async () => {
    page.stored = answerOf({ ...off, canStart: false });
    show();
    await expect(screen.findByText("Not available yet")).resolves.toBeTruthy();
    await choose("Rita Chen");
    const turnOn = button("Turn on");
    expect(turnOn).toHaveProperty("disabled", false);
    expect(turnOn.getAttribute("aria-disabled")).toBe("true");
    turnOn.focus();
    expect(document.activeElement).toBe(turnOn);

    const describedBy = turnOn.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(screen.getByText("Not available yet.").id).toBe(describedBy);

    fireEvent.click(turnOn);
    const form = screen.getByRole("form", { name: "Set up expenses" });
    fireEvent.submit(form);
    expect(write).not.toHaveBeenCalled();
  });

  it("offer nobody who takes part in work here, and say why", async () => {
    page.stored = answerOf({
      ...off,
      reviewers: [
        {
          reviewerId: OMAR,
          name: "Omar Diaz",
          problem: "reviewer_could_claim",
        },
        { reviewerId: RITA, name: "Rita Chen", problem: null },
      ],
    });
    show();
    await expect(
      screen.findByText(
        /Nobody reviews expenses for work they take part in, so you can’t choose Omar Diaz\./u,
      ),
    ).resolves.toBeTruthy();
    fireEvent.click(reviewer());
    expect(
      (await screen.findByRole("option", { name: "Omar Diaz" })).getAttribute(
        "aria-disabled",
      ),
    ).toBe("true");
  });

  it("say what is needed first without a time zone or a currency", async () => {
    page.stored = answerOf({
      ...off,
      timeZone: null,
      today: null,
      currency: null,
    });
    show();
    await expect(
      screen.findByText("Something is needed first"),
    ).resolves.toBeTruthy();
    expect(screen.getByText(/no time zone yet/u)).toBeTruthy();
    expect(screen.getByText(/No currency is confirmed/u)).toBeTruthy();
    await choose("Rita Chen");
    fireEvent.click(button("Turn on"));
    await expect(
      screen.findByText("Choose a time zone for this legal entity first."),
    ).resolves.toBeTruthy();
    expect(write).not.toHaveBeenCalled();
  });
});

describe("a program that is on", () => {
  it("shows who reviews and asks once more before it is turned off", async () => {
    page.stored = answerOf(on);
    show();
    await expect(
      screen.findByText(/Rita Chen reviews\./u),
    ).resolves.toBeTruthy();
    fireEvent.click(button("Turn off"));
    const question = await screen.findByRole("alertdialog");
    expect(write).not.toHaveBeenCalled();
    write.mockImplementation(() => {
      page.stored = answerOf({
        ...on,
        version: 2,
        current: {
          state: "off",
          startsOn: TODAY,
          currency: null,
          reviewerId: null,
        },
      });

      return saved("off", 2);
    });
    fireEvent.click(within(question).getByRole("button", { name: "Turn off" }));

    await expect(screen.findByText("Off.")).resolves.toBeTruthy();
    expect(sent(0)).toMatchObject({
      legalEntityId: ENTITY,
      expectedVersion: 1,
      state: "off",
    });
    expect(sent(0)).not.toHaveProperty("expectedTimeZone");
    expect(sent(0)).not.toHaveProperty("expectedCurrency");
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
    expect(button("Turn on")).toBeTruthy();
  });

  it.each([
    { when: "running", setup: on, startsOn: TODAY },
    {
      when: "scheduled",
      setup: { ...off, version: 1, planned: planned("2027-04-01") },
      startsOn: "2027-04-01",
    },
  ])(
    "applies a new currency to a $when program without changing the reviewer or day",
    async ({ setup, startsOn }) => {
      page.stored = answerOf({ ...setup, currency: "eur" });
      show();
      await screen.findByText(/Rita Chen reviews\./u);
      expect(day().value).toBe(startsOn);
      expect(screen.getByText("EUR")).toBeTruthy();
      expect(screen.getByRole("region", { name: "Now" }).textContent).toContain(
        "USD",
      );
      write.mockImplementationOnce(() => {
        const updated = { ...planned(startsOn), currency: "eur" };
        page.stored = answerOf({
          ...setup,
          version: 2,
          currency: "eur",
          ...(setup.current ? { current: updated } : { planned: updated }),
        });

        return saved("on", 2, startsOn);
      });
      await press("Save changes");
      await waitFor(() => expect(write).toHaveBeenCalledOnce());
      expect(sent(0)).toMatchObject({
        expectedVersion: 1,
        expectedCurrency: "eur",
        reviewerId: RITA,
        startsOn,
      });
      await screen.findByText("Saved");
      expect(screen.getByRole("region", { name: "Now" }).textContent).toContain(
        "EUR",
      );
    },
  );

  it("doesn’t save the same setup again", async () => {
    page.stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    fireEvent.click(button("Save changes"));
    await expect(
      screen.findAllByText(/Nothing is different yet\./u),
    ).resolves.not.toHaveLength(0);
    expect(write).not.toHaveBeenCalled();
  });

  it("says when the reviewer left, and leaves the field empty for the next one", async () => {
    page.stored = answerOf({
      ...on,
      reviewers: [
        { reviewerId: OMAR, name: "Omar Diaz", problem: null },
        {
          reviewerId: RITA,
          name: "Rita Chen",
          problem: "reviewer_not_eligible",
        },
      ],
    });
    show();
    await expect(
      screen.findByText(
        "Rita Chen can no longer review expenses for this legal entity.",
      ),
    ).resolves.toBeTruthy();
    expect(reviewer().textContent).toContain("Choose a person");
    write.mockReturnValue(saved("on", 2));
    await choose("Omar Diaz");
    fireEvent.click(button("Save changes"));
    await screen.findByText("Saved");
    expect(sent(0)).toMatchObject({ expectedVersion: 1, reviewerId: OMAR });
  });
});

describe("what a change means", () => {
  it("names a first day, and what it leaves out, only before expenses ever began", async () => {
    show();
    await screen.findByText("Off.");
    expect(screen.getByLabelText("First day")).toBeTruthy();
    expect(screen.getByText(/before this day can’t be sent/u)).toBeTruthy();
    cleanup();

    page.stored = answerOf({
      ...off,
      version: 1,
      planned: planned("2027-04-01"),
    });
    show();
    await screen.findByText("Off.");
    expect(screen.getByLabelText("First day")).toBeTruthy();
    expect(screen.getByText(/before this day can’t be sent/u)).toBeTruthy();
    cleanup();

    page.stored = answerOf({ ...on, version: 2, current: offFrom(TODAY) });
    show();
    await screen.findByText("Off.");
    expect(screen.getByLabelText("First day")).toBeTruthy();
    expect(screen.queryByText(/before this day/u)).toBeNull();
  });

  it("says when the settings that count began, and when a change takes effect", async () => {
    page.stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    expect(document.body.textContent).toContain("These settings began on");
    expect(document.body.textContent).not.toMatch(/on since|first day/iu);
    expect(screen.queryByText(/before this day/u)).toBeNull();
    expect(screen.getByLabelText("Takes effect on")).toBeTruthy();
    expect(screen.getByText(/Until then, nothing changes\./u)).toBeTruthy();
    await choose("Omar Diaz");
    write.mockReturnValue(saved("on", 2, "2027-04-01"));
    await press("Save changes");

    const notice = (await screen.findByText("Saved")).closest(
      '[role="status"]',
    );

    expect(notice?.textContent).toContain("These settings take effect on");
  });
});

describe("a reviewer who can’t review any more", () => {
  const LEFT = "reviewer_not_eligible" as const;
  const OMAR_LEFT = { reviewerId: OMAR, name: "Omar Diaz", problem: LEFT };
  const RITA_LEFT = { reviewerId: RITA, name: "Rita Chen", problem: LEFT };
  const [OMAR_FINE, RITA_FINE] = off.reviewers;
  const both = { ...on, version: 2, planned: planned("2027-04-01", OMAR) };

  it.each([
    ["the one who reviews now", [OMAR_FINE, RITA_LEFT], ["Rita Chen"]],
    ["the one planned", [OMAR_LEFT, RITA_FINE], ["Omar Diaz"]],
    ["both", [OMAR_LEFT, RITA_LEFT], ["Rita Chen", "Omar Diaz"]],
  ])("is named: %s", async (_who, reviewers, names) => {
    page.stored = answerOf({
      ...both,
      reviewers: reviewers.flatMap((person) => (person ? [person] : [])),
    });
    show();
    await screen.findByText("Choose another reviewer");
    expect(
      screen
        .getAllByText(/can no longer review expenses/u)
        .map(({ textContent }) => textContent),
    ).toEqual(
      names.map(
        (name) =>
          `${name} can no longer review expenses for this legal entity.`,
      ),
    );
  });

  it("is said once when the same person reviews now and later", async () => {
    page.stored = answerOf({
      ...both,
      planned: planned("2027-04-01"),
      reviewers: [RITA_LEFT],
    });
    show();
    await screen.findByText("Choose another reviewer");
    expect(screen.getAllByText(/can no longer review expenses/u)).toHaveLength(
      1,
    );
  });

  it("is said without a name when the answer names nobody", async () => {
    page.stored = answerOf({ ...on, reviewers: [] });
    show();
    await expect(
      screen.findByText(
        "The chosen reviewer can no longer review expenses for this legal entity.",
      ),
    ).resolves.toBeTruthy();
    expect(document.body.textContent).not.toContain(RITA);
  });

  it("is no matter once expenses are off", async () => {
    page.stored = answerOf({
      ...on,
      version: 2,
      current: offFrom(TODAY),
      reviewers: [RITA_LEFT],
    });
    show();
    await screen.findByText("Off.");
    expect(screen.queryByText("Choose another reviewer")).toBeNull();
  });
});

describe("separate rights", () => {
  it.each([off, on])(
    "needs cancellation to replace a future start at version $version",
    async (setup) => {
      page.stored = answerOf({
        ...setup,
        version: setup.version + 1,
        planned: planned("2027-05-01", OMAR),
      });
      show(<ExpensesPage />, RIGHTS.slice(0, 3));
      await screen.findByText(/Omar Diaz reviews\./u);
      expect(
        screen.queryByRole("form", { name: "Set up expenses" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
    },
  );

  it("offers only what the person may do", async () => {
    page.stored = answerOf(on);
    show(<ExpensesPage />, RIGHTS.slice(0, 3));
    await screen.findByText(/Rita Chen reviews\./u);
    expect(button("Save changes")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
    cleanup();

    for (const missing of RIGHTS.slice(1, 3)) {
      show(
        <ExpensesPage />,
        RIGHTS.filter((right) => right !== missing),
      );
      await screen.findByText(/Rita Chen reviews\./u);
      expect(screen.queryByRole("form")).toBeNull();
      expect(button("Turn off")).toBeTruthy();
      cleanup();
    }
  });

  it("still says what went wrong with turning off when nothing else is allowed", async () => {
    page.stored = answerOf(on);
    show(<ExpensesPage />, [
      "expenses.manage_program",
      "expenses.cancel_program",
    ]);
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockReturnValue(refused("stale", "Somebody changed this setup."));
    await turnOff();
    await expect(
      screen.findByText("Somebody changed this setup."),
    ).resolves.toBeTruthy();
  });
});
