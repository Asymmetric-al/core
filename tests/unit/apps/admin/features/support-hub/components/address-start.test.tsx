// @vitest-environment jsdom

import type { SupportCover } from "@asym/api/admin/support-hub/answers";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, test } from "vitest";

import SupportAddressStartPage from "../../../../../../../apps/admin/app/(app)/support/settings/inbox/address/page";
import { AddressStart } from "../../../../../../../apps/admin/features/support-hub/components/address/AddressStart";
import {
  capturing,
  dedicated,
  DEDICATED,
  desk,
  OTHER_SETUP_ID,
  PUBLIC,
  setup,
  SETUP_ID,
} from "../address-fixture";
import type { OpenDesk } from "../address-fixture";
import {
  answers,
  conflict,
  lost,
  openAddressPage,
  refuses,
} from "../address-page";
import type { Answer } from "../address-page";

const anyText: unknown = expect.any(String);

const DESK = "/api/admin/support/address-setups";
const COVER = "/api/admin/support/inboxes/cover";
const HERE = "/support/settings/inbox/address";

afterEach(cleanup);

const open = (
  stored: OpenDesk | { allowed: false } = desk(),
  writes: Answer[] = [],
  search = "",
) =>
  openAddressPage(<AddressStart />, {
    reads: { [DESK]: answers(stored) },
    writes,
    search,
  });

const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));

const pick = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("radio", { name }));

const address = (name: string) =>
  screen.getByRole<HTMLInputElement>("textbox", { name });

const type = (name: string, value: string) =>
  fireEvent.change(address(name), { target: { value } });

const EXISTING = "Address people write to";
const NEW = "New address";

const inboxField = () => screen.getByRole("combobox", { name: "Inbox" });

async function chooseInbox(name: string) {
  fireEvent.click(inboxField());
  const option = await screen.findByRole("option", { name });
  fireEvent.mouseMove(option);
  fireEvent.click(option);
}

const told = (control: HTMLElement) =>
  (control.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.querySelector(`[id="${id}"]`)?.textContent ?? "")
    .join(" ");

async function fillExisting() {
  await screen.findByRole("textbox", { name: EXISTING });
  await chooseInbox("Care");
  type(EXISTING, PUBLIC);
  pick("Google Workspace or Gmail");
}

