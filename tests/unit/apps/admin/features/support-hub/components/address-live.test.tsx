// @vitest-environment jsdom

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { RouteBody } from "../../../../../../../apps/admin/features/mission-control/route-answer";
import {
  capturing,
  DEDICATED,
  dedicated,
  details,
  FORWARDING,
  live,
  proof,
  proved,
  PUBLIC,
  review,
  SETUP_ID,
} from "../address-fixture";
import type { OpenDetails, OpenReview } from "../address-fixture";
import { answers, lost } from "../address-page";
import { openSetupPage, REVIEW } from "../setup-page";

const SETTINGS = `/support/settings/inbox/address/${SETUP_ID}/settings`;

afterEach(cleanup);

const inUse = (change: Partial<OpenDetails> = {}) =>
  details({
    setup: live(),
    obstacle: null,
    goesTo: { inboxId: "care", byDomainRule: false },
    mailbox: proved(),
    route: proved(),
    ...change,
  });

const openLive = (
  stored: RouteBody = inUse(),
  found: Partial<OpenReview> = {},
  options: Parameters<typeof openSetupPage>[1] = {},
) =>
  openSetupPage(stored, {
    ...options,
    reads: {
      [REVIEW]: answers(review({ setup: live(), ...found })),
      ...options.reads,
    },
  });

const heading = async (name: string) =>
  await screen.findByRole("heading", { level: 2, name });

const link = (name: string) =>
  screen.getByRole("link", { name }).getAttribute("href");

const held = (count: number): OpenReview["waiting"] => ({
  count,
  oldestAt: "2026-12-29T08:00:00.000Z",
  expiresAt: "2099-01-12T08:00:00.000Z",
});

const older = (count: number, more = false): OpenReview["olderMail"] => ({
  count,
  onItsWay: 0,
  more,
  oldestAt: "2026-12-20T08:00:00.000Z",
  until: "2026-12-29T10:00:00.000Z",
});

describe("an address that is live", () => {
  it("hides the active address when the review no longer allows access", async () => {
    const page = openLive();
    await screen.findByText("No held mail is left from the time of the setup.");
    page.reads[REVIEW] = answers({ allowed: false });
    await page.client.invalidateQueries({
      queryKey: keys.addressReview(SETUP_ID),
    });
    await screen.findByText("This is for administrators");
    expect(screen.queryByText(`${PUBLIC} is live`)).toBeNull();
    expect(screen.queryByRole("link", { name: "Email settings" })).toBeNull();
  });

  it("shows the address, its inbox and where to go next", async () => {
    openLive();
    await heading(`${PUBLIC} is live`);

    expect(document.activeElement).toBe(document.body);
    expect(screen.getByText("Active")).toBeTruthy();
    expect(
      within(screen.getByRole("group", { name: "People write to" })).getByRole(
        "button",
        { name: /Copy/ },
      ),
    ).toBeTruthy();
    expect(
      screen.getByText("New mail to this address comes to the Care inbox."),
    ).toBeTruthy();
    expect(link("Open inbox")).toBe("/support?inbox=care");
    expect(link("Email settings")).toBe(SETTINGS);
  });

  it("offers no step and no cancel any more", async () => {
    openLive(inUse(), {}, { search: "?step=verify" });
    await heading(`${PUBLIC} is live`);

    expect(screen.queryByRole("button", { name: "Cancel setup" })).toBeNull();
    expect(
      screen.queryByRole("navigation", { name: "Setup steps" }),
    ).toBeNull();
    expect(screen.queryByText("Save and leave")).toBeNull();
  });

  it("says what the mailbox goes on doing, and that its forwarding has to stay on", async () => {
    openLive();
    await heading(`${PUBLIC} is live`);

    const text = document.body.textContent;

    expect(text).toContain(
      `Leave the forwarding from ${PUBLIC} to ${FORWARDING} on.`,
    );
    expect(text).toContain(
      "Answer people in Asym. What somebody answers from the mailbox itself doesn’t show up here.",
    );
    expect(text).toContain(
      "The mailbox keeps its own copies by its own rules. Its older mail isn’t copied to Asym.",
    );
    expect(text).not.toContain("DNS records");
  });

  it("names the DNS records that keep a new address working", async () => {
    openLive(
      inUse({
        setup: live({
          ...dedicated(),
          revision: 3,
          stage: "active",
          receivingAddress: DEDICATED,
        }),
        forwards: false,
        mailbox: null,
      }),
    );
    await heading(`${DEDICATED} is live`);

    const text = document.body.textContent;

    expect(text).toContain(
      "Leave the DNS records of support.church.example as they are.",
    );
    expect(text).not.toContain("forwarding");
    expect(text).not.toContain("mailbox");
  });

  it("asks for nothing outside when the mail always came to Asym", async () => {
    openLive(
      inUse({
        setup: live({ receivingAddress: PUBLIC }),
        forwards: false,
        mailbox: null,
      }),
    );
    await heading(`${PUBLIC} is live`);

    expect(document.body.textContent).not.toMatch(/forwarding|DNS|mailbox/u);
  });

  it("says that the address changes nowhere else by itself", async () => {
    openLive();
    await heading(`${PUBLIC} is live`);

    expect(
      screen.getByText(
        "Nothing else changes by itself. Your website, letters and receipts keep the address they show now.",
      ),
    ).toBeTruthy();
  });
});

