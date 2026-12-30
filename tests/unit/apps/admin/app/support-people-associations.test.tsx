// @vitest-environment jsdom
import { fireEvent, waitFor, within } from "@testing-library/react";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  createPeoplePage,
  VIEW,
  ASSOCIATED,
  MAY_USE,
  LAST_LINE,
  UNCHANGED,
  PROHIBITED,
  EAST,
  id,
  person,
  takesPart,
  mayUse,
  peoplePage,
  worker,
  saved,
  says,
  opener,
  openPeople,
  press,
  openMissionaries,
  pick,
  askForIdentity,
  tick,
  descriptionOf,
  problemOf,
  openAdd,
} from "./support-people-harness";

describe("AL-1137: associations, dates and reasons", () => {
  let page: ReturnType<typeof createPeoplePage>;

  beforeEach(() => {
    page = createPeoplePage();

    return page.dispose;
  });

  it("tells an ended and a later association from a present one", async () => {
    page.api.people = () =>
      says(
        peoplePage([
          person(
            1,
            "Avery Stone",
            takesPart({
              endsAt: "2026-12-22T09:00:00Z",
              reason: "recorded_in_error",
            }),
          ),
          person(
            2,
            "Blake Reed",
            takesPart({ startsAt: "2027-01-01T09:00:00Z" }),
          ),
        ]),
      );
    const view = page.show(VIEW);
    const panel = await openPeople(view);
    const [avery, blake] = await panel.findAllByRole("listitem");
    expect(avery?.textContent).toContain(
      "Not associated with this support balance",
    );
    expect(avery?.textContent).toContain("Recorded in error");
    expect(blake?.textContent).toContain(
      "Not associated with this support balance yet",
    );
  });

  it("takes a start that was cancelled for nothing, and offers to associate the person again", async () => {
    page.api.people = () =>
      says(
        peoplePage([
          person(
            1,
            "Avery Stone",
            takesPart({
              startsAt: "2099-01-01T09:00:00Z",
              endsAt: "2099-01-01T09:00:00Z",
              reason: "recorded_in_error",
            }),
          ),
        ]),
      );
    const view = page.show();
    const panel = await openPeople(view);
    const item = await panel.findByRole("listitem");
    expect(item.textContent).toContain(
      "Not associated with this support balance",
    );
    expect(item.textContent).not.toContain("yet");
    expect(
      within(item)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Associate Avery Stone", "Give access to Avery Stone"]);
  });

  it("offers a new association beside a planned end, and to change that end", async () => {
    page.api.people = () =>
      says(
        peoplePage([
          person(
            1,
            "Avery Stone",
            takesPart({
              endsAt: "2099-01-01T09:00:00Z",
              reason: "no_longer_takes_part",
            }),
          ),
        ]),
      );
    const view = page.show();
    const panel = await openPeople(view);
    const item = await panel.findByRole("listitem");
    expect(item.textContent).toContain(ASSOCIATED);
    expect(
      within(item)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      "Change the end of Avery Stone",
      "Associate Avery Stone",
      "Give access to Avery Stone",
    ]);
  });

  it("tells several planned ends apart, and keeps each within reach", async () => {
    const [first] = takesPart({
      endsAt: "2099-01-01T09:00:00Z",
      reason: "no_longer_takes_part",
    }).associations;

    const [next] = takesPart({
      participantId: id(7),
      startsAt: "2099-06-01T09:00:00Z",
      endsAt: "2099-09-01T09:00:00Z",
      reason: "no_longer_takes_part",
    }).associations;

    page.api.people = () =>
      says(
        peoplePage([
          person(1, "Avery Stone", {
            associations: [next, first].flatMap((one) => one ?? []),
          }),
        ]),
      );
    const view = page.show();
    const panel = await openPeople(view);
    const item = within(await panel.findByRole("listitem"));
    const changes = item.getAllByRole("button", { name: /^Change the end/u });

    expect(
      changes.map((button) =>
        button.querySelector("time")?.getAttribute("datetime"),
      ),
    ).toEqual(["2099-09-01T09:00:00Z", "2099-01-01T09:00:00Z"]);
    fireEvent.click(changes[1] ?? document.body);
    await panel.findByRole("form", { name: "Change the end of Avery Stone" });
    fireEvent.click(panel.getByRole("radio", { name: "Recorded in error" }));
    press(panel, "Change the end");
    await waitFor(() => expect(page.sent).toHaveLength(1));
    expect(page.sent[0]?.participantId).toBe(id(9));
  });

  it("moves a planned end to an earlier time only, and says so", async () => {
    const form = await page.openEnd(
      { endsAt: "2099-06-01T09:00:00Z", reason: "no_longer_takes_part" },
      "Change the end",
    );

    expect(
      form.getByText("An end can only be moved to an earlier time."),
    ).toBeTruthy();
    const ends = form.getByLabelText("Ends");
    fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
    fireEvent.change(ends, { target: { value: "2099-07-01T09:00" } });
    fireEvent.click(form.getByRole("button", { name: "Change the end" }));
    await expect(
      form.findByRole("link", {
        name: "Choose a time before the end it has now.",
      }),
    ).resolves.toBeTruthy();
    expect(page.sent).toEqual([]);
    fireEvent.change(ends, { target: { value: "2099-05-01T09:00" } });
    page.api.save = () => says(saved({ association: "ended" }));
    fireEvent.click(form.getByRole("button", { name: "Change the end" }));
    await waitFor(() => expect(page.sent).toHaveLength(1));
    expect(page.sent[0]).toMatchObject({
      action: "end_association",
      participantId: id(9),
      endsAt: new Date(2099, 4, 1, 9).toISOString(),
    });
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "The end of Avery Stone’s association was set to the time you chose.",
      ),
    );
  });

  it("records an empty end with an unconfirmed start without claiming that the association ran", async () => {
    const form = await page.openEnd(
      { startsAt: "2099-01-01T09:00:00Z" },
      "End association",
    );

    expect(
      form.getByLabelText("Ends").getAttribute("aria-describedby"),
    ).toBeTruthy();
    expect(
      form.getByText(
        "In your own time zone. Leave it empty to end an active association now or cancel one that hasn’t started.",
      ),
    ).toBeTruthy();

    fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
    fireEvent.change(form.getByLabelText("Ends"), {
      target: { value: "2098-01-01T09:00" },
    });
    fireEvent.click(form.getByRole("button", { name: "End association" }));
    await expect(
      form.findByRole("link", {
        name: "Choose a time after the association starts.",
      }),
    ).resolves.toBeTruthy();
    fireEvent.change(form.getByLabelText("Ends"), { target: { value: "" } });
    page.api.save = () => says(saved({ association: "ended" }));
    fireEvent.click(form.getByRole("button", { name: "End association" }));
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "The end of Avery Stone’s association was recorded.",
      ),
    );
    expect(document.body.textContent).not.toContain("has ended");
    expect(document.body.textContent).not.toContain("won’t start");
  });

  it("explains both empty end outcomes when the start passes with the form open", async () => {
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2099-01-01T10:00Z"));

    const form = await page.openEnd(
      { startsAt: "2099-01-01T10:05:00Z" },
      "End association",
    );

    fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
    now.mockReturnValue(Date.parse("2099-01-01T10:10Z"));
    expect(descriptionOf(form.getByLabelText("Ends"))).toBe(
      "In your own time zone. Leave it empty to end an active association now or cancel one that hasn’t started.",
    );
    page.api.save = () => says(saved({ association: "ended" }));
    press(form, "End association");
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "The end of Avery Stone’s association was recorded.",
      ),
    );
    expect(page.sent[0]).not.toHaveProperty("endsAt");
  });

  it("records the end without guessing when a retry waits offline through activation", async () => {
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(Date.parse("2099-01-01T10:00Z"));

    const form = await page.openEnd(
      { startsAt: "2099-01-01T10:05:00Z" },
      "End association",
    );

    fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
    page.api.save = () => Promise.reject(new TypeError("offline"));
    press(form, "End association");
    await form.findByText("It may have been saved");
    page.api.save = () => says(saved({ association: "ended" }));
    window.dispatchEvent(new Event("offline"));

    try {
      press(form, "End association");
      await form.findByText("Saving…");
      expect(page.sent).toHaveLength(1);
      now.mockReturnValue(Date.parse("2099-01-01T10:10Z"));
    } finally {
      window.dispatchEvent(new Event("online"));
    }

    await waitFor(() =>
      expect(
        within(document.body).queryByRole("form", {
          name: "End association of Avery Stone",
        }),
      ).toBeNull(),
    );
    expect(page.sent).toHaveLength(2);
    expect(page.sent[1]).toEqual(page.sent[0]);
    expect(page.sent[1]).not.toHaveProperty("endsAt");
    expect(document.body.textContent).toContain(
      "The end of Avery Stone’s association was recorded.",
    );
  });

  it("restores the uncertainty and time of a lost command after an invalid edit", async () => {
    const now = vi
      .spyOn(Date, "now")
      .mockReturnValue(new Date(2099, 0, 1, 8, 59).getTime());

    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    const starts = panel.getByLabelText("Starts");
    fireEvent.change(starts, { target: { value: "2099-01-01T09:00" } });
    page.api.save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    page.api.save = askForIdentity;
    press(panel, "Save");
    fireEvent.change(await view.findByLabelText("Current password"), {
      target: { value: "a phrase" },
    });
    await panel.findByText("Confirm your identity to continue.");
    fireEvent.click(view.getByRole("button", { name: "Confirm identity" }));
    fireEvent.click(await view.findByRole("button", { name: "Done" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    now.mockReturnValue(new Date(2099, 0, 1, 9, 20).getTime());
    fireEvent.change(starts, { target: { value: "2099-01-01T09:15" } });
    press(panel, "Save");
    await panel.findByRole("link", {
      name: "Choose a time that hasn’t passed.",
    });
    expect(page.sent).toHaveLength(2);
    fireEvent.change(starts, { target: { value: "2099-01-01T09:00" } });
    expect(panel.queryByText("It wasn’t saved")).toBeNull();
    expect(problemOf(starts)).toBeNull();
    expect(panel.getByText("It may have been saved")).toBeTruthy();
    page.api.save = () =>
      says(saved({ outcome: "exact_replay", association: "started" }));
    press(panel, "Save");
    await waitFor(() => expect(page.sent).toHaveLength(3));
    expect(page.sent[1]).toEqual(page.sent[0]);
    expect(page.sent[2]).toEqual(page.sent[0]);
    await panel.findByText(
      "Your earlier request for Avery Stone was recorded. Check the latest People & access list for current details.",
    );
  });

  it.each(["applied", "exact_replay"] as const)(
    "retries an empty end across the start and describes the %s response",
    async (outcome) => {
      const now = vi
        .spyOn(Date, "now")
        .mockReturnValue(Date.parse("2099-01-01T10:00Z"));

      const form = await page.openEnd(
        { startsAt: "2099-01-01T10:05:00Z" },
        "End association",
      );

      fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
      page.api.save = () => Promise.reject(new TypeError("offline"));
      press(form, "End association");
      await form.findByText("It may have been saved");
      now.mockReturnValue(Date.parse("2099-01-01T10:10Z"));
      page.api.save = () => says(saved({ outcome, association: "ended" }));
      press(form, "End association");
      await waitFor(() =>
        expect(
          within(document.body).queryByRole("form", {
            name: "End association of Avery Stone",
          }),
        ).toBeNull(),
      );
      expect(page.sent).toHaveLength(2);
      expect(page.sent[1]).toEqual(page.sent[0]);
      expect(page.sent[1]).not.toHaveProperty("endsAt");
      expect(document.body.textContent).toContain(
        outcome === "applied"
          ? "The end of Avery Stone’s association was recorded."
          : "Your earlier request for Avery Stone was recorded. Check the latest People & access list for current details.",
      );
      expect(document.body.textContent).not.toContain("won’t start");
    },
  );

  it("confirms an end after a confirmed start even when the device clock is slow", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-20T10:00Z"));
    const form = await page.openEnd({}, "End association");
    fireEvent.click(form.getByRole("radio", { name: "No longer takes part" }));
    page.api.save = () => says(saved({ association: "ended" }));
    press(form, "End association");
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "The association of Avery Stone has ended.",
      ),
    );
    expect(page.sent[0]).not.toHaveProperty("endsAt");
  });

  it("says that it won’t start when the end typed is the planned start itself", async () => {
    const start = new Date(2099, 0, 1, 9).toISOString();
    const form = await page.openEnd({ startsAt: start }, "End association");
    fireEvent.click(form.getByRole("radio", { name: "Recorded in error" }));
    fireEvent.change(form.getByLabelText("Ends"), {
      target: { value: "2099-01-01T09:00" },
    });
    page.api.save = () => says(saved({ association: "ended" }));
    fireEvent.click(form.getByRole("button", { name: "End association" }));
    await waitFor(() =>
      expect(document.body.textContent).toContain(
        "The planned association of Avery Stone won’t start.",
      ),
    );
    expect(page.sent[0]?.endsAt).toBe(start);
  });

  it("adds a person with both answers in one request, then says so", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    expect(panel.getByText(LAST_LINE)).toBeTruthy();
    expect(panel.getByText(UNCHANGED)).toBeTruthy();
    expect(view.container.textContent).not.toMatch(PROHIBITED);
    page.api.save = () =>
      says(saved({ association: "started", access: "given" }));
    page.api.people = () =>
      says(
        peoplePage([person(1, "Avery Stone", { ...takesPart(), ...mayUse })]),
      );
    press(panel, "Save");
    await expect(panel.findByRole("listitem")).resolves.toBeTruthy();
    expect(page.sent).toEqual([
      {
        action: "add",
        supportAssignmentId: EAST,
        workerId: id(4),
        associate: true,
        giveAccess: true,
        commandId: z.string().parse(page.sent[0]?.commandId),
      },
    ]);
    expect(
      panel.getByText(
        "An association was recorded for Avery Stone. Avery Stone was given access to the Support Workspace.",
      ),
    ).toBeTruthy();
    expect(panel.queryByRole("form")).toBeNull();
    expect(document.activeElement).toBe(
      panel.getByRole("heading", { name: opener("East field") }),
    );
  });

  it("answers neither question for the person who adds, and says what is missing", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    expect(
      panel
        .getAllByRole("checkbox")
        .map((box) => box.getAttribute("aria-checked")),
    ).toEqual(["false", "false"]);
    press(panel, "Save");
    const [summary] = await panel.findAllByRole("alert");
    assert(summary);
    await waitFor(() => expect(document.activeElement).toBe(summary));
    expect(
      within(summary)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Choose a missionary.", "Choose at least one."]);
    fireEvent.click(
      within(summary).getByRole("link", { name: "Choose at least one." }),
    );
    expect(document.activeElement).toBe(
      panel.getByRole("checkbox", { name: ASSOCIATED }),
    );
    expect(page.sent).toEqual([]);
  });

  it("offers nobody who is already on the list", async () => {
    page.api.people = () =>
      says(peoplePage([person(1, "Avery Stone", takesPart())]));
    const view = page.show();
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    press(panel, "Add a person");
    await openMissionaries(view);
    expect(
      (await view.findAllByRole("option")).map((option) => option.textContent),
    ).toEqual(["Blake Reed"]);
  });

  it("saves the association and says plainly when the person has no sign-in", async () => {
    page.api.workers = () =>
      says({ workers: [worker(1, "Avery Stone", { hasLogin: false })] });
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    expect(
      panel.getByText(
        "This person has no sign-in yet. An administrator can give them one from Workers. You can associate them now and give access later.",
      ),
    ).toBeTruthy();
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    page.api.save = () =>
      says(
        saved({
          association: "started",
          access: "blocked",
          accessProblem: "no_login",
        }),
      );
    page.api.people = () =>
      says(peoplePage([person(1, "Avery Stone", takesPart())]));
    press(panel, "Save");
    await expect(
      panel.findByText(
        "An association was recorded for Avery Stone. Access wasn’t given because this person had no active missionary sign-in here.",
      ),
    ).resolves.toBeTruthy();
    expect(view.container.textContent).not.toMatch(PROHIBITED);
  });

  it("sends a chosen start with its offset, and refuses a time that has passed", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    expect(panel.queryByLabelText("Starts")).toBeNull();
    tick(panel, ASSOCIATED);
    const starts = panel.getByLabelText("Starts");
    fireEvent.change(starts, { target: { value: "2020-01-01T09:00" } });
    press(panel, "Save");
    await expect(
      panel.findByRole("link", { name: "Choose a time that hasn’t passed." }),
    ).resolves.toBeTruthy();
    expect(page.sent).toEqual([]);
    fireEvent.change(starts, { target: { value: "2099-01-01T09:00" } });
    vi.spyOn(Date, "now").mockReturnValue(new Date(2099, 0, 1, 9, 1).getTime());
    press(panel, "Save");
    expect(page.sent).toEqual([]);
    vi.restoreAllMocks();
    press(panel, "Save");
    await waitFor(() => expect(page.sent).toHaveLength(1));
    expect(page.sent[0]?.startsAt).toBe(new Date(2099, 0, 1, 9).toISOString());
    await panel.findByText(
      "The start of Avery Stone’s association was set to the time you chose.",
    );
  });

  it("marks each answer that is missing or wrong at its own control", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    const picker = view.getByRole("combobox", { name: "Missionary" });
    const first = panel.getByRole("checkbox", { name: ASSOCIATED });
    expect(problemOf(picker)).toBeNull();
    expect(problemOf(first)).toBeNull();
    press(panel, "Save");
    await panel.findByRole("link", { name: "Choose a missionary." });
    expect(problemOf(picker)).toContain("Choose a missionary.");
    expect(problemOf(first)).toContain("Choose at least one.");
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    expect(problemOf(picker)).toBeNull();
    expect(problemOf(first)).toBeNull();
    const starts = panel.getByLabelText("Starts");
    expect(problemOf(starts)).toBeNull();
    fireEvent.change(starts, { target: { value: "2020-01-01T09:00" } });
    press(panel, "Save");
    await waitFor(() =>
      expect(problemOf(starts)).toBe("Choose a time that hasn’t passed."),
    );
  });

  it.each(["Save", "Associate", "End association"])(
    "rejects a partial date on %s and accepts a deliberately empty date",
    async (action) => {
      const { panel, field, ending } = await page.openTimedForm(action);

      const incomplete = vi
        .spyOn(field.validity, "badInput", "get")
        .mockReturnValue(true);

      expect(field.value).toBe("");
      press(panel, action);
      expect(problemOf(field)).toBe(
        "Enter a complete date and time or clear the field.",
      );
      expect(page.sent).toEqual([]);

      incomplete.mockRestore();
      fireEvent.change(field, { target: { value: "20311-12-25T14:30" } });
      expect(field.validity.badInput).toBe(false);
      expect(field.value).toBe("20311-12-25T14:30");
      press(panel, action);
      expect(problemOf(field)).toBe(
        "Enter a valid date and time with a four-digit year.",
      );
      expect(page.sent).toEqual([]);

      fireEvent.change(field, { target: { value: "" } });
      press(panel, action);
      await waitFor(() => expect(page.sent).toHaveLength(1));
      expect(page.sent[0]).not.toHaveProperty(ending ? "endsAt" : "startsAt");
    },
  );

  it.each(["Save", "Associate", "End association"])(
    "rejects a skipped local time on %s and accepts the next valid hour",
    async (action) => {
      vi.stubEnv("TZ", "America/New_York");
      vi.spyOn(Date, "now").mockReturnValue(Date.parse("2027-03-13T12:00Z"));
      const { panel, field, ending } = await page.openTimedForm(action);
      fireEvent.change(field, { target: { value: "2027-03-14T02:30" } });
      press(panel, action);
      expect(problemOf(field)).toBe(
        "Choose a time that exists in your time zone.",
      );
      expect(page.sent).toEqual([]);
      fireEvent.change(field, { target: { value: "2027-03-14T03:30" } });
      press(panel, action);
      await waitFor(() => expect(page.sent).toHaveLength(1));
      expect(page.sent[0]?.[ending ? "endsAt" : "startsAt"]).toBe(
        "2027-03-14T07:30:00.000Z",
      );
    },
  );

  it.each(["Associate", "End association"])(
    "locks the time while %s is saving, then permits corrections",
    async (action) => {
      const { panel, field } = await page.openTimedForm(action);
      const answer = Promise.withResolvers<Response>();
      page.api.save = () => answer.promise;
      field.focus();
      press(panel, action);
      await panel.findByText("Saving…");
      expect(field.readOnly).toBe(true);
      expect(field.disabled).toBe(false);
      expect(document.activeElement).toBe(field);
      answer.resolve(
        Response.json({ error: "Try a different time." }, { status: 409 }),
      );
      await panel.findByText("Try a different time.");
      expect(field.readOnly).toBe(false);
      fireEvent.change(field, { target: { value: "2099-03-14T03:30" } });
      expect(panel.queryByText("Try a different time.")).toBeNull();
    },
  );

  it("locks the end reason through the list refresh and clears its refusal on a new choice", async () => {
    const { panel } = await page.openTimedForm("End association");
    const reading = Promise.withResolvers<Response>();
    page.api.people = () => reading.promise;
    page.api.save = () => says({ error: "Choose another reason." }, 409);
    press(panel, "End association");
    await panel.findByText("Saving…");
    const other = panel.getByRole("radio", { name: "No longer takes part" });
    fireEvent.click(other);
    expect(other.getAttribute("aria-checked")).toBe("false");
    reading.resolve(
      Response.json(peoplePage([person(2, "Blake Reed", takesPart())])),
    );
    await panel.findByText("Choose another reason.");
    fireEvent.click(other);
    expect(other.getAttribute("aria-checked")).toBe("true");
    expect(panel.queryByText("Choose another reason.")).toBeNull();
  });

  it("marks a missing reason and a wrong end at their own controls", async () => {
    const form = await page.openEnd({}, "End association");
    const ends = form.getByLabelText("Ends");
    fireEvent.change(ends, { target: { value: "2020-01-01T09:00" } });
    fireEvent.click(form.getByRole("button", { name: "End association" }));
    await form.findByRole("link", { name: "Choose a reason." });
    expect(problemOf(form.getByRole("radiogroup", { name: "Reason" }))).toBe(
      "Choose a reason.",
    );
    expect(problemOf(ends)).toBe("Choose a time that hasn’t passed.");
  });

  it("sends no start for somebody it doesn’t associate", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    fireEvent.change(panel.getByLabelText("Starts"), {
      target: { value: "2099-01-01T09:00" },
    });
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    press(panel, "Save");
    await waitFor(() => expect(page.sent).toHaveLength(1));
    expect(page.sent[0]).toMatchObject({ associate: false, giveAccess: true });
    expect(page.sent[0]).not.toHaveProperty("startsAt");
  });

  it("changes nothing on Cancel and gives the focus back", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    press(panel, "Cancel");
    expect(panel.queryByRole("form")).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        panel.getByRole("button", { name: "Add a person" }),
      ),
    );
    expect(page.sent).toEqual([]);
  });
});
