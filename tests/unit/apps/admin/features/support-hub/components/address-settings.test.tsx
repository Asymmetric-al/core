// @vitest-environment jsdom

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  BO,
  capturing,
  details,
  domain,
  live,
  PUBLIC,
  review,
  setup,
  SETUP_ID,
} from "../address-fixture";
import { answers, lost, refuses } from "../address-page";
import { FINE, inUse, openSettings, panel, press } from "../settings-page";
import { DETAILS, REVIEW } from "../setup-page";

const DELIVERY = "/settings/integrations/resend";
const INBOXES = "/support/settings/inbox";
const SETUP = `${INBOXES}/address/${SETUP_ID}`;

const RECEIVES =
  "New mail still comes in. Replies can’t leave until this is put right.";

const STOPPED =
  "New mail may not arrive, and replies can’t leave, until this is put right.";

afterEach(cleanup);

const line = (name: string) =>
  screen.getByText(name, { selector: "dt" }).parentElement?.querySelector("dd")
    ?.textContent;

const link = (name: string) =>
  screen.getByRole("link", { name }).getAttribute("href");

const task = async (name: string) =>
  await screen.findByRole("heading", { level: 3, name });

describe("the email settings of a live address", () => {
  it("shows the address, its inbox and how it stands", async () => {
    openSettings();
    const address = await panel(PUBLIC);

    expect(within(address).getByText("Active")).toBeTruthy();
    expect(within(address).getByText(FINE)).toBeTruthy();
    expect(
      within(address).getByText(
        "New mail to this address comes to the Care inbox.",
      ),
    ).toBeTruthy();
    expect(link("Open inbox")).toBe("/support?inbox=care");
    expect(document.activeElement).toBe(document.body);
  });

  it("shows what people see and who handles the mail, with the places to change it", async () => {
    openSettings();
    await panel(PUBLIC);

    expect(line("People write to")).toBe(PUBLIC);
    expect(line("Replies come from")).toContain(
      "Church Example <hello@mail.church.example>",
    );
    expect(line("Their reply returns to")).toBe(PUBLIC);
    expect(line("Signature")).toContain("name, title and email address");
    expect(line("Inbox")).toBe("Care");
    expect(line("Covered by")).toContain("Ana");
    expect(line("Automatic confirmation")).toContain("Off.");
    expect(link("Change the sender")).toBe(DELIVERY);
    expect(link("Change who covers it")).toBe(INBOXES);
  });

  it("says since when it is live, and what can’t be changed here", async () => {
    openSettings();
    const address = await panel(PUBLIC);
    const since = within(address).getByText(/^Live since/);

    expect(since.textContent).toContain("Activated by Ana.");
    expect(since.querySelector("time")?.getAttribute("dateTime")).toBe(
      "2026-12-29T10:00:00.000Z",
    );
    expect(
      within(address).getByText(
        "Changing this address, pausing it or taking it out of use isn’t possible here yet.",
      ),
    ).toBeTruthy();
  });

  it("claims no name for somebody or an inbox that it doesn’t know", async () => {
    const setupNow = live({
      activatedBy: { id: BO, name: null },
      inboxId: "newest",
    });

    openSettings({ setup: setupNow }, { stored: inUse({ setup: setupNow }) });
    const address = await panel(PUBLIC);

    expect(within(address).getByText(/^Live since/).textContent).toContain(
      "Activated by Name not set.",
    );
    expect(
      within(address).getByText(
        "New mail to this address comes to the chosen inbox.",
      ),
    ).toBeTruthy();
    expect(line("Inbox")).toBe("The chosen inbox");
  });
});

describe("a live address that needs something", () => {
  it.each([
    [
      "receiving is paused",
      { outcome: "connection_not_ready", reason: "paused" },
      "Receiving is paused",
      STOPPED,
      "Open Email delivery",
      DELIVERY,
    ],
    [
      "its domain hasn’t been moved",
      { outcome: "domain_not_moved", domain: "in.church.example" },
      "in.church.example has to be moved first",
      STOPPED,
      "Open Email delivery",
      DELIVERY,
    ],
  ] as const)(
    "says what stopped and where to put it right when %s",
    async (_what, problem, title, impact, action, href) => {
      openSettings({ unmet: [problem] });
      const address = await panel(PUBLIC);

      expect(
        within(address).getByRole("heading", { name: title }),
      ).toBeTruthy();
      expect(within(address).getByText(impact)).toBeTruthy();
      expect(link(action)).toBe(href);
      expect(screen.queryByText(FINE)).toBeNull();
    },
  );

  it("lets the domain be checked where the problem is shown", async () => {
    openSettings(
      { unmet: [{ outcome: "domain_not_ready", domain: "in.church.example" }] },
      {
        stored: inUse({
          connection: {
            state: "ready",
            reason: null,
            domains: [domain({ state: "failed" })],
          },
        }),
      },
    );
    await task("in.church.example isn’t ready to receive mail");

    expect(screen.getByText(STOPPED)).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "Check in.church.example" }),
    ).toHaveLength(1);
  });

  it("asks to connect a lost domain again, without the advice for a new one", async () => {
    openSettings({ unmet: [{ outcome: "domain_unknown" }] });
    const title = await task("in.church.example isn’t connected any more");
    const text = title.parentElement?.textContent;

    expect(text).toContain(
      "Add the domain to your organization’s Resend account again, and turn on receiving for it there. Then check it here.",
    );
    expect(text).toContain(STOPPED);
    expect(text).not.toContain("gets no other mail");
  });

  it.each([
    [
      { outcome: "not_registered" },
      "This address has lost its connection",
      "Its setup belongs to an email connection that isn’t there any more. This can’t be put right here yet.",
    ],
    [
      { outcome: "not_available" },
      "This address can’t be checked here",
      "A part of Asym that it needs isn’t available here right now. There is nothing you can do about it on this page.",
    ],
  ] as const)(
    "says so when nobody can put it right here",
    async (problem, title, words) => {
      openSettings({ unmet: [problem] });
      const text = (await task(title)).parentElement?.textContent;

      expect(text).toContain(words);
      expect(text).toContain(STOPPED);
      expect(text).not.toMatch(/setup stays saved|connection step/u);
    },
  );

  it("tells a lost test apart from mail that doesn’t arrive", async () => {
    openSettings({
      unmet: [
        {
          outcome: "route_unproved",
          state: "expired",
          reason: "connection_changed",
        },
      ],
    });
    await task("This address has to be tested again");

    expect(screen.getByText(RECEIVES)).toBeTruthy();
    expect(screen.queryByText(STOPPED)).toBeNull();
  });

  it("shows one problem at a time, the first one first", async () => {
    openSettings({
      unmet: [
        { outcome: "connection_not_ready", reason: "paused" },
        { outcome: "route_unproved", state: "expired", reason: null },
      ],
    });
    await task("Receiving is paused");

    expect(
      screen.queryByRole("heading", {
        name: "This address has to be tested again",
      }),
    ).toBeNull();
  });

  it("shows that it is fine again, and keeps the focus there", async () => {
    const { client, reads } = openSettings(
      { unmet: [{ outcome: "domain_not_ready", domain: "in.church.example" }] },
      {
        stored: inUse({
          connection: {
            state: "ready",
            reason: null,
            domains: [domain({ state: "pending" })],
          },
        }),
      },
    );

    await task("in.church.example isn’t ready to receive mail");
    screen.getByRole("button", { name: "Check in.church.example" }).focus();

    reads[REVIEW] = answers(review({ setup: live() }));
    await client.invalidateQueries({ queryKey: keys.addressReview(SETUP_ID) });
    const fine = await screen.findByText(FINE);

    await waitFor(() => {
      expect(document.activeElement).toBe(fine);
    });
  });
});