describe("mail from before", () => {
  it.each([
    [
      1,
      "1 message from the time of the setup is on its way into the inbox. That can take up to half an hour. It keeps the time when it arrived.",
    ],
    [
      4,
      "4 messages from the time of the setup are on their way into the inbox. That can take up to half an hour. They keep the times when they arrived.",
    ],
  ])("says that held mail is still moving: %i", async (count, words) => {
    openLive(inUse(), { waiting: held(count) });
    await heading(`${PUBLIC} is live`);

    await expect(screen.findByText(words)).resolves.toBeTruthy();
  });

  it("claims nothing about earlier mail when none waits", async () => {
    openLive();
    await heading(`${PUBLIC} is live`);

    await expect(
      screen.findByText("No held mail is left from the time of the setup."),
    ).resolves.toBeTruthy();
    expect(document.body.textContent).not.toMatch(
      /imported|processed|older message/u,
    );
  });

  it("doesn’t take a failed read for an empty queue", async () => {
    const { reads } = openLive(inUse(), {}, { reads: { [REVIEW]: lost } });
    await screen.findByText("Couldn’t load the waiting mail");

    expect(screen.getByText("Active")).toBeTruthy();
    expect(screen.queryByText(/No held mail is left/)).toBeNull();

    reads[REVIEW] = answers(review({ setup: live(), waiting: held(2) }));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await expect(
      screen.findByText(/2 messages from the time of the setup/),
    ).resolves.toBeTruthy();
  });

  it("keeps no old count when a later read fails", async () => {
    const { client, reads } = openLive(inUse(), { waiting: held(2) });
    await screen.findByText(/2 messages from the time of the setup/);

    reads[REVIEW] = lost;
    await client.invalidateQueries({ queryKey: keys.addressReview(SETUP_ID) });
    await screen.findByText("Couldn’t load the waiting mail");

    expect(screen.queryByText(/messages from the time/)).toBeNull();
  });

  it.each([
    [older(1), "1 older message to this address waits for a decision."],
    [older(12), "12 older messages to this address wait for a decision."],
    [
      older(1000, true),
      "At least 1,000 older messages to this address wait for a decision.",
    ],
  ])(
    "leads to older mail that waits for a decision",
    async (olderMail, words) => {
      openLive(inUse(), { olderMail });
      await heading(`${PUBLIC} is live`);

      await expect(screen.findByText(words)).resolves.toBeTruthy();
      expect(link("Decide about older mail")).toBe(SETTINGS);
    },
  );
});

describe("a live address with a problem", () => {
  it.each([
    [
      "its route isn’t proved any more",
      { outcome: "route_unproved", state: "expired", reason: null },
      "This address has to be tested again",
      "New mail still comes in. Replies can’t leave until this is put right.",
    ],
    [
      "a newer test has passed that it doesn’t use yet",
      { outcome: "test_unused" },
      "The new test isn’t in use yet",
      "New mail still comes in. Replies can’t leave until this is put right.",
    ],
    [
      "receiving is paused",
      { outcome: "connection_not_ready", reason: "paused" },
      "Receiving is paused",
      "New mail may not arrive, and replies can’t leave, until this is put right.",
    ],
    [
      "its domain doesn’t receive mail any more",
      { outcome: "domain_not_ready", domain: "in.church.example" },
      "in.church.example isn’t ready to receive mail",
      "New mail may not arrive, and replies can’t leave, until this is put right.",
    ],
  ] as const)("says so when %s", async (_what, problem, title, impact) => {
    openLive(inUse(), { unmet: [problem] });

    const alert = (await screen.findByText(title)).closest('[role="note"]');

    expect(alert?.textContent).toContain(impact);
    expect(link("See what to do")).toBe(SETTINGS);
  });

  it("doesn’t judge by the newest test, which can still be running", async () => {
    openLive(inUse({ route: proof({ state: "checking" }) }));
    await heading(`${PUBLIC} is live`);
    await screen.findByText("No held mail is left from the time of the setup.");

    expect(screen.queryByRole("link", { name: "See what to do" })).toBeNull();
  });
});

describe("arriving at a live address", () => {
  it("shows nothing of a setup that isn’t live yet", async () => {
    openLive(inUse({ setup: capturing() }));
    await heading("Review");

    expect(screen.queryByText("Active")).toBeNull();
    expect(screen.queryByRole("link", { name: "Open inbox" })).toBeNull();
  });
});
