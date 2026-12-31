// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createPeoplePage,
  PEOPLE,
  VIEW,
  ASSOCIATED,
  MAY_USE,
  NO_ACCESS,
  BETWEEN,
  EAST,
  id,
  person,
  takesPart,
  mayUse,
  peoplePage,
  saved,
  says,
  opener,
  openPeople,
  press,
} from "./support-people-harness";

describe("AL-1137: reading people and paging through assignments", () => {
  let page: ReturnType<typeof createPeoplePage>;

  beforeEach(() => {
    page = createPeoplePage();

    return page.dispose;
  });

  it("promises a look at the account only if the organization shows it to missionaries", async () => {
    page.api.people = () =>
      says(peoplePage([person(1, "Avery Stone", takesPart())]));
    const panel = await openPeople(page.show());
    await panel.findByText("Avery Stone");
    press(panel, "Give access to Avery Stone");
    expect(
      panel.getByText(
        /^They can open this support account when they sign in, if your organization shows it to missionaries\./u,
      ),
    ).toBeTruthy();
    press(panel, "Cancel");
    press(panel, "Add a person");
    expect(
      panel.getByText(
        "This person can open this support account when they sign in, if your organization shows it to missionaries.",
      ),
    ).toBeTruthy();
  });

  it("opens for one assignment at a time and asks about that one alone", async () => {
    page.api.people = (query) =>
      says(
        peoplePage([
          query.get("supportAssignmentId") === EAST
            ? person(1, "Avery Stone")
            : person(2, "Blake Reed"),
        ]),
      );
    const view = page.show(VIEW);
    const east = await openPeople(view);
    await expect(east.findByText("Avery Stone")).resolves.toBeTruthy();
    expect(page.asked).toContain(`${PEOPLE}?supportAssignmentId=${EAST}`);
    expect(
      view
        .getByRole("button", { name: opener("East field") })
        .getAttribute("aria-expanded"),
    ).toBe("true");

    const west = await openPeople(view, "West field");
    await expect(west.findByText("Blake Reed")).resolves.toBeTruthy();
    expect(view.queryByText("Avery Stone")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: opener("West field") }));
    expect(view.queryByText("Blake Reed")).toBeNull();
  });

  it("shows the two facts apart, each with its exact times", async () => {
    page.api.people = () =>
      says(
        peoplePage([
          person(1, "Avery Stone", {
            ...takesPart({
              endsAt: "2027-02-01T12:00:00Z",
              reason: "no_longer_takes_part",
            }),
          }),
          person(2, "Blake Reed", mayUse),
        ]),
      );
    const view = page.show(VIEW);
    const panel = await openPeople(view);
    const [avery, blake] = await panel.findAllByRole("listitem");
    expect(avery?.textContent).toContain(ASSOCIATED);
    expect(avery?.textContent).toContain(NO_ACCESS);
    expect(avery?.textContent).not.toContain(MAY_USE);
    expect(
      [...(avery?.querySelectorAll("time") ?? [])].map((time) =>
        time.getAttribute("datetime"),
      ),
    ).toEqual(["2026-12-21T09:00:00Z", "2027-02-01T12:00:00Z"]);
    expect(blake?.textContent).toContain(MAY_USE);
    expect(blake?.textContent).toContain(
      "Not associated with this support balance",
    );
    expect(blake?.textContent).not.toContain(ASSOCIATED);
    expect(panel.queryAllByRole("button")).toEqual([]);
  });

  it("never says nobody was added when the people can’t be read", async () => {
    page.api.people = () => says({ error: "x" }, 503);
    const view = page.show();
    const panel = await openPeople(view);
    await expect(
      panel.findByText("The people couldn’t load"),
    ).resolves.toBeTruthy();
    expect(panel.queryByText("Nobody has been added yet")).toBeNull();
    expect(panel.queryByRole("button", { name: "Add a person" })).toBeNull();
  });

  it("takes the names away once the server no longer answers this reader", async () => {
    page.api.people = () => says(peoplePage([person(1, "Avery Stone")]));
    const view = page.show(VIEW);
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    page.api.people = () => says({ error: "x" }, 404);
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(view.queryByText("Avery Stone")).toBeNull());
    expect(panel.getByText("You can’t see these people")).toBeTruthy();
  });

  it.each(["failed", "cancelled"])(
    "keeps names and the open form hidden after a denied page and a %s reread",
    async (outcome) => {
      page.api.people = () =>
        says(peoplePage([person(1, "Avery Stone", mayUse)], true));
      const view = page.show();
      const panel = await openPeople(view);
      await panel.findByRole("listitem");
      press(panel, "Withdraw access of Avery Stone");
      await panel.findByRole("form");

      const recovery = Promise.withResolvers<Response>();
      page.api.people = (query) =>
        query.has("before") ? says({ error: "x" }, 403) : recovery.promise;
      press(panel, "Show more people");
      await panel.findByText("You can’t see these people");
      expect(panel.queryByRole("listitem")).toBeNull();
      expect(panel.queryByRole("form")).toBeNull();
      expect(view.container.textContent).not.toContain("Avery Stone");
      expect(page.asked.filter((url) => url.startsWith(PEOPLE))).toHaveLength(
        3,
      );

      if (outcome === "cancelled") {
        await act(() => page.client.cancelQueries());
      } else {
        recovery.resolve(Response.json({ error: "x" }, { status: 503 }));
      }

      await waitFor(() => expect(page.client.isFetching()).toBe(0));
      page.api.people = () => says({ error: "x" }, 503);
      await act(() => page.client.refetchQueries());
      expect(panel.getByText("You can’t see these people")).toBeTruthy();
      expect(view.container.textContent).not.toContain("Avery Stone");
      expect(panel.queryByRole("button", { name: "Add a person" })).toBeNull();

      page.api.people = () => says(peoplePage([person(2, "Blake Reed")]));
      fireEvent.click(view.getByRole("button", { name: "Refresh" }));
      await waitFor(() =>
        expect(panel.getByRole("listitem").textContent).toContain("Blake Reed"),
      );
      expect(panel.queryByRole("form")).toBeNull();
      expect(view.container.textContent).not.toContain("Avery Stone");
      expect(panel.getByRole("button", { name: "Add a person" })).toBeTruthy();
      expect(page.sent).toEqual([]);
    },
  );

  it("discards the open form when a denied page is immediately followed by a new list", async () => {
    page.api.people = () =>
      says(peoplePage([person(1, "Avery Stone", mayUse)], true));
    const view = page.show();
    const panel = await openPeople(view);
    await panel.findByRole("listitem");
    press(panel, "Withdraw access of Avery Stone");
    await panel.findByRole("form");

    page.api.people = (query) =>
      query.has("before")
        ? says({ error: "x" }, 403)
        : says(peoplePage([person(2, "Blake Reed")]));
    press(panel, "Show more people");
    await waitFor(() =>
      expect(panel.getByRole("listitem").textContent).toContain("Blake Reed"),
    );
    expect(panel.queryByRole("form")).toBeNull();
    expect(view.container.textContent).not.toContain("Avery Stone");
    expect(page.sent).toEqual([]);
  });

  it("drops a named receipt on denial and stays closed across a failed refresh", async () => {
    page.api.people = () => says(peoplePage([person(1, "Avery Stone")]));
    const view = page.show();
    const panel = await openPeople(view);
    await panel.findByRole("listitem");
    press(panel, "Give access to Avery Stone");
    page.api.save = () => says(saved({ access: "given" }));
    press(panel, "Give access");
    await waitFor(() =>
      expect(panel.getByRole("status").textContent).toContain("Avery Stone"),
    );
    page.api.people = () => says({ error: "x" }, 403);
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await panel.findByText("You can’t see these people");
    expect(view.container.textContent).not.toContain("Avery Stone");
    page.api.people = () => says({ error: "x" }, 503);
    await act(() => page.client.refetchQueries());
    expect(panel.getByText("You can’t see these people")).toBeTruthy();
    expect(view.container.textContent).not.toContain("Avery Stone");
    page.api.people = () => says(peoplePage([person(2, "Blake Reed")]));
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(panel.getByRole("listitem").textContent).toContain("Blake Reed"),
    );
    expect(view.container.textContent).not.toContain("Avery Stone");
  });

  it("keeps pagination and changes locked until the full list refresh succeeds", async () => {
    const first = () =>
      says(peoplePage([person(1, "Avery Stone", takesPart())], true));

    page.api.people = first;
    const view = page.show();
    const panel = await openPeople(view);
    await panel.findByRole("button", { name: "Show more people" });
    page.api.people = () => says({ error: "x" }, 503);
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await panel.findByText("Couldn’t refresh the people");
    const more = panel.getByRole("button", { name: "Show more people" });
    const add = panel.getByRole("button", { name: "Add a person" });
    await act(async () => {
      fireEvent.click(more);
    });
    expect(page.asked.some((url) => url.includes("before="))).toBe(false);
    expect(more.getAttribute("aria-disabled")).toBe("true");
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect(panel.getByText("Couldn’t refresh the people")).toBeTruthy();
    page.api.people = (query) =>
      query.has("before")
        ? says(peoplePage([person(2, "Blake Reed")]))
        : first();
    fireEvent.click(view.getByRole("button", { name: "Refresh" }));
    await waitFor(() =>
      expect(more.getAttribute("aria-disabled")).not.toBe("true"),
    );
    expect(add.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(more);
    await waitFor(() => expect(panel.getAllByRole("listitem")).toHaveLength(2));
  });

  it("shows more people on request and puts the focus on the first new one", async () => {
    page.api.people = (query) =>
      query.get("before") === id(1)
        ? says(peoplePage([person(2, "Blake Reed")]))
        : says(peoplePage([person(1, "Avery Stone")], true));
    const view = page.show(VIEW);
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    const more = panel.getByRole("button", { name: "Show more people" });
    more.focus();
    expect(document.activeElement).toBe(more);
    fireEvent.click(more);
    await panel.findByText("Blake Reed");
    const [, blake] = panel.getAllByRole("listitem");
    expect(blake?.textContent).toContain("Blake Reed");
    await waitFor(() => expect(document.activeElement).toBe(blake));
  });

  it("judges each person by the clock of the reading that named them", async () => {
    page.api.people = (query) =>
      query.get("before") === id(1)
        ? says({
            ...peoplePage([
              person(2, "Blake Reed", takesPart({ endsAt: BETWEEN })),
            ]),
            observedAt: "2026-12-23T10:20:00Z",
          })
        : says(
            peoplePage(
              [person(1, "Avery Stone", takesPart({ endsAt: BETWEEN }))],
              true,
            ),
          );
    const panel = await openPeople(page.show());
    await panel.findByRole("listitem");
    press(panel, "Show more people");
    await waitFor(() => expect(panel.getAllByRole("listitem")).toHaveLength(2));
    const [avery, blake] = panel.getAllByRole("listitem");
    expect(avery?.textContent).toContain(ASSOCIATED);
    expect(blake?.textContent).toContain(
      "Not associated with this support balance",
    );
    expect(
      panel.getByRole("button", { name: "Change the end of Avery Stone" }),
    ).toBeTruthy();
    expect(
      panel.queryByRole("button", { name: "Change the end of Blake Reed" }),
    ).toBeNull();
  });

  it("reads the list again from the start when the last person shown has gone from it", async () => {
    page.api.people = (query) =>
      query.has("before")
        ? says({ error: "x" }, 404)
        : says(
            peoplePage(
              page.asked.some((url) => url.includes("before="))
                ? [person(2, "Blake Reed")]
                : [person(1, "Avery Stone")],
              true,
            ),
          );
    const view = page.show(VIEW);
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    const said: string[] = [];

    const observer = new MutationObserver(() => {
      said.push(view.container.textContent);
    });

    observer.observe(view.container, { childList: true, subtree: true });
    press(panel, "Show more people");
    await panel.findByText("Blake Reed");
    observer.disconnect();
    expect(said.join(" ")).not.toMatch(
      /You can’t see these people|couldn’t load|Couldn’t refresh/u,
    );
    await waitFor(() =>
      expect(
        panel
          .getByRole("button", { name: "Show more people" })
          .getAttribute("aria-disabled"),
      ).not.toBe("true"),
    );
  });

  it("takes the names away when showing more proves that the reader lost the right", async () => {
    page.api.people = () => says(peoplePage([person(1, "Avery Stone")], true));
    const view = page.show(VIEW);
    const panel = await openPeople(view);
    await panel.findByText("Avery Stone");
    page.api.people = () => says({ error: "x" }, 404);
    press(panel, "Show more people");
    await expect(
      panel.findByText("You can’t see these people"),
    ).resolves.toBeTruthy();
    expect(view.queryByText("Avery Stone")).toBeNull();
  });

  it("tells a reader who can’t change the list who adds people", async () => {
    const words = "Finance staff add people and give access.";
    const reader = page.show(VIEW);
    const panel = await openPeople(reader);
    await panel.findByText("Nobody has been added yet");
    expect(panel.getByText(words)).toBeTruthy();
    cleanup();
    const manager = page.show();
    const managed = await openPeople(manager);
    await managed.findByText("Nobody has been added yet");
    expect(managed.queryByText(words)).toBeNull();
  });

  it("marks the mandatory reason field as required when ending an association", async () => {
    page.api.people = () =>
      says(peoplePage([person(1, "Avery Stone", takesPart())]));
    const panel = await openPeople(page.show());
    await panel.findByText("Avery Stone");
    press(panel, "End association of Avery Stone");
    expect(
      panel
        .getByRole("radiogroup", { name: "Reason" })
        .getAttribute("aria-required"),
    ).toBe("true");
  });
});
