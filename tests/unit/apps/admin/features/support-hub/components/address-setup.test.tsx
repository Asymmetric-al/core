// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, test } from "vitest";

import { AddressSetup } from "../../../../../../../apps/admin/features/support-hub/components/address/AddressSetup";
import { arriveAt } from "../../../../../../../apps/admin/features/support-hub/lib/address-arrival";
import {
  BO,
  capturing,
  dedicated,
  DEDICATED,
  desk,
  details,
  FORWARDING,
  OTHER_SETUP_ID,
  proof,
  PUBLIC,
  review,
  setup,
  SETUP_ID,
} from "../address-fixture";
import type { OpenDesk, OpenDetails } from "../address-fixture";
import { answers, conflict, lost, refuses } from "../address-page";
import type { Answer } from "../address-page";
import {
  DESK,
  DESTINATIONS,
  DETAILS,
  openSetupPage,
  REVIEW,
  SetupPlace,
} from "../setup-page";

const anyText: unknown = expect.any(String);

const HERE = "/support/settings/inbox/address";
const EXISTING = "Address people write to";
const NEW = "New address";

afterEach(cleanup);

const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

const address = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name });

const type = (name: string, value: string) =>
  fireEvent.change(address(name), { target: { value } });

const step = (name: RegExp) =>
  within(screen.getByRole("navigation", { name: "Setup steps" })).getByRole(
    "button",
    { name },
  );

const steps = () =>
  within(screen.getByRole("navigation", { name: "Setup steps" }))
    .getAllByRole("button")
    .map(({ textContent }) => textContent);

const heading = async (name: string) =>
  await screen.findByRole("heading", { level: 2, name });

const chooseInbox = async (name: string) => {
  fireEvent.click(screen.getByRole("combobox", { name: "Inbox" }));
  const option = await screen.findByRole("option", { name });
  fireEvent.mouseMove(option);
  fireEvent.click(option);
};

const toasts = () =>
  toast.getHistory().map((shown) => ("title" in shown ? shown.title : null));

async function openAddress(
  stored = details(),
  options: { writes?: Answer[]; known?: OpenDesk } = {},
) {
  const page = openSetupPage(stored, { ...options, search: "?step=address" });
  await heading("Address");

  return page;
}

