// @vitest-environment jsdom

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { SupportSavedView } from "../../../../../../../apps/admin/features/support-hub/types";
import { supportConversation } from "../support-conversation";
import {
  API,
  card,
  closeWorld,
  conversation,
  COVERED_GIFTS,
  DONOR_CARE,
  EVERYTHING,
  GIFTS,
  lane,
  me,
  openInbox,
  openWorld,
  pressKey,
  tab,
  world,
} from "../unassigned-inbox-fixture";

beforeEach(openWorld);

afterEach(closeWorld);

describe("Support inbox: the inbox filter", () => {
  const inboxFilter = () =>
    screen.getByRole("combobox", { name: "Inbox filter" });

  const inboxList = () => screen.getByRole("listbox", { name: "Inbox filter" });

  async function openFilter() {
    fireEvent.mouseDown(inboxFilter());

    return within(await screen.findByRole("listbox", { name: "Inbox filter" }));
  }

  function pick(option: HTMLElement) {
    fireEvent.pointerDown(option, { pointerType: "mouse", buttons: 1 });
    fireEvent.click(option);
  }

  const namesIn = (group: HTMLElement) =>
    within(group)
      .getAllByRole("option")
      .map(({ textContent }) => textContent);

  beforeEach(() => {
    world.inboxes = [DONOR_CARE, COVERED_GIFTS];
    world.rows = [
      ...EVERYTHING,
      conversation("gift-new", "A gift in memory", { inboxId: GIFTS }),
      conversation("gift-mine", "A gift of stock", {
        inboxId: GIFTS,
        assignee: me,
      }),
    ];
  });

  it("offers the inbox a person covers first and narrows every list and count to it", async () => {
    openInbox("?view=unassigned");
    await lane("Open conversations, 3 items");
    expect(within(inboxFilter()).getByText("All inboxes")).toBeTruthy();

    const options = await openFilter();

    expect(namesIn(inboxList())).toEqual([
      "All inboxes",
      "Gifts",
      "Donor Care",
    ]);
    expect(namesIn(options.getByRole("group", { name: "You cover" }))).toEqual([
      "Gifts",
    ]);
    expect(
      namesIn(options.getByRole("group", { name: "Other inboxes" })),
    ).toEqual(["Donor Care"]);
    pick(options.getByRole("option", { name: "Gifts" }));

    const open = await lane("Open conversations, 2 items");
    expect(
      open.getByRole("button", { name: /^A gift in memory/ }),
    ).toBeTruthy();
    expect(
      open.getByRole("button", { name: /^Forgotten since January/ }),
    ).toBeTruthy();
    expect(within(inboxFilter()).getByText("Gifts")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(inboxFilter()));
    expect(world.address).toBe(`?view=unassigned&inbox=${GIFTS}`);
    expect(tab(/^Unassigned, 2 conversations$/)).toBeTruthy();
    expect(tab(/^Mine, 1 conversation$/)).toBeTruthy();
    expect(tab(/^All, 2 conversations$/)).toBeTruthy();
  });

  it("says on every card nobody has which inbox it is in, until one is chosen", async () => {
    openInbox("?view=unassigned");
    await lane("Open conversations, 3 items");

    expect(
      within(card(/^A gift in memory, .*, inbox Gifts, /)).getByText(
        "Inbox: Gifts",
      ),
    ).toBeTruthy();
    expect(
      within(card(/^Statement for Finance, .*, inbox Donor Care, /)).getByText(
        "Inbox: Donor Care",
      ),
    ).toBeTruthy();
    expect(screen.getAllByText(/^Inbox: /)).toHaveLength(5);
    pick((await openFilter()).getByRole("option", { name: "Gifts" }));

    await lane("Open conversations, 2 items");
    expect(screen.queryByText(/^Inbox: /)).toBeNull();
    expect(card(/^A gift in memory/).getAttribute("aria-label")).not.toContain(
      "inbox",
    );
  });

  it("shows the inbox in the table in place of the assignee while several are mixed, unless the person hides it", async () => {
    openInbox("?view=unassigned&layout=table");
    const table = within(await screen.findByRole("table"));

    const inboxColumn = () =>
      table.queryByRole("columnheader", { name: "Inbox" });

    const assigneeColumn = () =>
      table.queryByRole("columnheader", { name: "Assignee" });

    await waitFor(() => expect(inboxColumn()).toBeTruthy());
    expect(assigneeColumn()).toBeNull();

    const gift = within(
      card(/^A gift in memory/).closest("tr") ?? document.body,
    );

    await expect(gift.findByText("Gifts")).resolves.toBeTruthy();
    pick((await openFilter()).getByRole("option", { name: "Donor Care" }));
    await waitFor(() => expect(inboxColumn()).toBeNull());
    expect(assigneeColumn()).toBeTruthy();
    pick((await openFilter()).getByRole("option", { name: "All inboxes" }));
    await waitFor(() => expect(inboxColumn()).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Columns" }));
    fireEvent.click(
      await screen.findByRole("menuitemcheckbox", { name: "Inbox" }),
    );
    await waitFor(() => expect(inboxColumn()).toBeNull());
  });

  it("still names the inbox there after somebody only looked at that column in another view", async () => {
    openInbox("?view=all&layout=table");
    const table = within(await screen.findByRole("table"));

    const column = (name: string) =>
      table.queryByRole("columnheader", { name });

    const toggle = async (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Columns" }));
      fireEvent.click(await screen.findByRole("menuitemcheckbox", { name }));
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    };

    await waitFor(() => expect(column("Assignee")).toBeTruthy());
    await toggle("Inbox");
    expect(column("Inbox")).toBeTruthy();
    await toggle("Inbox");
    expect(column("Inbox")).toBeNull();
    await toggle("Assignee");
    expect(column("Assignee")).toBeNull();

    fireEvent.click(tab(/^Unassigned/));

    await waitFor(() => expect(column("Inbox")).toBeTruthy());
    await toggle("Waiting");
    fireEvent.click(tab(/^All/));

    await waitFor(() => expect(column("Inbox")).toBeNull());
    expect(column("Waiting")).toBeTruthy();
    expect(column("Assignee")).toBeNull();
  });

  it("does not offer to sort by inbox, so no other view keeps an order nobody sees", async () => {
    openInbox("?view=unassigned&layout=table");
    const table = within(await screen.findByRole("table"));

    const header = within(
      await table.findByRole("columnheader", { name: "Inbox" }),
    );

    expect(header.queryByRole("button")).toBeNull();
    expect(
      within(table.getByRole("columnheader", { name: "Subject" })).getByRole(
        "button",
      ),
    ).toBeTruthy();
  });

  it("offers the inboxes as they are to somebody who covers none", async () => {
    world.inboxes = [DONOR_CARE, { ...COVERED_GIFTS, people: [] }];
    openInbox("?view=unassigned");
    await lane("Open conversations, 3 items");

    const options = await openFilter();

    expect(namesIn(inboxList())).toEqual([
      "All inboxes",
      "Donor Care",
      "Gifts",
    ]);
    expect(options.queryByRole("group")).toBeNull();
  });

  it("is left out, like the names on the cards, where there is one inbox", async () => {
    world.inboxes = [DONOR_CARE];
    openInbox("?view=unassigned");

    await lane("Open conversations, 3 items");
    expect(screen.queryByRole("combobox", { name: "Inbox filter" })).toBeNull();
    expect(screen.queryByText(/^Inbox: /)).toBeNull();
  });

  it("goes back to every inbox with Reset filters", async () => {
    openInbox(`?view=unassigned&inbox=${GIFTS}`);
    await lane("Open conversations, 2 items");

    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));

    await lane("Open conversations, 3 items");
    expect(within(inboxFilter()).getByText("All inboxes")).toBeTruthy();
    expect(world.address).toBe("?view=unassigned");
  });

  it("goes back to every inbox from a list that is empty", async () => {
    openInbox("?view=unassigned&inbox=inbox-gone");

    const nothing = await screen.findByText(
      "No conversations match your filters",
    );

    fireEvent.click(
      within(
        nothing.closest<HTMLElement>('[role="status"]') ?? document.body,
      ).getByRole("button", { name: "Reset filters" }),
    );

    await lane("Open conversations, 4 items");
    expect(world.address).toBe("");
  });

  it("names no inbox on the cards of the other views", async () => {
    openInbox("?view=all");

    await lane("Open conversations, 4 items");
    expect(inboxFilter()).toBeTruthy();
    expect(screen.queryByText(/^Inbox: /)).toBeNull();
  });

  it("keeps a chosen inbox that is not there any more visible, and focus on it once it is dropped", async () => {
    world.inboxes = [DONOR_CARE];
    openInbox("?view=unassigned&inbox=inbox-gone");

    await screen.findByText("No conversations match your filters");
    expect(within(inboxFilter()).getByText("Inbox unavailable")).toBeTruthy();
    pick((await openFilter()).getByRole("option", { name: "All inboxes" }));

    await lane("Open conversations, 3 items");
    await waitFor(() => expect(document.activeElement).toBe(inboxFilter()));
    expect(world.address).toBe("?view=unassigned");
  });

  it("can still be dropped when the names of the inboxes don't load", async () => {
    world.refused.set(`${API}/inboxes/cover`, 500);
    openInbox(`?view=unassigned&inbox=${GIFTS}`);

    await lane("Open conversations, 2 items");
    await waitFor(() =>
      expect(within(inboxFilter()).getByText("Inbox unavailable")).toBeTruthy(),
    );
    pick((await openFilter()).getByRole("option", { name: "All inboxes" }));
    await lane("Open conversations, 3 items");
  });

  describe("with saved views", () => {
    const saved = (
      name: string,
      filter: Partial<SupportSavedView["filter"]>,
    ): SupportSavedView => ({
      id: name,
      tenantId: supportConversation.tenantId,
      ownerAgentId: me.id,
      name,
      slug: name,
      scope: "personal",
      filter: {
        view: "all",
        layout: "board",
        status: "all",
        q: "",
        labelSlugs: [],
        assignee: "",
        ...filter,
      },
      createdAt: supportConversation.createdAt,
      updatedAt: supportConversation.updatedAt,
    });

    const current = () =>
      screen
        .getAllByRole("button", { name: /^(Gifts to take|To take)$/ })
        .filter((button) => button.getAttribute("aria-current") === "true")
        .map(({ textContent }) => textContent);

    beforeEach(() => {
      world.savedViews = [
        saved("Gifts to take", { view: "unassigned", inboxId: GIFTS }),
        saved("To take", { view: "unassigned" }),
      ];
    });

    it("opens the inbox of one, and every inbox again with one from before", async () => {
      openInbox("?view=all");
      await lane("Open conversations, 4 items");

      fireEvent.click(screen.getByRole("button", { name: "Gifts to take" }));

      await lane("Open conversations, 2 items");
      expect(world.address).toBe(`?view=unassigned&inbox=${GIFTS}`);
      expect(current()).toEqual(["Gifts to take"]);

      fireEvent.click(screen.getByRole("button", { name: "To take" }));

      await lane("Open conversations, 3 items");
      expect(world.address).toBe("?view=unassigned");
      expect(current()).toEqual(["To take"]);
    });

    it.each([
      ["Gifts to take", "?view=all", `?view=unassigned&inbox=${GIFTS}`],
      ["To take", `?view=all&inbox=${GIFTS}`, "?view=unassigned"],
    ])(
      "opens %s from the commands too, with the inbox it was saved with",
      async (name, before, after) => {
        openInbox(before);
        await screen.findByRole("region", { name: /^Open conversations/ });
        act(() => inboxFilter().focus());
        act(() => pressKey("k", { ctrlKey: true }));
        const commands = within(await screen.findByRole("dialog"));

        fireEvent.click(await commands.findByRole("option", { name }));

        await waitFor(() => expect(world.address).toBe(after));
      },
    );
  });
});
