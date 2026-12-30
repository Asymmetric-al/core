// @vitest-environment jsdom
import { act, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPeoplePage,
  LIST,
  WORKERS,
  ASSOCIATED,
  MAY_USE,
  id,
  person,
  takesPart,
  mayUse,
  peoplePage,
  worker,
  saved,
  says,
  openPeople,
  press,
  pick,
  askForIdentity,
  tick,
  openAdd,
} from "./support-people-harness";

describe("AL-1137: lost answers, retries and stale lists", () => {
  let page: ReturnType<typeof createPeoplePage>;

  beforeEach(() => {
    page = createPeoplePage();

    return page.dispose;
  });

  it("repeats the very same command after an unknown outcome", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    page.api.save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await expect(
      panel.findByText("It may have been saved"),
    ).resolves.toBeTruthy();
    page.api.save = () =>
      says(saved({ outcome: "exact_replay", association: "started" }));
    press(panel, "Save");
    await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
    expect(page.sent[1]).toEqual(page.sent[0]);
  });

  it("reports a partially successful retry without claiming access is still blocked", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    page.api.save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    page.api.people = () =>
      says(
        peoplePage([person(1, "Avery Stone", { ...takesPart(), ...mayUse })]),
      );
    page.api.save = () =>
      says(
        saved({
          outcome: "exact_replay",
          association: "started",
          access: "blocked",
          accessProblem: "no_login",
        }),
      );
    press(panel, "Save");
    await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
    expect(panel.getByRole("listitem").textContent).toContain(MAY_USE);
    expect(panel.getByRole("status").textContent).toBe(
      "Your earlier request recorded the association for Avery Stone without granting workspace access. Check the latest People & access list for current details.",
    );
    expect(page.sent[1]).toEqual(page.sent[0]);
  });

  it("lets a lost answer be asked for again after the chosen time has passed", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    fireEvent.change(panel.getByLabelText("Starts"), {
      target: { value: "2099-01-01T09:00" },
    });
    page.api.save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    vi.spyOn(Date, "now").mockReturnValue(new Date(2099, 0, 1, 9, 1).getTime());
    page.api.save = () =>
      says(saved({ outcome: "exact_replay", association: "started" }));
    press(panel, "Save");
    vi.restoreAllMocks();
    await waitFor(() => expect(page.sent).toHaveLength(2));
    expect(page.sent[1]).toEqual(page.sent[0]);
  });

  it("holds a time that was changed after a lost answer against the clock of now", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    const starts = panel.getByLabelText("Starts");
    fireEvent.change(starts, { target: { value: "2099-01-01T09:00" } });
    page.api.save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    vi.spyOn(Date, "now").mockReturnValue(
      new Date(2099, 0, 1, 9, 20).getTime(),
    );
    fireEvent.change(starts, { target: { value: "2099-01-01T09:15" } });
    press(panel, "Save");
    vi.restoreAllMocks();
    await expect(
      panel.findByRole("link", { name: "Choose a time that hasn’t passed." }),
    ).resolves.toBeTruthy();
    expect(page.sent).toHaveLength(1);
  });

  it("says that it wasn’t saved once the server refuses after a lost answer", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, MAY_USE);
    page.api.save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");

    for (const refusal of [
      () => says({ code: "no_login", error: "No sign-in here." }, 409),
      askForIdentity,
    ]) {
      page.api.save = refusal;
      press(panel, "Save");
      await expect(panel.findByText("It wasn’t saved")).resolves.toBeTruthy();
      expect(panel.queryByText("It may have been saved")).toBeNull();
    }
  });

  it("sends a new command once the time was changed after a lost answer", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    const starts = panel.getByLabelText("Starts");
    fireEvent.change(starts, { target: { value: "2099-01-01T09:00" } });
    page.api.save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    fireEvent.change(starts, { target: { value: "2099-01-02T09:00" } });
    press(panel, "Save");
    await waitFor(() => expect(page.sent).toHaveLength(2));
    expect(page.sent[1]?.startsAt).not.toBe(page.sent[0]?.startsAt);
    expect(page.sent[1]?.commandId).not.toBe(page.sent[0]?.commandId);
  });

  it.each([
    ["saved", "Avery Stone was given access to the Support Workspace."],
    ["refused", "It wasn’t saved"],
  ])(
    "takes no change while a save is running, so a person is %s under their own name",
    async (outcome, words) => {
      const view = page.show();
      const panel = await openAdd(view);
      await pick(view, "Avery Stone");
      tick(panel, ASSOCIATED);
      tick(panel, MAY_USE);
      const answer = Promise.withResolvers<Response>();
      page.api.save = () => answer.promise;
      const starts = panel.getByLabelText("Starts");
      starts.focus();
      press(panel, "Save");
      await panel.findByRole("button", { name: "Saving…" });
      expect(starts.hasAttribute("readonly")).toBe(true);
      expect(starts.hasAttribute("disabled")).toBe(false);
      expect(document.activeElement).toBe(starts);
      tick(panel, MAY_USE);
      expect(
        panel
          .getByRole("checkbox", { name: MAY_USE })
          .getAttribute("aria-checked"),
      ).toBe("true");
      const picker = view.getByRole("combobox", { name: "Missionary" });
      fireEvent.click(picker);
      fireEvent.click(await view.findByRole("option", { name: "Blake Reed" }));
      expect(picker.textContent).toContain("Avery Stone");
      answer.resolve(
        outcome === "saved"
          ? Response.json(saved({ access: "given" }))
          : Response.json({ code: "no_login", error: "No." }, { status: 409 }),
      );
      await expect(panel.findByText(words)).resolves.toBeTruthy();
      expect(view.container.textContent).toContain("Avery Stone");
      expect(view.container.textContent).not.toContain("Blake Reed");
    },
  );

  it("keeps the command of a lost answer through a password question", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, MAY_USE);
    page.api.save = () => Promise.reject(new TypeError("offline"));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    page.api.save = askForIdentity;
    press(panel, "Save");
    fireEvent.change(await view.findByLabelText("Current password"), {
      target: { value: "a phrase" },
    });
    await panel.findByText("Confirm your identity to continue.");
    expect(panel.getByText("It may have been saved")).toBeTruthy();
    expect(panel.queryByText("It wasn’t saved")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Confirm identity" }));
    fireEvent.click(await view.findByRole("button", { name: "Done" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    tick(panel, MAY_USE);
    tick(panel, ASSOCIATED);
    expect(panel.queryByText("It wasn’t saved")).toBeNull();
    expect(panel.queryByText("Confirm your identity to continue.")).toBeNull();
    expect(
      panel.getByText(
        "Your earlier request may have been saved. Check the list before sending a different request.",
      ),
    ).toBeTruthy();
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    expect(panel.getByText("It may have been saved")).toBeTruthy();
    page.api.save = () =>
      says(saved({ outcome: "exact_replay", access: "given" }));
    fireEvent.click(await panel.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(page.sent).toHaveLength(3));
    expect(new Set(page.sent.map(({ commandId }) => commandId)).size).toBe(1);
  });

  it("goes on naming the person it will save when they have come onto the list meanwhile", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    await page.refuseAsAssociated(panel);
    const picker = view.getByRole("combobox", { name: "Missionary" });
    expect(picker.textContent).toContain("Avery Stone");
    tick(panel, ASSOCIATED);
    tick(panel, MAY_USE);
    page.api.save = () => says(saved({ access: "given" }));
    press(panel, "Save");
    await waitFor(() => expect(page.sent).toHaveLength(2));
    expect(page.sent[1]).toMatchObject({ workerId: id(4), giveAccess: true });
  });

  it("repeats the very same command after a lost answer that did reach the list", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    page.api.save = () => Promise.reject(new TypeError("offline"));
    page.api.people = () =>
      says(peoplePage([person(1, "Avery Stone", takesPart())]));
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    await panel.findByRole("listitem");
    expect(
      view.getByRole("combobox", { name: "Missionary" }).textContent,
    ).toContain("Avery Stone");
    page.api.save = () =>
      says(saved({ outcome: "exact_replay", association: "started" }));
    press(panel, "Save");
    await expect(
      panel.findByText(
        "Your earlier request for Avery Stone was recorded. Check the latest People & access list for current details.",
      ),
    ).resolves.toBeTruthy();
    expect(page.sent[1]).toEqual(page.sent[0]);
  });

  it("keeps the chosen person when the missionaries can’t be read again, or no longer name them", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");

    for (const answer of [
      () => says({ error: "x" }, 503),
      () => says({ workers: [worker(2, "Blake Reed")] }),
    ]) {
      page.api.workers = answer;
      const before = page.asked.filter((url) => url === WORKERS).length;
      await page.readMissionariesAgain();
      expect(page.asked.filter((url) => url === WORKERS)).toHaveLength(
        before + 1,
      );
      expect(panel.queryByText("The missionaries couldn’t load.")).toBeNull();
      expect(
        view.getByRole("combobox", { name: "Missionary" }).textContent,
      ).toContain("Avery Stone");
    }
  });

  it("says that the missionaries couldn’t load when none were ever read", async () => {
    page.api.workers = () => says({ error: "x" }, 503);
    const view = page.show();
    const panel = await openAdd(view);
    await expect(
      panel.findByText("The missionaries couldn’t load."),
    ).resolves.toBeTruthy();
  });

  it("names a protected person in the saved message as the list does", async () => {
    page.api.workers = () =>
      says({
        workers: [
          worker(1, "Avery Stone", {
            publicAlias: "Sam",
            securityLevel: "high_risk",
          }),
          worker(2, "Blake Reed", { securityLevel: "restricted" }),
          worker(3, "Casey Lane", { securityLevel: "sensitive" }),
        ],
      });
    const view = page.show();
    const panel = await openPeople(view);

    for (const [real, shown] of [
      ["Avery Stone", "Sam"],
      ["Blake Reed", "Name withheld"],
      ["Casey Lane", "Casey Lane"],
    ] as const) {
      fireEvent.click(
        await panel.findByRole("button", { name: "Add a person" }),
      );
      await pick(view, real);
      tick(panel, ASSOCIATED);
      press(panel, "Save");
      await expect(
        panel.findByText(`An association was recorded for ${shown}.`),
      ).resolves.toBeTruthy();
    }
  });

  it.each([
    ["was saved", () => says(saved({ association: "started" })), 0],
    ["was refused", () => says({ error: "Not possible now." }, 409), 1],
  ])(
    "waits for the list of people alone once a change %s, and still reads the rest again",
    async (_outcome, answer, formsLeft) => {
      const view = page.show();
      const panel = await openAdd(view);
      await pick(view, "Avery Stone");
      tick(panel, ASSOCIATED);
      page.api.save = answer;
      page.api.people = () =>
        says(peoplePage([person(1, "Avery Stone", takesPart())]));
      page.api.assignments = () => new Promise(() => {});
      page.asked.length = 0;
      press(panel, "Save");
      await panel.findByRole("listitem");
      await waitFor(() => expect(panel.queryByText("Saving…")).toBeNull());
      expect(panel.queryAllByRole("form")).toHaveLength(formsLeft);
      expect(page.asked).toContain(LIST);
    },
  );

  it("keeps the saved message and marks the list as old when it can’t be read again", async () => {
    page.api.people = () => says(peoplePage([person(2, "Blake Reed")]));
    const view = page.show();
    const panel = await openPeople(view);
    await panel.findByRole("listitem");
    press(panel, "Add a person");
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    page.api.people = () => says({ error: "x" }, 503);
    press(panel, "Save");
    await expect(
      panel.findByText("An association was recorded for Avery Stone."),
    ).resolves.toBeTruthy();
    expect(panel.getByText("Couldn’t refresh the people")).toBeTruthy();
    expect(panel.getByRole("listitem").textContent).toContain("Blake Reed");
  });

  it("blocks an open withdrawal on a stale list and keeps the reviewed grant after refresh", async () => {
    page.api.people = () =>
      says(peoplePage([person(1, "Avery Stone", mayUse)]));
    const view = page.show();
    const panel = await openPeople(view);
    fireEvent.click(
      await panel.findByRole("button", {
        name: "Withdraw access of Avery Stone",
      }),
    );
    page.api.people = () => says({ error: "x" }, 503);
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await panel.findByText("Couldn’t refresh the people");
    const submit = panel.getByRole("button", { name: "Withdraw access" });
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    await act(async () => {
      fireEvent.click(submit);
      fireEvent.submit(panel.getByRole("form"));
    });
    expect(page.sent).toEqual([]);

    page.api.people = () =>
      says(
        peoplePage([
          person(1, "Avery Stone", {
            access: mayUse.access.map((grant) => ({
              ...grant,
              grantVersion: id(6),
            })),
          }),
        ]),
      );
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(submit.getAttribute("aria-disabled")).not.toBe("true"),
    );
    fireEvent.click(submit);
    await waitFor(() =>
      expect(page.sent[0]).toMatchObject({ grantVersion: id(7) }),
    );
  });

  it("allows only the same unanswered command while the list is stale", async () => {
    const view = page.show();
    const panel = await openAdd(view);
    await pick(view, "Avery Stone");
    tick(panel, ASSOCIATED);
    page.api.save = () => Promise.reject(new TypeError("offline"));
    page.api.people = () => says({ error: "x" }, 503);
    press(panel, "Save");
    await panel.findByText("It may have been saved");
    await panel.findByText("Couldn’t refresh the people");
    tick(panel, MAY_USE);
    expect(
      panel.getByRole("button", { name: "Save" }).getAttribute("aria-disabled"),
    ).toBe("true");
    await act(async () => {
      fireEvent.submit(panel.getByRole("form"));
    });
    expect(page.sent).toHaveLength(1);

    tick(panel, MAY_USE);
    page.api.save = () =>
      says(saved({ outcome: "exact_replay", association: "started" }));
    press(panel, "Save");
    await waitFor(() => expect(panel.queryByRole("form")).toBeNull());
    expect(page.sent[1]).toEqual(page.sent[0]);
    expect(panel.getByText("Couldn’t refresh the people")).toBeTruthy();
    expect(panel.getByRole("status").textContent).toContain(
      "Your earlier request",
    );
  });

  it("offers no step again on a list it could not read again after a saved change", async () => {
    page.api.people = () =>
      says(peoplePage([person(1, "Avery Stone", takesPart())]));
    const view = page.show();
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    press(panel, "Give access to Avery Stone");
    page.api.save = () => says(saved({ access: "given" }));
    page.api.people = () => says({ error: "x" }, 503);
    press(panel, "Give access");
    await panel.findByText(
      "Avery Stone was given access to the Support Workspace.",
    );

    for (const name of [
      "Add a person",
      "Give access to Avery Stone",
      "End association of Avery Stone",
    ]) {
      expect(
        panel.getByRole("button", { name }).getAttribute("aria-disabled"),
      ).toBe("true");
    }

    page.api.people = () =>
      says(
        peoplePage([person(1, "Avery Stone", { ...takesPart(), ...mayUse })]),
      );
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await expect(
      panel.findByRole("button", { name: "Withdraw access of Avery Stone" }),
    ).resolves.toBeTruthy();
    expect(
      panel
        .getByRole("button", { name: "Add a person" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
  });
});