describe("opening a setup", () => {
  it("shows whose setup it is and starts at the first step that isn’t done", async () => {
    const { asked, sent } = openSetupPage();

    await heading("Connection");
    expect(steps()).toStrictEqual([
      "Address Done",
      "Connection To do",
      "Verify Not yet",
      "Review Not yet",
    ]);
    expect(screen.getByText("Saved draft")).toBeTruthy();
    expect(screen.getByText("Care inbox")).toBeTruthy();
    expect(screen.getAllByText(PUBLIC).length).toBeGreaterThan(0);
    expect(screen.getByText(/Changed by Ana/)).toBeTruthy();
    expect(asked.toSorted()).toStrictEqual([DESK, DETAILS, DESTINATIONS]);
    expect(sent).toStrictEqual([]);
  });

  it("moves the focus to the step only when the person just came from the first page", async () => {
    openSetupPage();
    await heading("Connection");
    expect(document.activeElement).toBe(document.body);
    cleanup();

    arriveAt(SETUP_ID);
    openSetupPage();
    const step2 = await heading("Connection");
    await waitFor(() => expect(document.activeElement).toBe(step2));
  });

  it("says that a setup isn’t there and leads to the others", async () => {
    openSetupPage(details(), {
      reads: {
        [DESK]: answers(desk()),
        [DETAILS]: refuses(404, { error: "Not found." }),
      },
    });

    await expect(
      screen.findByText("This setup isn’t here"),
    ).resolves.toBeTruthy();
    expect(
      screen
        .getByRole("link", { name: "See your setups" })
        .getAttribute("href"),
    ).toBe(HERE);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("keeps a failed load apart from a missing setup and tries again", async () => {
    const { reads } = openSetupPage(details(), { reads: { [DETAILS]: lost } });

    const again = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText("This setup isn’t here")).toBeNull();

    reads[DETAILS] = answers(details());
    fireEvent.click(again);
    await expect(heading("Connection")).resolves.toBeTruthy();
  });

  it.each([
    ["the setup", { allowed: false }, desk()],
    ["the list of inboxes", details(), { allowed: false }],
  ])(
    "is for administrators, also when only %s says so",
    async (_, stored, known) => {
      openSetupPage(stored, { known });

      await expect(
        screen.findByText("This is for administrators"),
      ).resolves.toBeTruthy();
      expect(screen.queryByRole("navigation")).toBeNull();
    },
  );

  it("offers no change while setting up an address isn’t switched on", async () => {
    const { sent } = await openAddress(details(), {
      known: desk({ canStart: false }),
    });

    expect(
      screen.getByText("Setting up an email address isn’t available here yet."),
    ).toBeTruthy();
    expect(address(EXISTING).readOnly).toBe(true);
    press("Continue");
    expect(sent).toStrictEqual([]);
    expect(screen.getByRole("button", { name: "Cancel setup" })).toBeTruthy();
  });
});

describe("the steps", () => {
  it("opens a step that can be opened, and keeps it in the address", async () => {
    const { shown } = openSetupPage();
    await heading("Connection");
    fireEvent.click(step(/^Address/));

    const opened = await heading("Address");
    expect(document.activeElement).toBe(opened);
    expect(address(EXISTING).value).toBe(PUBLIC);

    fireEvent.click(step(/^Review/));
    expect(shown).toStrictEqual(["?step=address"]);
  });

  it("shows what a link asks for only when that step can be opened", async () => {
    openSetupPage(details(), { search: "?step=review" });

    await expect(heading("Connection")).resolves.toBeTruthy();
  });

  it("holds the later steps while something isn’t saved", async () => {
    await openAddress();
    type(EXISTING, "help@church.example");

    expect(screen.getAllByText("Not saved")).toHaveLength(2);
    expect(steps()).toStrictEqual([
      "Address Not saved",
      "Connection Not yet",
      "Verify Not yet",
      "Review Not yet",
    ]);
    expect(
      document.querySelector(
        `[id="${step(/^Connection/).getAttribute("aria-describedby") ?? ""}"]`,
      )?.textContent,
    ).toBe("Save or discard your changes first.");

    press("Discard changes");
    expect(address(EXISTING).value).toBe(PUBLIC);
    expect(steps().at(1)).toBe("Connection To do");
    expect(document.activeElement?.textContent).toBe("Address");
  });

  it("offers the instructions for others only for what is saved", async () => {
    const handOff = () =>
      screen.queryByRole("button", { name: "I need my email administrator" });

    await openAddress();
    expect(handOff()).toBeTruthy();
    type(EXISTING, "help@church.example");
    expect(handOff()).toBeNull();
    press("Discard changes");
    expect(handOff()).toBeTruthy();
  });

  it("asks before a link takes the person away from what isn’t saved", async () => {
    const { router } = await openAddress();
    type(EXISTING, "help@church.example");

    const away = document.createElement("a");
    away.href = "/support";
    document.body.append(away);
    fireEvent.click(away);
    away.remove();

    await expect(
      screen.findByRole("alertdialog", { name: "Leave without saving?" }),
    ).resolves.toBeTruthy();
    expect(router.push).not.toHaveBeenCalledWith("/support");
  });

  it("warns before the browser closes the page on what isn’t saved", async () => {
    const isWarned = () => {
      const closing = new Event("beforeunload", { cancelable: true });
      globalThis.dispatchEvent(closing);

      return closing.defaultPrevented;
    };

    await openAddress();
    expect(isWarned()).toBe(false);
    type(EXISTING, "help@church.example");
    expect(isWarned()).toBe(true);
    press("Discard changes");
    expect(isWarned()).toBe(false);
  });
});

describe("changing the address step", () => {
  it("sends only a change, on the version it was made on, and goes on", async () => {
    const { sent, shown } = await openAddress(details(), {
      writes: [
        answers(setup({ revision: 2, publicAddress: "help@church.example" })),
      ],
    });

    type(EXISTING, " help@church.example ");
    press("Continue");

    await heading("Connection");
    expect(sent).toStrictEqual([
      {
        path: DESK,
        body: {
          requestId: anyText,
          setupId: SETUP_ID,
          expectedRevision: 1,
          inboxId: "care",
          path: "existing",
          publicAddress: "help@church.example",
          mailService: "google",
        },
      },
    ]);
    expect(shown).toStrictEqual(["?step=connection"]);
  });

  it("goes on without a request when nothing changed", async () => {
    const { sent } = await openAddress();
    type(EXISTING, "help@church.example");
    type(EXISTING, PUBLIC);
    press("Continue");

    await expect(heading("Connection")).resolves.toBeTruthy();
    expect(sent).toStrictEqual([]);
  });

  it("leaves without a request when nothing changed, and says that all is saved", async () => {
    const { router, sent } = await openAddress();
    press("Save and leave");

    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      "/support/settings/inbox",
    );
    expect(toasts()).toContain(
      "Your setup is saved. Nothing is switched on yet.",
    );
    expect(sent).toStrictEqual([]);
  });

  it("keeps both addresses when the way changes, and saves only on Continue", async () => {
    const { sent } = await openAddress(details(), {
      writes: [
        answers(
          dedicated({
            revision: 2,
            addresses: { existing: PUBLIC, new: DEDICATED },
          }),
        ),
      ],
    });

    press("Use a new address instead");
    type(NEW, DEDICATED);
    press("Use an existing address instead");
    expect(address(EXISTING).value).toBe(PUBLIC);
    press("Use a new address instead");
    expect(address(NEW).value).toBe(DEDICATED);
    expect(sent).toStrictEqual([]);

    press("Continue");
    await heading("Connection");
    expect(sent.at(0)?.body).toMatchObject({
      path: "new",
      publicAddress: DEDICATED,
      mailService: null,
    });
  });

  it("asks for no mail service when mail to the address already comes to Asym", async () => {
    await openAddress(
      details({ setup: setup({ mailService: null }), forwards: false }),
    );
    expect(screen.queryByRole("radiogroup")).toBeNull();

    type(EXISTING, "help@church.example");
    expect(
      screen.getByRole("radiogroup", { name: "Who runs this mailbox today?" }),
    ).toBeTruthy();
  });

  it("follows what others save while nothing was changed here", async () => {
    const { client, reads } = await openAddress();
    reads[DETAILS] = answers(
      details({
        setup: setup({ revision: 2, publicAddress: "help@church.example" }),
      }),
    );
    await act(async () => {
      await client.invalidateQueries();
    });

    await waitFor(() =>
      expect(address(EXISTING).value).toBe("help@church.example"),
    );
    expect(screen.getByText("Saved draft")).toBeTruthy();
  });
});