describe("email settings that can’t be read", () => {
  it("hides live settings when access to the review is withdrawn", async () => {
    const page = openSettings();
    await panel("Older mail");
    page.reads[REVIEW] = answers({ allowed: false });
    await page.client.invalidateQueries({
      queryKey: keys.addressReview(SETUP_ID),
    });
    await screen.findByText("This is for administrators");
    expect(screen.queryByRole("region", { name: "Older mail" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Test" })).toBeNull();
  });

  it("doesn’t take a failed read for an address without a problem", async () => {
    const { reads } = openSettings({}, { reads: { [REVIEW]: lost } });
    await screen.findByText("Couldn’t load the email settings");

    expect(screen.queryByText(FINE)).toBeNull();

    reads[REVIEW] = answers(review({ setup: live() }));
    press("Try again");
    await expect(screen.findByText(FINE)).resolves.toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2, name: PUBLIC }),
    );
  });

  it("keeps what is known when a later read fails, but not the claim that all is well", async () => {
    const { client, reads } = openSettings();
    await screen.findByText(FINE);

    reads[REVIEW] = lost;
    await client.invalidateQueries({ queryKey: keys.addressReview(SETUP_ID) });
    await screen.findByText("Couldn’t load how this address stands");

    expect(screen.queryByText(FINE)).toBeNull();
    expect(line("People write to")).toBe(PUBLIC);

    const address = within(await panel(PUBLIC));
    reads[REVIEW] = answers(review({ setup: live() }));
    const again = address.getByRole("button", { name: "Try again" });
    again.focus();
    fireEvent.click(again);

    await expect(address.findByText(FINE)).resolves.toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2, name: PUBLIC }),
    );
  });

  it("keeps the focus in the panel when a later read fails", async () => {
    const { client, reads } = openSettings({
      unmet: [{ outcome: "connection_not_ready", reason: "paused" }],
    });

    const action = await screen.findByRole("link", {
      name: "Open Email delivery",
    });

    action.focus();
    reads[REVIEW] = lost;
    await client.invalidateQueries({ queryKey: keys.addressReview(SETUP_ID) });
    await screen.findByText("Couldn’t load how this address stands");

    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2, name: PUBLIC }),
    );
  });

  it("says when the setup isn’t there", async () => {
    openSettings(
      {},
      { reads: { [DETAILS]: refuses(404, { error: "Not found." }) } },
    );

    await expect(
      screen.findByText("This setup isn’t here"),
    ).resolves.toBeTruthy();
  });

  it("is only for administrators", async () => {
    openSettings({}, { stored: { allowed: false } });

    await expect(
      screen.findByText("This is for administrators"),
    ).resolves.toBeTruthy();
    expect(screen.queryByText(PUBLIC)).toBeNull();
  });
});

describe("email settings of an address that isn’t live", () => {
  it.each([
    ["a draft", setup()],
    ["a setup in progress", capturing()],
  ])("leads from %s to its setup", async (_what, stored) => {
    openSettings({ setup: stored }, { stored: details({ setup: stored }) });
    const card = await panel("This address isn’t live yet");

    expect(card.textContent).toContain(PUBLIC);
    expect(link("Go on with the setup")).toBe(SETUP);
    expect(screen.queryByText("Active")).toBeNull();
    expect(screen.queryByText(FINE)).toBeNull();
  });

  it("leads from a canceled setup to its page", async () => {
    const canceled = capturing({ stage: "canceled", revision: 3 });

    openSettings({ setup: canceled }, { stored: details({ setup: canceled }) });
    await panel("This setup was canceled");

    expect(link("See the setup")).toBe(SETUP);
  });
});
