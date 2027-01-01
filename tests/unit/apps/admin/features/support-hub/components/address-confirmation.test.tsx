// @vitest-environment jsdom

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";

import {
  capturing,
  dedicated,
  DEDICATED,
  details,
  proof,
  PUBLIC,
  SETUP_ID,
} from "../address-fixture";
import type { OpenDetails } from "../address-fixture";
import { answers, lost } from "../address-page";
import { CONFIRMATION, openSetupPage } from "../setup-page";

const CODE = "99427480";
const LABEL = "Code from Google";
const receivedAt = "2026-12-30T05:20:00.000Z";

const google = { state: "code", code: CODE, receivedAt };

afterEach(cleanup);

const found = (confirmation: typeof google | null | { state: string }) =>
  answers({ allowed: true, confirmation });

const forwarding = (
  mailService: OpenDetails["setup"]["mailService"],
  change: Partial<OpenDetails> = {},
) =>
  details({
    setup: capturing({ mailService }),
    obstacle: null,
    route: proof(),
    ...change,
  });

const open = (answer = found(google), stored = forwarding("google")) =>
  openSetupPage(stored, {
    reads: { [CONFIRMATION]: answer },
    search: "?step=connection",
  });

const code = () => screen.queryByRole("group", { name: LABEL });

test("shows the code from Google, for whom it is, and what is still to do", async () => {
  const { container } = open();
  const field = await screen.findByRole("group", { name: LABEL });

  expect(field.textContent).toContain(CODE);
  expect(field.parentElement?.textContent).toContain(
    `Google sent this code for ${PUBLIC}.`,
  );
  expect(field.parentElement?.textContent).toContain(
    "choose Verify. That alone doesn’t forward any mail",
  );
  expect(
    container.querySelector(`time[datetime="${receivedAt}"]`),
  ).toBeTruthy();
});

test("says that the code shows on its own while none has arrived", async () => {
  open(found(null));

  await expect(
    screen.findByText(/No code from Google has arrived yet/),
  ).resolves.toBeTruthy();
  expect(screen.getByText(/If Gmail doesn’t ask for a code/)).toBeTruthy();
  expect(code()).toBeNull();
});

test.each([
  [
    { state: "other_mailbox", mailbox: "o•••@church.example", receivedAt },
    "for another mailbox, o•••@church.example",
    `in the settings of ${PUBLIC} itself`,
  ],
  [
    { state: "unproved", receivedAt },
    "can’t prove that Google sent it",
    "Let Gmail send the confirmation again",
  ],
  [
    { state: "unreadable", receivedAt },
    "found no clear code",
    "Let Gmail send the confirmation again",
  ],
])("shows no code but the way on for %j", async (answer, why, next) => {
  open(found(answer));
  const words = await screen.findByText(new RegExp(why, "u"));

  expect(words.textContent).toContain(next);
  expect(words.textContent).toContain("use a new address instead");
  expect(code()).toBeNull();
});

test.each([
  ["Microsoft", forwarding("microsoft")],
  ["another service", forwarding("other")],
  [
    "mail that comes to Asym already",
    forwarding("google", { forwards: false }),
  ],
  [
    "a new address",
    details({
      setup: dedicated({ stage: "capturing", receivingAddress: DEDICATED }),
      obstacle: null,
      route: proof(),
    }),
  ],
])("asks for no code with %s", async (_, stored) => {
  const { asked } = open(found(google), stored);
  await screen.findByRole("button", { name: "I need my email administrator" });

  expect(asked).not.toContain(CONFIRMATION);
  expect(code()).toBeNull();
});

test("doesn’t take a failed read for a code that hasn’t arrived", async () => {
  const { reads } = open(lost);
  await screen.findByText("Couldn’t load the code from Google");
  expect(screen.queryByText(/has arrived yet/)).toBeNull();

  reads[CONFIRMATION] = found(google);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await expect(
    screen.findByRole("group", { name: LABEL }),
  ).resolves.toBeTruthy();
});

test("forgets the code when the person leaves the step", async () => {
  const { client } = open();
  const queryKey = keys.addressConfirmation(SETUP_ID);
  await screen.findByRole("group", { name: LABEL });
  expect(client.getQueryData(queryKey)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /^Address/ }));
  await waitFor(() => expect(code()).toBeNull());
  await waitFor(() => expect(client.getQueryData(queryKey)).toBeUndefined());
});