describe("two administrators", () => {
  const theirs = setup({
    revision: 2,
    publicAddress: "team@church.example",
    changedBy: { id: BO, name: "Bo" },
  });

  async function meets(writes: Answer[] = []) {
    const page = await openAddress(details(), {
      writes: [
        conflict("setup_changed", { current: theirs }, "Somebody else saved."),
        ...writes,
      ],
    });

    page.reads[DETAILS] = answers(details({ setup: theirs }));
    type(EXISTING, "help@church.example");
    press("Continue");

    const title = await screen.findByText(
      "Bo changed this setup while you were working",
    );

    return { ...page, notice: title.closest<HTMLElement>('[role="alert"]') };
  }

  it("keeps what was entered beside what is saved now", async () => {
    const { notice, sent } = await meets();

    expect(address(EXISTING).value).toBe("help@church.example");
    expect(notice?.textContent).toContain("Address:team@church.example");
    expect(screen.queryByText("Somebody else saved.")).toBeNull();
    expect(sent).toHaveLength(1);
  });

  it("saves the own version only after an explicit choice", async () => {
    const { sent } = await meets([
      answers(setup({ revision: 3, publicAddress: "help@church.example" })),
    ]);

    press("Keep what I entered");
    expect(
      screen.queryByText("Bo changed this setup while you were working"),
    ).toBeNull();
    expect(address(EXISTING).value).toBe("help@church.example");
    expect(document.activeElement?.textContent).toBe("Address");
    press("Continue");

    await heading("Connection");
    expect(sent.at(1)?.body).toMatchObject({
      expectedRevision: 2,
      publicAddress: "help@church.example",
    });
    expect(sent.at(1)?.body.requestId).not.toBe(sent.at(0)?.body.requestId);
  });

  it("takes the saved version when the person prefers it", async () => {
    const { sent } = await meets();
    press("Use what is saved");

    expect(address(EXISTING).value).toBe("team@church.example");
    expect(steps().at(1)).toBe("Connection To do");
    expect(document.activeElement?.textContent).toBe("Address");
    expect(sent).toHaveLength(1);
  });
});

