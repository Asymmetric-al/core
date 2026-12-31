// @vitest-environment jsdom
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  CHANGED,
  ENTITY,
  OMAR,
  RITA,
  SECOND,
  TODAY,
  UNKNOWN,
  answerOf,
  button,
  choose,
  day,
  lost,
  off,
  offFrom,
  on,
  planned,
  press,
  refused,
  replayed,
  reviewer,
  saved,
  turnOff,
  expensesPage,
} from "./settings-expenses-harness";

import type { ExpenseProgramSetup } from "@asym/api/field-accounts/expenses/program-answer";

const { page, write, sent, show } = expensesPage();

describe("after a lost answer", () => {
  const loseTurnOn = async (then: ExpenseProgramSetup) => {
    show();
    await screen.findByText("Off.");
    await choose("Rita Chen");
    write.mockImplementationOnce(() => {
      page.stored = answerOf(then);

      return lost();
    });
    await press("Turn on");
    await screen.findByText(UNKNOWN);
  };

  const landed = { ...on, current: planned(TODAY) };

  it.each(["Save changes", "Send it again"])(
    "sends the same request with “%s” although the page already shows it",
    async (name) => {
      await loseTurnOn(landed);
      await screen.findByText(/Rita Chen reviews\./u);
      write.mockReturnValueOnce(replayed("on", 1, false));
      await press(name);
      await expect(screen.findByText("Saved")).resolves.toBeTruthy();
      expect(sent(1)).toEqual(sent(0));
      expect(screen.queryByText("It wasn’t saved")).toBeNull();
      expect(screen.queryByText(UNKNOWN)).toBeNull();
    },
  );

  it("can ask again about turning off, which the page already shows", async () => {
    page.stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockImplementationOnce(() => {
      page.stored = answerOf({ ...on, version: 2, current: offFrom(TODAY) });

      return lost();
    });
    await turnOff();
    await screen.findByText(UNKNOWN);
    await screen.findByText("Off.");
    write.mockReturnValueOnce(replayed("off", 2, false));
    await press("Send it again");
    await expect(screen.findByText("Saved")).resolves.toBeTruthy();
    expect(sent(1)).toEqual(sent(0));
  });

  it("makes a new request of anything that was changed, with the version the person saw", async () => {
    await loseTurnOn(landed);
    await choose("Omar Diaz");
    write.mockReturnValueOnce(refused("stale", "Somebody changed this setup."));
    await press("Save changes");
    await screen.findByText("Somebody changed this setup.");
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
    expect(sent(1)).toMatchObject({ expectedVersion: 0, reviewerId: OMAR });
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
  });

  it("reviews a new currency separately when the first activation reply was lost", async () => {
    await loseTurnOn({ ...landed, currency: "eur" });
    await screen.findByText("EUR");
    expect(screen.getByRole("region", { name: "Now" }).textContent).toContain(
      "USD",
    );
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
    expect(button("Save changes")).toHaveProperty("disabled", true);
    await press("I’ve checked the day and currency");
    write.mockReturnValueOnce(refused("stale", "Somebody changed this setup."));
    await press("Save changes");
    await screen.findByText("Somebody changed this setup.");
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
    expect(sent(0)?.expectedCurrency).toBe("usd");
    expect(sent(1)).toMatchObject({
      expectedVersion: 0,
      reviewerId: RITA,
      startsOn: TODAY,
      expectedCurrency: "eur",
    });
    write.mockImplementationOnce(() => {
      page.stored = answerOf({
        ...landed,
        version: 2,
        currency: "eur",
        current: { ...planned(TODAY), currency: "eur" },
      });

      return saved("on", 2);
    });
    await press("Save changes");
    await screen.findByText("Saved");
    expect(sent(2)).toMatchObject({
      expectedVersion: 1,
      expectedCurrency: "eur",
      startsOn: TODAY,
      reviewerId: RITA,
    });
  });

  it("never retries a lost activation with a different day boundary", async () => {
    await loseTurnOn({ ...off, timeZone: "Pacific/Honolulu" });
    await screen.findByText(/time zone Pacific\/Honolulu/u);
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
    expect(button("Turn on")).toHaveProperty("disabled", true);
    await press("I’ve checked the day and currency");
    await waitFor(() => expect(document.activeElement).toBe(button("Turn on")));
    write.mockReturnValueOnce(refused("stale", "Somebody changed this setup."));
    await press("Turn on");
    await screen.findByText("Somebody changed this setup.");
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
    expect(sent(0)?.expectedTimeZone).toBe("America/New_York");
    expect(sent(1)?.expectedTimeZone).toBe("Pacific/Honolulu");
  });

  it.each(["reviewer", "day"])(
    "withdraws the old retry after editing the %s when the lost change never landed",
    async (field) => {
      await loseTurnOn(off);
      expect(button("Send it again")).toBeTruthy();

      if (field === "reviewer") {
        await choose("Omar Diaz");
      } else {
        fireEvent.change(day(), { target: { value: "2027-05-01" } });
      }

      expect(
        screen.queryByRole("button", { name: "Send it again" }),
      ).toBeNull();
      await choose("Omar Diaz");
      fireEvent.change(day(), { target: { value: "2027-05-01" } });
      write.mockReturnValueOnce(saved("on", 1, "2027-05-01"));
      await press("Turn on");
      await screen.findByText("Saved");
      expect(sent(1)).toMatchObject({
        expectedVersion: 0,
        startsOn: "2027-05-01",
        reviewerId: OMAR,
      });
      expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
    },
  );

  it("keeps the version shown when Turn off opened even if a lost activation is superseded", async () => {
    await loseTurnOn(landed);
    await screen.findByText(/Rita Chen reviews\./u);
    await press("Turn off");
    const dialog = await screen.findByRole("alertdialog");
    page.stored = answerOf({
      ...landed,
      version: 2,
      planned: planned("2027-06-01", OMAR),
    });
    await act(() => page.client.invalidateQueries());
    await screen.findByText(CHANGED);
    write.mockReturnValueOnce(refused("stale", "Somebody changed this setup."));
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn off" }));
    await screen.findByText("Somebody changed this setup.");
    expect(sent(1)).toMatchObject({ state: "off", expectedVersion: 1 });
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
  });

  it("holds the recovered version while Turn off is being confirmed", async () => {
    page.stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockImplementationOnce(() => {
      page.stored = answerOf({
        ...on,
        version: 3,
        current: planned(TODAY, OMAR),
      });

      return lost();
    });
    await turnOff();
    await screen.findByText(CHANGED);
    await press("Turn off");
    const dialog = await screen.findByRole("alertdialog");

    page.stored = answerOf({
      ...on,
      version: 4,
      current: planned(TODAY, OMAR),
      planned: planned("2027-06-01"),
    });
    await act(() => page.client.invalidateQueries());
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockReturnValueOnce(refused("stale", "Somebody changed this setup."));
    fireEvent.click(within(dialog).getByRole("button", { name: "Turn off" }));
    await screen.findByText("Somebody changed this setup.");
    expect(sent(1)).toMatchObject({ state: "off", expectedVersion: 3 });
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
  });

  it("holds the first recovered version through edits after a superseded replay", async () => {
    await loseTurnOn(off);
    page.stored = answerOf({
      ...on,
      version: 2,
      current: planned(TODAY, OMAR),
    });
    write.mockReturnValueOnce(replayed("on", 1, true));
    await press("Send it again");
    await screen.findByText(CHANGED);
    fireEvent.change(day(), { target: { value: "2027-05-01" } });
    page.stored = answerOf({ ...on, version: 3, current: offFrom(TODAY) });
    await act(() => page.client.invalidateQueries());
    await screen.findByText("Off.");
    write.mockReturnValueOnce(refused("stale", "Somebody changed this setup."));
    await press("Turn on");
    await screen.findByText("Somebody changed this setup.");
    expect(sent(2)).toMatchObject({
      expectedVersion: 2,
      startsOn: "2027-05-01",
    });
  });

  it("makes a new request of Turn off once somebody turned expenses on again", async () => {
    page.stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockImplementationOnce(() => {
      page.stored = answerOf({
        ...on,
        version: 3,
        current: planned(TODAY, OMAR),
      });

      return lost();
    });
    await turnOff();
    await expect(screen.findByText(CHANGED)).resolves.toBeTruthy();
    expect(screen.queryByText(UNKNOWN)).toBeNull();
    expect(screen.queryByRole("button", { name: "Send it again" })).toBeNull();
    write.mockReturnValueOnce(saved("off", 4));
    await turnOff();
    await screen.findByText("Saved");
    expect(sent(1)).toMatchObject({ state: "off", expectedVersion: 3 });
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
  });

  it.each([
    ["turned it off", { ...on, version: 2, current: offFrom(TODAY) }],
    [
      "chose another reviewer",
      { ...on, version: 2, current: planned(TODAY, OMAR) },
    ],
  ])(
    "doesn’t call an old save current when a colleague %s, also when the setup can’t be read",
    async (_what, now) => {
      show();
      await screen.findByText("Off.");
      await choose("Rita Chen");
      write.mockImplementationOnce(() => {
        page.readFails = true;

        return lost();
      });
      await press("Turn on");
      await screen.findByText(UNKNOWN);
      write.mockReturnValueOnce(replayed("on", 1, true));
      await press("Turn on");
      await expect(screen.findByText(CHANGED)).resolves.toBeTruthy();
      expect(screen.queryByText("Saved")).toBeNull();
      expect(screen.queryByText(/These settings take effect/u)).toBeNull();

      page.readFails = false;
      page.stored = answerOf(now);
      await press("Try again");
      await waitFor(() =>
        expect(screen.queryByText(/may be out of date/u)).toBeNull(),
      );
      expect(screen.getByText(CHANGED)).toBeTruthy();
      expect(screen.queryByText("Saved")).toBeNull();

      write.mockReturnValueOnce(saved("on", 3, "2027-06-01"));
      fireEvent.change(day(), { target: { value: "2027-06-01" } });
      await press(now.current.state === "on" ? "Save changes" : "Turn on");
      await screen.findByText("Saved");
      expect(sent(2)).toMatchObject({ expectedVersion: 2, reviewerId: RITA });
      expect(sent(2)?.commandId).not.toBe(sent(0)?.commandId);
    },
  );

  it("stops calling a save current when a later read shows a newer one", async () => {
    show();
    await screen.findByText("Off.");
    await choose("Rita Chen");
    write.mockImplementationOnce(() => {
      page.stored = answerOf(landed);

      return saved("on", 1);
    });
    await press("Turn on");
    await screen.findByText("Saved");
    page.stored = answerOf({ ...on, version: 2, current: offFrom(TODAY) });
    act(() => day().focus());
    await act(() => page.client.invalidateQueries());
    await expect(screen.findByText(CHANGED)).resolves.toBeTruthy();
    expect(document.activeElement).toBe(day());
    expect(screen.queryByText("Saved")).toBeNull();
  });
});

