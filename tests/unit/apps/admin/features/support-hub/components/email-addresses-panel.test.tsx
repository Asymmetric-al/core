// @vitest-environment jsdom

import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import { EmailAddressesPanel } from "../../../../../../../apps/admin/features/support-hub/components/settings/inbox/EmailAddressesPanel";
import {
  capturing,
  dedicated,
  desk,
  OTHER_SETUP_ID,
  PUBLIC,
  SETUP_ID,
} from "../address-fixture";
import type { OpenDesk } from "../address-fixture";
import { answers, lost, openAddressPage } from "../address-page";

const DESK = "/api/admin/support/address-setups";
const HERE = "/support/settings/inbox/address";
const LIVE = "00000000-0000-4000-8000-00000000a003";

afterEach(cleanup);

const open = (stored: OpenDesk | { allowed: false }) =>
  openAddressPage(<EmailAddressesPanel />, {
    reads: { [DESK]: answers(stored) },
  });

const everyKind = desk({
  inboxes: [
    { id: "care", name: "Care", address: null, activeSetupId: null },
    { id: "gifts", name: "Gifts", address: null, activeSetupId: null },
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
      activeSetupId: LIVE,
    },
  ],
  setups: [
    capturing(),
    dedicated({ id: OTHER_SETUP_ID, inboxId: null, publicAddress: null }),
  ],
});

test("says where people write to each inbox, and leads to the next step", async () => {
  open(everyKind);

  const list = await screen.findByRole("list", { name: "Email addresses" });

  const rows = within(list)
    .getAllByRole("listitem")
    .map((row) => {
      const link = within(row).getByRole("link");

      return [
        row.querySelector('[data-slot="item-title"]')?.textContent,
        row.querySelector('[data-slot="item-description"]')?.textContent,
        link.textContent,
        link.getAttribute("href"),
      ];
    });

  expect(rows).toStrictEqual([
    [
      "Care",
      `${PUBLIC}. Its setup isn’t finished.`,
      "Continue setting up Care",
      `${HERE}/${SETUP_ID}`,
    ],
    [
      "Gifts",
      "No email address yet.",
      "Set up an address for Gifts",
      `${HERE}?inbox=gifts`,
    ],
    [
      "Help",
      "help@church.example. It was set up before this list existed, and it works as it did.",
      "Set up this address for Help",
      `${HERE}?way=existing&inbox=help`,
    ],
    [
      "Live",
      "live@church.example",
      "Email settings for Live",
      `${HERE}/${LIVE}/settings`,
    ],
    [
      "No inbox yet",
      "No address yet. Its setup isn’t finished.",
      "Continue without an inbox",
      `${HERE}/${OTHER_SETUP_ID}`,
    ],
  ]);
  expect(
    screen
      .getByRole("link", { name: "Set up an email address" })
      .getAttribute("href"),
  ).toBe(HERE);
});

test("starts nothing new where that isn’t available yet, but keeps what is there", async () => {
  open({ ...everyKind, canStart: false });

  const list = await screen.findByRole("list", { name: "Email addresses" });

  expect(
    within(list)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href")),
  ).toStrictEqual([
    `${HERE}/${SETUP_ID}`,
    `${HERE}/${LIVE}/settings`,
    `${HERE}/${OTHER_SETUP_ID}`,
  ]);
  expect(
    screen.queryByRole("link", { name: "Set up an email address" }),
  ).toBeNull();
});

test.each([
  ["somebody who isn’t an administrator", { allowed: false }],
  ["an organization that can’t use it yet", desk({ canStart: false })],
] as const)("isn’t there for %s", async (_, stored) => {
  const { asked } = open(stored);

  await waitFor(() => expect(asked).toStrictEqual([DESK]));
  await waitFor(() => expect(screen.queryByText("Email addresses")).toBeNull());
});

test("leads to the first address while there is no inbox", async () => {
  open(desk({ inboxes: [] }));

  await expect(
    screen.findByText(
      "There is no inbox yet. You can add one while you set up an address.",
    ),
  ).resolves.toBeTruthy();
  expect(
    screen.getByRole("link", { name: "Set up an email address" }),
  ).toBeTruthy();
});

test("offers to try again when the addresses can’t be read", async () => {
  const page = openAddressPage(<EmailAddressesPanel />, {
    reads: { [DESK]: lost },
  });

  await screen.findByText("Couldn’t load the email addresses");
  page.reads[DESK] = answers(everyKind);
  screen.getByRole("button", { name: "Try again" }).click();

  await expect(
    screen.findByRole("list", { name: "Email addresses" }),
  ).resolves.toBeTruthy();
});