describe("when mail is kept already", () => {
  const kept = details({
    setup: capturing(),
    obstacle: null,
    route: proof(),
  });

  it.each([
    ["the address", () => type(EXISTING, "help@church.example")],
    ["the way", () => press("Use a new address instead")],
    ["the inbox", async () => await chooseInbox("Gifts")],
  ])("says what a change of %s ends", async (_what, change) => {
    await openAddress(kept);
    expect(screen.queryByText("This starts the connection again")).toBeNull();
    await change();

    const notice = (
      await screen.findByText("This starts the connection again")
    ).closest<HTMLElement>('[role="note"]');

    expect(notice?.textContent).toContain(FORWARDING);
    expect(notice?.textContent).toContain("14 days from first receipt");
  });

  it("says nothing of that before an address was registered", async () => {
    await openAddress();
    type(EXISTING, "help@church.example");

    expect(steps().at(0)).toBe("Address Not saved");
    expect(screen.queryByText("This starts the connection again")).toBeNull();
  });

  it("says nothing of that for another mail service", async () => {
    await openAddress(kept);
    fireEvent.click(
      screen.getByRole("radio", { name: "Microsoft 365 or Outlook" }),
    );

    expect(steps().at(0)).toBe("Address Not saved");
    expect(screen.queryByText("This starts the connection again")).toBeNull();
  });
});

describe("mail that arrives during the setup", () => {
  const HOUR = 3_600_000;

  const fromNow = (hours: number) =>
    new Date(Date.now() + hours * HOUR).toISOString();

  const kept = details({ setup: capturing(), obstacle: null, route: proof() });

  const holding = (count: number, oldestAt: string, expiresAt: string) =>
    answers(review({ waiting: { count, oldestAt, expiresAt } }));

  it("says that it is held, how much, and until when", async () => {
    const oldestAt = fromNow(-3);
    const expiresAt = fromNow(333);

    const { container } = openSetupPage(kept, {
      reads: { [REVIEW]: holding(3, oldestAt, expiresAt) },
    });

    const notice = (
      await screen.findByText("Mail is arriving while setup is incomplete.")
    ).closest<HTMLElement>('[role="note"]');

    expect(notice?.textContent).toContain(
      "The 14 days start when the mail provider first receives each message.",
    );
    expect(notice?.textContent).toContain("3 messages are waiting");
    expect(
      [...container.querySelectorAll("[role=note] time")].map((time) =>
        time.getAttribute("datetime"),
      ),
    ).toStrictEqual([oldestAt, expiresAt]);
    expect(screen.queryByText(/expires soon/)).toBeNull();
  });

  it("warns two days before the first message expires", async () => {
    openSetupPage(kept, {
      reads: { [REVIEW]: holding(1, fromNow(-289), fromNow(47)) },
    });

    await expect(
      screen.findByText("Held mail expires soon."),
    ).resolves.toBeTruthy();
    expect(screen.getByText(/1 message is waiting/)).toBeTruthy();
    expect(
      screen.getByText(/It is being held for authorized review/),
    ).toBeTruthy();
  });

  it("says when nothing is held", async () => {
    openSetupPage(kept);

    await expect(
      screen.findByText("No mail is being held for this setup."),
    ).resolves.toBeTruthy();
  });

  it("doesn’t take a failed read for an empty queue", async () => {
    const { reads } = openSetupPage(kept, { reads: { [REVIEW]: lost } });

    await screen.findByText(/Couldn’t load the held mail/);
    expect(screen.queryByText(/No mail is being held/)).toBeNull();

    reads[REVIEW] = holding(2, fromNow(-1), fromNow(335));
    press("Try again");
    await expect(
      screen.findByText(/2 messages are waiting/),
    ).resolves.toBeTruthy();
  });

  it("asks for nothing of it before the address is registered", async () => {
    const { asked } = openSetupPage();
    await heading("Connection");

    expect(asked).not.toContain(REVIEW);
    expect(screen.queryByText(/being held/)).toBeNull();
  });
});