describe("the two ways", () => {
  it("offers both ways alike, with nothing chosen", async () => {
    const { sent } = open();

    const choice = await screen.findByRole("radiogroup", {
      name: "Which address do you want to use?",
    });

    const ways = within(choice).getAllByRole("radio");

    expect(ways.map((way) => way.getAttribute("aria-checked"))).toStrictEqual([
      "false",
      "false",
    ]);

    const existing = within(choice).getByRole("radio", {
      name: "Use an existing Support address",
    });

    expect(told(existing)).toBe(
      "Keep the address people already use. We'll guide you through connecting incoming mail.",
    );
    expect(
      told(
        within(choice).getByRole("radio", {
          name: "Create a new Support address",
        }),
      ),
    ).toBe("Set up a dedicated address for this team's Support requests.");
    expect(screen.queryByText(/recommended|advanced/i)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Which should I use?" }),
    ).toBeTruthy();
    expect(sent).toStrictEqual([]);
  });

  it("says that everyone on staff can read the mail before an existing mailbox is chosen", async () => {
    open();

    fireEvent.click(
      await screen.findByRole("button", { name: "Which should I use?" }),
    );

    await expect(
      screen.findByText(
        "Keep the existing address when people already write to it, and everyone on your staff may read all the mail it gets. The mailbox stays where it is, and its mail service sends new mail on to Asym.",
      ),
    ).resolves.toBeTruthy();
    expect(
      screen.getByText(
        "Create a new address when there is none yet, or when the existing mailbox also gets private mail, such as mail about staff or Member Care. Then only mail to the new address comes here.",
      ),
    ).toBeTruthy();
  });

  it("goes on only after a choice and an explicit Continue", async () => {
    const { sent, shown } = open();
    await screen.findByRole("radiogroup");
    press("Continue");
    expect(screen.getByText("Choose one of the two first.")).toBeTruthy();
    expect(document.activeElement?.getAttribute("role")).toBe("radio");

    pick("Use an existing Support address");
    expect(screen.queryByText("Choose one of the two first.")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    press("Continue");

    await expect(
      screen.findByRole("textbox", { name: EXISTING }),
    ).resolves.toBeTruthy();
    expect(shown).toStrictEqual(["?way=existing"]);
    expect(document.activeElement?.textContent).toBe("Address");
    expect(screen.getByText("Not saved")).toBeTruthy();

    const steps = screen.getByRole("navigation", { name: "Setup steps" });

    expect(
      within(steps)
        .getAllByRole("button")
        .map((step) => step.textContent),
    ).toStrictEqual([
      "Address To do",
      "Connection Not yet",
      "Verify Not yet",
      "Review Not yet",
    ]);
    expect(sent).toStrictEqual([]);
  });
});

test("leads back to the inboxes", async () => {
  openAddressPage(<SupportAddressStartPage />, {
    reads: { [DESK]: answers(desk()) },
  });

  expect(
    screen.getByRole("link", { name: "Inbox identity" }).getAttribute("href"),
  ).toBe("/support/settings/inbox");
  await expect(screen.findByRole("radiogroup")).resolves.toBeTruthy();
});

describe("the address", () => {
  it("saves what is typed and goes on with this setup", async () => {
    const { sent, router } = open(
      desk(),
      [answers(setup())],
      "?way=existing&inbox=gifts",
    );

    await fillExisting();
    press("Continue");
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledExactlyOnceWith(
        `${HERE}/${SETUP_ID}`,
      ),
    );

    expect(sent).toStrictEqual([
      {
        path: DESK,
        body: {
          requestId: anyText,
          setupId: null,
          expectedRevision: null,
          inboxId: "care",
          path: "existing",
          publicAddress: PUBLIC,
          mailService: "google",
        },
      },
    ]);
  });

  it("starts with the inbox that the person came from", async () => {
    open(desk(), [], "?way=new&inbox=gifts");
    await screen.findByRole("textbox", { name: NEW });

    expect(inboxField().textContent).toContain("Gifts");
  });

  it("names each missing part at its field, goes to the first, and sends nothing", async () => {
    const { sent } = open(desk(), [], "?way=existing");
    await screen.findByRole("textbox", { name: EXISTING });
    press("Continue");

    expect(told(inboxField())).toBe("Choose an inbox.");
    expect(told(address(EXISTING))).toBe("Enter the address.");
    expect(
      told(
        screen.getByRole("radiogroup", {
          name: "Who runs this mailbox today?",
        }),
      ),
    ).toBe("Choose one. The instructions depend on it.");
    expect(document.activeElement).toBe(inboxField());
    expect(sent).toStrictEqual([]);
  });

  it("asks for no mail service for a new address", async () => {
    const { sent, router } = open(desk(), [answers(dedicated())], "?way=new");
    await screen.findByRole("textbox", { name: NEW });
    expect(screen.queryByRole("radiogroup")).toBeNull();
    await chooseInbox("Care");
    type(NEW, DEDICATED);
    press("Continue");

    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(`${HERE}/${SETUP_ID}`),
    );
    expect(sent.at(0)?.body).toMatchObject({
      path: "new",
      publicAddress: DEDICATED,
      mailService: null,
    });
  });

  it("links each missing field and keeps the others marked while correcting one", async () => {
    const { sent } = open(desk(), [], "?way=existing");
    await screen.findByRole("textbox", { name: EXISTING });
    press("Continue");
    press("Go to the address");
    expect(document.activeElement).toBe(address(EXISTING));
    type(EXISTING, PUBLIC);
    expect(
      screen.queryByRole("button", { name: "Go to the address" }),
    ).toBeNull();
    press("Go to the inbox");
    expect(document.activeElement).toBe(inboxField());
    press("Go to the mail service");
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "Google Workspace or Gmail" }),
    );
    pick("Google Workspace or Gmail");
    expect(told(inboxField())).toBe("Choose an inbox.");
    expect(address(EXISTING).value).toBe(PUBLIC);
    expect(sent).toStrictEqual([]);
  });

  it("shows at the field what is wrong with the address", async () => {
    const wrong = "Enter one email address, without spaces or commas.";

    open(
      desk(),
      [
        refuses(422, {
          error: "Invalid request payload.",
          details: { formErrors: [], fieldErrors: { publicAddress: [wrong] } },
        }),
      ],
      "?way=existing",
    );
    await fillExisting();
    type(EXISTING, "care@church.example, help@church.example");
    press("Continue");

    await waitFor(() => expect(told(address(EXISTING))).toBe(wrong));
    expect(document.activeElement).toBe(address(EXISTING));
    expect(address(EXISTING).value).toBe(
      "care@church.example, help@church.example",
    );

    type(EXISTING, PUBLIC);
    expect(told(address(EXISTING))).not.toBe(wrong);
  });

  it("keeps the inbox and both addresses while the way changes back and forth", async () => {
    const { shown } = open(desk(), [], "?way=existing");
    await fillExisting();
    press("Use a new address instead");

    await screen.findByRole("textbox", { name: NEW });
    expect(inboxField().textContent).toContain("Care");
    expect(address(NEW).value).toBe("");
    type(NEW, DEDICATED);
    press("Use an existing address instead");

    await screen.findByRole("textbox", { name: EXISTING });
    expect(address(EXISTING).value).toBe(PUBLIC);
    expect(shown).toStrictEqual(["?way=new", "?way=existing"]);
    expect(
      screen
        .getByRole("radio", { name: "Google Workspace or Gmail" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("saves an unfinished setup and leaves", async () => {
    const { sent, router } = open(
      desk(),
      [answers(setup({ publicAddress: null }))],
      "?way=existing",
    );

    await screen.findByRole("textbox", { name: EXISTING });
    await chooseInbox("Care");
    press("Save and leave");

    await waitFor(() =>
      expect(router.push).toHaveBeenCalledExactlyOnceWith(
        "/support/settings/inbox",
      ),
    );
    expect(sent.at(0)?.body).toMatchObject({
      inboxId: "care",
      path: "existing",
      publicAddress: null,
      mailService: null,
    });
  });

  it.each([
    [
      "address_in_use",
      { inboxId: "gifts" },
      EXISTING,
      "One of your inboxes already uses this address.",
      "Open the Gifts inbox",
      "/support/settings/inbox",
    ],
    [
      "address_in_setup",
      { setupId: OTHER_SETUP_ID },
      EXISTING,
      "Somebody is already setting up this address.",
      "Open that setup",
      `${HERE}/${OTHER_SETUP_ID}`,
    ],
  ])(
    "leads to the right place when the server says %s",
    async (code, details, field, words, link, href) => {
      open(
        desk(),
        [conflict(`setup_${code}`, details, words)],
        "?way=existing",
      );
      await fillExisting();
      press("Continue");

      await waitFor(() => expect(told(address(field))).toBe(words));
      expect(
        screen.getByRole("link", { name: link }).getAttribute("href"),
      ).toBe(href);
    },
  );

  it("shows at the inbox that somebody else sets it up", async () => {
    const words = "Somebody is already setting up an address for this inbox.";

    open(
      desk(),
      [conflict("setup_inbox_in_setup", { setupId: OTHER_SETUP_ID }, words)],
      "?way=existing",
    );
    await fillExisting();
    press("Continue");

    await waitFor(() => expect(told(inboxField())).toBe(words));
    expect(
      screen
        .getByRole("link", { name: "Open that setup" })
        .getAttribute("href"),
    ).toBe(`${HERE}/${OTHER_SETUP_ID}`);
  });

  it("offers an older inbox its own address, and only when that is kept", async () => {
    const stored = desk({
      inboxes: [
        {
          id: "help",
          name: "Help",
          address: "help@church.example",
          activeSetupId: null,
        },
        {
          id: "live",
          name: "Live",
          address: "live@church.example",
          activeSetupId: OTHER_SETUP_ID,
        },
        { id: "care", name: "Care", address: null, activeSetupId: null },
      ],
    });

    open(stored, [], "?way=existing");
    await screen.findByRole("textbox", { name: EXISTING });
    fireEvent.click(inboxField());
    await screen.findByRole("option", { name: "Care" });
    expect(screen.queryByRole("option", { name: /Live/ })).toBeNull();
    const help = screen.getByRole("option", { name: /Help/ });
    fireEvent.mouseMove(help);
    fireEvent.click(help);

    await waitFor(() =>
      expect(address(EXISTING).value).toBe("help@church.example"),
    );
    press("Use a new address instead");
    await screen.findByRole("textbox", { name: NEW });
    expect(inboxField().textContent).toContain("Choose an inbox");
  });
});

describe("an answer that got lost", () => {
  it("sends the very same request again and only then says it is saved", async () => {
    const { sent, router } = open(
      desk(),
      [lost, answers(setup())],
      "?way=existing",
    );

    await fillExisting();
    press("Continue");
    await expect(
      screen.findByText("Your change isn’t confirmed"),
    ).resolves.toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
    expect(address(EXISTING).readOnly).toBe(true);

    press("Send again");
    await waitFor(() => expect(router.replace).toHaveBeenCalledOnce());
    expect(sent).toHaveLength(2);
    expect(sent.at(1)).toStrictEqual(sent.at(0));
  });

  it("isn’t settled by a refusal that never looked at the earlier request", async () => {
    const { sent } = open(
      desk(),
      [
        lost,
        refuses(403, { error: "Confirm your identity to continue." }),
        conflict("address_setup_off"),
        conflict("setup_too_many", {}, "Finish or cancel one first."),
      ],
      "?way=existing",
    );

    await fillExisting();
    press("Continue");
    await screen.findByText("Your change isn’t confirmed");
    press("Send again");
    await expect(
      screen.findByText("Confirm your identity to continue."),
    ).resolves.toBeTruthy();
    expect(screen.getByText("Your change isn’t confirmed")).toBeTruthy();
    press("Send again");
    await expect(screen.findByText("address_setup_off")).resolves.toBeTruthy();
    expect(screen.getByText("Your change isn’t confirmed")).toBeTruthy();
    press("Send again");
    await expect(
      screen.findByText("Finish or cancel one first."),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Your change isn’t confirmed")).toBeNull();
    expect(new Set(sent.map(({ body }) => body.requestId)).size).toBe(1);
  });

  it("keeps the request for the same words and takes a new one for others", async () => {
    const { sent } = open(
      desk(),
      [
        conflict("setup_too_many"),
        conflict("setup_too_many"),
        conflict("setup_too_many"),
      ],
      "?way=existing",
    );

    await fillExisting();
    press("Continue");
    await screen.findByText("setup_too_many");
    press("Continue");
    await waitFor(() => expect(sent).toHaveLength(2));
    await screen.findByText("setup_too_many");

    type(EXISTING, "help@church.example");
    press("Continue");
    await waitFor(() => expect(sent).toHaveLength(3));

    const [first, second, third] = sent.map(({ body }) => body.requestId);

    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });
});

describe("what is there already", () => {
  it("lists the unfinished setups with who changed them", async () => {
    const stored = desk({
      setups: [
        capturing(),
        dedicated({
          id: OTHER_SETUP_ID,
          inboxId: null,
          publicAddress: null,
          changedBy: null,
        }),
      ],
    });

    open(stored);

    const list = await screen.findByRole("list", {
      name: "Unfinished setups",
    });

    const [first, second] = within(list).getAllByRole("listitem");

    expect(first?.textContent).toContain(PUBLIC);
    expect(first?.textContent).toContain("Care");
    expect(first?.textContent).toContain("Ana");
    expect(second?.textContent).toContain("No address yet");
    expect(
      within(list)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toStrictEqual([
      [`Continue with ${PUBLIC}`, `${HERE}/${SETUP_ID}`],
      ["Continue without an address", `${HERE}/${OTHER_SETUP_ID}`],
    ]);
  });

  it("says who can do this when the person isn’t an administrator", async () => {
    open({ allowed: false });

    await expect(
      screen.findByText(
        "Only an administrator of your organization can set up an email address. Please ask one of them.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("starts nothing where setting up isn’t available yet, but keeps what was started", async () => {
    open(desk({ canStart: false, setups: [setup()] }), [], "?way=existing");

    await expect(
      screen.findByText(
        "Setting up an email address isn’t available here yet.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(
      screen.getByRole("link", { name: `Continue with ${PUBLIC}` }),
    ).toBeTruthy();
  });

  it("offers to try again when the addresses can’t be read", async () => {
    const page = openAddressPage(<AddressStart />, {
      reads: { [DESK]: lost },
    });

    await screen.findByText("Couldn’t load the email addresses");
    page.reads[DESK] = answers(desk());
    press("Try again");
    await expect(screen.findByRole("radiogroup")).resolves.toBeTruthy();
  });
});

describe("an inbox that isn’t there yet", () => {
  const ana = {
    id: "00000000-0000-4000-8000-0000000000a1",
    name: "Ana",
    email: "ana@example.test",
    isAgent: true,
  };

  const cover = (inboxes: SupportCover["inboxes"]) => ({
    inboxes,
    agents: [],
    staff: [ana],
    takesRequests: false,
  });

  it("is added on the way, and chosen, without losing what was typed", async () => {
    const page = openAddressPage(<AddressStart />, {
      reads: { [DESK]: answers(desk()), [COVER]: answers(cover([])) },
      writes: [
        async () => {
          page.reads[DESK] = answers(
            desk({
              inboxes: [
                {
                  id: "events",
                  name: "Events",
                  address: null,
                  activeSetupId: null,
                },
              ],
            }),
          );

          return Response.json(
            cover([
              {
                id: "events",
                name: "Events",
                people: [{ id: ana.id, name: "Ana" }],
              },
            ]),
          );
        },
      ],
      search: "?way=existing",
    });

    await screen.findByRole("textbox", { name: EXISTING });
    type(EXISTING, PUBLIC);
    press("Add a new inbox");

    const name = await screen.findByRole("textbox", { name: "Name" });
    fireEvent.change(name, { target: { value: "Events" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Ana" }));
    press("Add inbox");

    await screen.findByRole("textbox", { name: EXISTING });
    await waitFor(() => expect(inboxField().textContent).toContain("Events"));
    expect(document.activeElement).toBe(inboxField());
    expect(address(EXISTING).value).toBe(PUBLIC);
    expect(page.sent.at(0)?.path).toBe("/api/admin/support/inboxes");
  });

  it("can be left alone again", async () => {
    openAddressPage(<AddressStart />, {
      reads: { [DESK]: answers(desk()), [COVER]: answers(cover([])) },
      search: "?way=existing",
    });
    await screen.findByRole("textbox", { name: EXISTING });
    type(EXISTING, PUBLIC);
    press("Add a new inbox");
    await screen.findByRole("textbox", { name: "Name" });
    press("Back to the address");

    expect(address(EXISTING).value).toBe(PUBLIC);
    expect(screen.queryByRole("textbox", { name: "Name" })).toBeNull();
  });
});

describe("leaving", () => {
  it("asks before typed words are lost", async () => {
    open(desk({ setups: [setup()] }), [], "?way=existing");
    await screen.findByRole("textbox", { name: EXISTING });
    type(EXISTING, "help@church.example");

    const away = document.createElement("a");
    away.href = "/support";
    document.body.append(away);
    fireEvent.click(away);
    away.remove();

    await expect(
      screen.findByRole("alertdialog", { name: "Leave without saving?" }),
    ).resolves.toBeTruthy();
  });
});