describe("when something goes wrong", () => {
  it.each([403, 404])(
    "withdraws the setup after a denied save (%s) even if the next read fails",
    async (status) => {
      page.stored = answerOf(on);
      show();
      await screen.findByText(/Rita Chen reviews\./u);
      write.mockImplementationOnce(() => {
        page.readFails = true;

        return Response.json({ error: "Expenses weren’t found." }, { status });
      });
      await turnOff();
      await screen.findByText(/The setup (?:didn’t load|wasn’t read again)/u);
      expect(document.body.textContent).not.toMatch(/Rita Chen|Omar Diaz/u);
      expect(screen.queryByRole("form")).toBeNull();
      expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
      expect(screen.queryByText(/may be out of date/u)).toBeNull();
      expect(
        page.client
          .getQueriesData({
            queryKey: ["admin", "field-accounts", "expense-program"],
          })
          .every(([, data]) => data === undefined),
      ).toBe(true);
      page.readFails = false;
      page.stored = answerOf(off);
      await press("Try again");
      await screen.findByText("Off.");
      expect(write).toHaveBeenCalledOnce();
    },
  );

  it.each([
    { timeZone: "Pacific/Kiritimati", currency: "usd" },
    { timeZone: "America/New_York", currency: "cad" },
  ])(
    "asks for review if a quiet reload changes the day boundary or currency to $timeZone and $currency",
    async (basis) => {
      show();
      await screen.findByText("Off.");
      await choose("Omar Diaz");
      fireEvent.change(day(), { target: { value: "2027-05-01" } });
      page.stored = answerOf({ ...off, ...basis });
      await act(() => page.client.invalidateQueries());
      await screen.findByText(basis.currency.toUpperCase());
      await screen.findByText(new RegExp(basis.timeZone, "u"));
      fireEvent.submit(screen.getByRole("form", { name: "Set up expenses" }));
      expect(button("Turn on")).toHaveProperty("disabled", true);
      expect(write).not.toHaveBeenCalled();
      await press("I’ve checked the day and currency");
      write.mockReturnValueOnce(
        refused("stale", "Somebody changed this setup."),
      );
      await press("Turn on");
      await screen.findByText("Somebody changed this setup.");
      expect(sent(0)).toMatchObject({
        expectedTimeZone: basis.timeZone,
        expectedCurrency: basis.currency,
        reviewerId: OMAR,
        startsOn: "2027-05-01",
      });
    },
  );

  it.each([403, 404])(
    "withdraws names, choices and the lost command on a denied refresh (%s)",
    async (status) => {
      const legalEntities = [
        { id: ENTITY, name: "Quiet Org Inc." },
        { id: SECOND, name: "Second Inc." },
      ];

      page.stored = { legalEntities, setup: null };
      show();

      const entity = await screen.findByRole("combobox", {
        name: "Legal entity",
      });

      page.stored = { legalEntities, setup: { ...on, legalEntityId: SECOND } };
      fireEvent.click(entity);
      const option = await screen.findByRole("option", { name: "Second Inc." });

      fireEvent.pointerDown(option, { pointerType: "mouse" });
      fireEvent.click(option);
      await screen.findByText(/Rita Chen reviews\./u);
      write.mockReturnValueOnce(lost());
      await turnOff();
      await screen.findByText(UNKNOWN);
      expect(button("Send it again")).toBeTruthy();
      expect(entity.textContent).toContain("Second Inc.");
      expect(
        screen.getByRole("form", { name: "Set up expenses" }),
      ).toBeTruthy();
      page.denied = status;
      await act(() => page.client.invalidateQueries());
      await screen.findByText(/Expenses weren’t found\./u);
      expect(document.body.textContent).not.toMatch(
        /Rita Chen|Second Inc\.|Quiet Org Inc\./u,
      );
      expect(
        screen.queryByRole("combobox", { name: "Legal entity" }),
      ).toBeNull();
      expect(
        screen.queryByRole("form", { name: "Set up expenses" }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Turn off" })).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Send it again" }),
      ).toBeNull();
      expect(screen.queryByText(UNKNOWN)).toBeNull();
      expect(screen.queryByText(/may be out of date/u)).toBeNull();
    },
  );

  it("keeps what was typed after a stale answer, shows what is stored now, and saves on top of that", async () => {
    show();
    await screen.findByText("Off.");
    await choose("Omar Diaz");
    fireEvent.change(day(), { target: { value: "2027-05-01" } });
    write.mockImplementationOnce(() => {
      page.stored = answerOf(on);

      return refused("stale", "Somebody changed this setup in the meantime.");
    });
    fireEvent.click(button("Turn on"));

    await expect(
      screen.findByText("Somebody changed this setup in the meantime."),
    ).resolves.toBeTruthy();
    await expect(
      screen.findByText(/Rita Chen reviews\./u),
    ).resolves.toBeTruthy();
    expect(day().value).toBe("2027-05-01");
    expect(reviewer().textContent).toContain("Omar Diaz");

    write.mockReturnValue(saved("on", 2, "2027-05-01"));
    await waitFor(() =>
      expect(button("Save changes")).toHaveProperty("disabled", false),
    );
    fireEvent.click(button("Save changes"));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(sent(1)).toMatchObject({ expectedVersion: 1, reviewerId: OMAR });
    expect(sent(1)?.commandId).not.toBe(sent(0)?.commandId);
  });

  it("sends the version the person saw, not one a quiet reload brought", async () => {
    show();
    await screen.findByText("Off.");
    await choose("Omar Diaz");
    page.stored = answerOf({ ...on, version: 4 });
    await act(() => page.client.invalidateQueries());
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockReturnValue(refused("stale", "Somebody changed this setup."));
    fireEvent.click(button("Save changes"));
    await screen.findByText("Somebody changed this setup.");
    expect(sent(0)).toMatchObject({ expectedVersion: 0 });
  });

  it("sends the same request again after a lost answer, and a new one once something changed", async () => {
    show();
    await screen.findByText("Off.");
    await choose("Omar Diaz");
    write.mockResolvedValue(new Response("", { status: 502 }));
    fireEvent.click(button("Turn on"));
    await expect(
      screen.findByText("It may have been saved"),
    ).resolves.toBeTruthy();

    const again = async (times: number) => {
      await waitFor(() =>
        expect(button("Turn on")).toHaveProperty("disabled", false),
      );
      fireEvent.click(button("Turn on"));
      await waitFor(() => expect(write).toHaveBeenCalledTimes(times));
    };

    await again(2);
    expect(sent(1)).toEqual(sent(0));
    await waitFor(() =>
      expect(screen.getByText("It may have been saved")).toBeTruthy(),
    );
    fireEvent.change(day(), { target: { value: "2027-05-01" } });
    await again(3);
    expect(sent(2)?.commandId).not.toBe(sent(0)?.commandId);
  });

  it("keeps the typed answers while a second save is running", async () => {
    page.stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    await choose("Omar Diaz");
    write.mockImplementationOnce(() => {
      page.stored = answerOf({
        ...on,
        version: 2,
        current: planned(TODAY, OMAR),
      });

      return saved("on", 2);
    });
    fireEvent.click(button("Save changes"));
    await screen.findByText("Saved");
    fireEvent.change(day(), { target: { value: "2027-06-01" } });
    let answer: (response: Response) => void = () => undefined;
    write.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    fireEvent.click(button("Save changes"));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    fireEvent.click(button("Saving…"));
    expect(day().value).toBe("2027-06-01");
    await act(async () => {
      answer(saved("on", 3, "2027-06-01"));
      await Promise.resolve();
    });
    await screen.findByText("Saved");
    expect(write).toHaveBeenCalledTimes(2);
  });

  it("says it was saved, and that the rest may be old, when the setup can’t be read again", async () => {
    show();
    await screen.findByText("Off.");
    await choose("Omar Diaz");
    write.mockImplementation(() => {
      page.readFails = true;

      return saved("on", 1);
    });
    fireEvent.click(button("Turn on"));
    await expect(screen.findByText("Saved")).resolves.toBeTruthy();
    expect(screen.getByText(/may be out of date/u)).toBeTruthy();
    expect(button("Turn on")).toHaveProperty("disabled", true);
    fireEvent.submit(screen.getByRole("form", { name: "Set up expenses" }));
    expect(write).toHaveBeenCalledOnce();

    page.readFails = false;
    page.stored = answerOf({ ...on, current: planned(TODAY, OMAR) });
    fireEvent.click(button("Try again"));
    await waitFor(() =>
      expect(screen.queryByText(/may be out of date/u)).toBeNull(),
    );
    await press("Save changes");
    await screen.findAllByText(/Nothing is different yet/u);
    expect(write).toHaveBeenCalledOnce();
  });

  it("waits for the saved version even when a successful read still shows the previous plan", async () => {
    page.stored = answerOf(on);
    show();
    await screen.findByText(/Rita Chen reviews\./u);
    write.mockReturnValueOnce(saved("off", 2));
    await turnOff();
    await screen.findByText("Saved");
    expect(button("Turn off").getAttribute("aria-disabled")).toBe("true");
    expect(button("Save changes")).toHaveProperty("disabled", true);
    page.stored = answerOf({ ...on, version: 2, current: offFrom(TODAY) });
    await press("Refresh setup");
    await screen.findByText("Off.");
    await waitFor(() =>
      expect(button("Turn on")).toHaveProperty("disabled", false),
    );
    expect(write).toHaveBeenCalledOnce();
  });

  it("offers another try when the setup didn’t load", async () => {
    page.readFails = true;
    show();
    await expect(
      screen.findByText("The setup didn’t load"),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Off.")).toBeNull();
    page.readFails = false;
    fireEvent.click(button("Try again"));
    await expect(screen.findByText("Off.")).resolves.toBeTruthy();
  });
});