describe("canceling", () => {
  const canceled = (stored = setup()) =>
    setup({
      ...stored,
      stage: "canceled",
      revision: stored.revision + 1,
      changedBy: { id: BO, name: "Bo" },
    });

  it("asks first, and keeps the setup when the person changes their mind", async () => {
    const { sent } = openSetupPage();
    await heading("Connection");
    press("Cancel setup");

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep setup" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent).toStrictEqual([]);
    expect(screen.getByRole("heading", { name: "Connection" })).toBeTruthy();
  });

  it("ends the setup and says what is left to do outside Asym", async () => {
    const page = openSetupPage(
      details({ setup: capturing(), obstacle: null, route: proof() }),
      { writes: [answers(canceled(capturing()))] },
    );

    await heading("Verify");
    page.reads[DETAILS] = answers(details({ setup: canceled(capturing()) }));
    press("Cancel setup");

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("14 days from first receipt");
    expect(dialog.textContent).toContain("forwarding");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Cancel setup" }),
    );

    const ended = await heading("This setup was canceled");
    expect(page.sent).toStrictEqual([
      {
        path: `${DETAILS}/cancel`,
        body: { requestId: anyText, expectedRevision: 2 },
      },
    ]);
    await waitFor(() => expect(document.activeElement).toBe(ended));
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(
      screen.getByText(
        `Turn off the forwarding from ${PUBLIC} to ${FORWARDING} in your mail service.`,
      ),
    ).toBeTruthy();
  });

  it("sends the same request again when the answer was lost", async () => {
    const page = openSetupPage(details(), {
      writes: [lost, answers(canceled())],
    });

    await heading("Connection");
    press("Cancel setup");
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Cancel setup" }),
    );

    await expect(
      screen.findByText("Your change isn’t confirmed"),
    ).resolves.toBeTruthy();
    page.reads[DETAILS] = answers(details({ setup: canceled() }));
    press("Send again");
    await heading("This setup was canceled");

    expect(page.sent).toHaveLength(2);
    expect(page.sent.at(1)).toStrictEqual(page.sent.at(0));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("a canceled setup", () => {
  const ended = (stored: OpenDetails["setup"]) =>
    details({
      setup: {
        ...stored,
        stage: "canceled",
        changedBy: { id: BO, name: "Bo" },
      },
      obstacle: null,
    });

  it("says who canceled it and offers a new start for the same inbox", async () => {
    openSetupPage(ended(setup()));
    await heading("This setup was canceled");

    expect(document.activeElement).toBe(document.body);
    expect(screen.getByText(/Canceled by Bo/)).toBeTruthy();
    expect(screen.queryByText(/Turn off the forwarding/)).toBeNull();
    expect(
      screen
        .getByRole("link", { name: "Set up an address again" })
        .getAttribute("href"),
    ).toBe(`${HERE}?way=existing&inbox=care`);
    expect(screen.queryByRole("button", { name: "Cancel setup" })).toBeNull();
  });

  it("offers no new start for an inbox that has an address by now", async () => {
    openSetupPage(ended(setup()), {
      known: desk({
        inboxes: [
          {
            id: "care",
            name: "Care",
            address: "care@old.example",
            activeSetupId: OTHER_SETUP_ID,
          },
        ],
      }),
    });

    await heading("This setup was canceled");
    expect(
      screen
        .getByRole("link", { name: "Set up an address again" })
        .getAttribute("href"),
    ).toBe(HERE);
  });

  const KEPT =
    /^Mail that arrived during the setup is kept for up to 14 days from first receipt/;

  it("says what becomes of mail only when some could arrive", async () => {
    openSetupPage(ended(capturing()));
    await heading("This setup was canceled");
    expect(screen.getByText(KEPT)).toBeTruthy();
    cleanup();

    openSetupPage(ended(setup()));
    await heading("This setup was canceled");
    expect(screen.queryByText(KEPT)).toBeNull();
  });

  it("asks for no change outside when the mail always came to Asym", async () => {
    openSetupPage(ended(capturing({ receivingAddress: PUBLIC })));
    await heading("This setup was canceled");

    expect(screen.queryByText("Still to do outside Asym")).toBeNull();
    expect(screen.queryByText(/Turn off the forwarding/)).toBeNull();
  });

  it("names the DNS records of a new address as something to remove outside", async () => {
    openSetupPage(ended(dedicated({ receivingAddress: DEDICATED })));
    await heading("This setup was canceled");

    expect(
      screen.getByText(/Remove the DNS records of support\.church\.example/),
    ).toBeTruthy();
  });
});

test("opens another setup without what was entered in the first one", async () => {
  const page = openSetupPage(details(), {
    reads: {
      [DESK]: answers(desk()),
      [DETAILS]: answers(details()),
      [`${DESK}/${OTHER_SETUP_ID}`]: answers(
        details({
          setup: dedicated({ id: OTHER_SETUP_ID, inboxId: "gifts" }),
          forwards: false,
        }),
      ),
    },
    search: "?step=address",
  });

  await heading("Address");
  type(EXISTING, "help@church.example");
  page.rerender(
    <SetupPlace>
      <AddressSetup setupId={OTHER_SETUP_ID} />
    </SetupPlace>,
  );

  await waitFor(() => expect(address(NEW).value).toBe(DEDICATED));
  expect(screen.getByText("Gifts inbox")).toBeTruthy();
  expect(screen.getByText("Saved draft")).toBeTruthy();

  type(NEW, "gifts@support.church.example");
  page.rerender(
    <SetupPlace>
      <AddressSetup setupId={SETUP_ID} />
    </SetupPlace>,
  );
  expect(address(EXISTING).value).toBe(PUBLIC);
  expect(screen.getByText("Saved draft")).toBeTruthy();
});
