// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { EmailSettings } from "../../../../../../../apps/admin/features/support-hub/components/address/EmailSettings";
import {
  capturing,
  destinations,
  details,
  domain,
  HIDDEN_HOME,
  HOME,
  live,
  mailboxCheck,
  OTHER_SETUP_ID,
  proof,
  proved,
  PUBLIC,
  review,
  routeTest,
  SETUP_ID,
  testMailbox,
} from "../address-fixture";
import type { OpenReview } from "../address-fixture";
import { answers, lost } from "../address-page";
import type { Answer } from "../address-page";
import { FINE, inUse, openSettings } from "../settings-page";
import {
  CONFIRMATION,
  DESK,
  DESTINATIONS,
  DETAILS,
  openSetupPage,
  REVIEW,
  SetupPlace,
} from "../setup-page";

const DAY = 86_400_000;

const spoken: string[] = [];

const listener = new MutationObserver((changes) => {
  const region = document.querySelector('[aria-live="polite"]');
  const heard = region?.textContent;

  if (heard && changes.some(({ target }) => region.contains(target))) {
    spoken.push(heard);
  }
});

const pass = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  spoken.length = 0;
  listener.observe(document.body, { childList: true, subtree: true });
});

afterEach(async () => {
  cleanup();
  await pass(60_000);
  listener.disconnect();
  vi.useRealTimers();
});

const button = (name: string) => screen.getByRole("button", { name });

const press = (name: string) => {
  button(name).focus();
  fireEvent.click(button(name));
};

const checked = (change: Parameters<typeof mailboxCheck>[0] = {}) =>
  answers(destinations({ check: mailboxCheck(change) }));

test("speaks when more mail is held, and not what was there from the start", async () => {
  const holding = (count: number) =>
    answers(
      review({
        waiting: {
          count,
          oldestAt: new Date(Date.now() - DAY).toISOString(),
          expiresAt: new Date(Date.now() + 13 * DAY).toISOString(),
        },
      }),
    );

  const { client, reads } = openSetupPage(
    details({ setup: capturing(), obstacle: null, route: proof() }),
    { reads: { [REVIEW]: holding(1) } },
  );

  await pass(5000);
  expect(screen.getByText(/1 message is waiting/)).toBeTruthy();
  expect(spoken).toStrictEqual([]);

  reads[REVIEW] = holding(2);
  await act(async () => {
    await client.invalidateQueries();
  });
  await pass(5000);
  expect(spoken).toStrictEqual(["2 messages are waiting"]);
});

test("speaks what a domain check found, because the button stays where it is", async () => {
  openSetupPage(
    details({
      obstacle: { outcome: "domain_unchecked", domain: "in.church.example" },
      connection: {
        state: "ready",
        reason: null,
        domains: [domain({ state: "unknown" })],
      },
    }),
    { writes: [answers({ outcome: "missing" })] },
  );

  await pass(1000);
  press("Check in.church.example");
  await pass(5000);
  const shown = screen.getByText(/Add it there/, { selector: "p" });

  expect(document.activeElement).toBe(button("Check in.church.example"));
  expect(spoken).toStrictEqual([`in.church.example: ${shown.textContent}`]);
});

test("looks again while the message with the code leaves, and says once that it left", async () => {
  const { asked, reads } = openSetupPage(details(), {
    reads: { [DESTINATIONS]: checked({ mail: "sending" }) },
  });

  const reading = () => asked.filter((path) => path === DESTINATIONS).length;

  await pass(5000);
  expect(
    screen.getByText(/Asym is sending a message with a code/),
  ).toBeTruthy();
  expect(reading()).toBe(1);
  expect(spoken).toStrictEqual([]);

  reads[DESTINATIONS] = checked();
  await pass(10_000);
  expect(reading()).toBe(2);

  await pass(40_000);
  expect(reading()).toBe(2);
  expect(spoken).toStrictEqual([`A message with a code went to ${PUBLIC}.`]);
});

test("looks for the code from Google on its own, and says once that it is there", async () => {
  const { asked, reads } = openSetupPage(
    details({ setup: capturing(), obstacle: null, route: proof() }),
    { search: "?step=connection" },
  );

  const reading = () => asked.filter((path) => path === CONFIRMATION).length;

  await pass(5000);
  expect(
    screen.getByText(/No code from Google has arrived yet/, { selector: "p" }),
  ).toBeTruthy();
  expect(reading()).toBe(1);

  reads[CONFIRMATION] = answers({
    allowed: true,
    confirmation: {
      state: "code",
      code: "99427480",
      receivedAt: new Date().toISOString(),
    },
  });
  await pass(15_000);
  expect(reading()).toBe(2);
  expect(screen.getByText("99427480")).toBeTruthy();

  await pass(15_000);
  expect(reading()).toBe(3);
  expect(spoken).toStrictEqual([`Google sent this code for ${PUBLIC}.`]);
});

const AT = "2026-12-29T10:05:00.000Z";

const testing = (route = proof({ state: "checking" })) =>
  details({
    setup: capturing(),
    obstacle: null,
    mailbox: proved(),
    route,
  });

const tested = (change: Parameters<typeof routeTest>[0] = {}) =>
  answers(
    destinations({ mailboxes: [testMailbox()], route: routeTest(change) }),
  );

const arrived = { arrivedAt: AT, problem: null };

test("follows a running test on its own, and speaks each change once", async () => {
  const { asked, reads } = openSetupPage(testing(), {
    reads: { [DESTINATIONS]: tested({ mail: "sending" }) },
    search: "?step=verify",
  });

  const reading = () => asked.filter((path) => path === DESTINATIONS).length;

  await pass(5000);
  expect(screen.getByText("Answer the test message")).toBeTruthy();
  expect(reading()).toBe(1);

  reads[DESTINATIONS] = tested();
  await pass(15_000);
  expect(reading()).toBe(2);

  reads[DESTINATIONS] = tested({
    reply: arrived,
    unmet: [{ code: "new_message_missing", message: "It is missing." }],
  });
  await pass(15_000);
  expect(reading()).toBe(3);

  reads[DESTINATIONS] = tested({
    newMessage: arrived,
    reply: arrived,
    unmet: [],
  });
  await pass(60_000);
  expect(reading()).toBe(4);

  expect(spoken).toStrictEqual([
    `A test message went to ${HIDDEN_HOME}: Checking.`,
    "Sending qualified: Done.",
    "Reply returned correctly: Done.",
    "Message reached this inbox's receiving route: Done.",
    "Both messages arrived",
  ]);
  expect(document.activeElement).toBe(document.body);
});

test("stops looking when the test can’t pass any more, and says why a message didn’t count", async () => {
  const { asked, reads } = openSetupPage(testing(), {
    reads: { [DESTINATIONS]: tested() },
    search: "?step=verify",
  });

  const reading = () => asked.filter((path) => path === DESTINATIONS).length;
  await pass(5000);

  reads[DESTINATIONS] = tested({
    reply: { arrivedAt: null, problem: "It looked automatic." },
  });
  await pass(15_000);

  reads[DESTINATIONS] = tested({
    mail: "returned",
    reason: "The mailbox didn’t accept the email.",
  });
  await pass(60_000);
  expect(reading()).toBe(3);
  expect(spoken).toStrictEqual([
    "Answer the test message: Action needed. It looked automatic.",
    "The test message didn’t arrive. The mailbox didn’t accept the email.",
  ]);
});

test("looks again as soon as the person comes back to the page", async () => {
  const { asked } = openSetupPage(testing(), {
    reads: { [DESTINATIONS]: tested() },
    search: "?step=verify",
  });

  const reading = () => asked.filter((path) => path === DESTINATIONS).length;
  await pass(1000);
  expect(reading()).toBe(1);

  act(() => {
    globalThis.dispatchEvent(new Event("visibilitychange"));
  });
  await pass(1000);
  expect(reading()).toBe(2);
});

test("says that somebody else accepted the test, without moving the focus", async () => {
  const { client, reads } = openSetupPage(testing(), {
    reads: {
      [DESTINATIONS]: tested({
        newMessage: arrived,
        reply: arrived,
        unmet: [],
      }),
    },
    search: "?step=verify",
  });

  await pass(5000);
  act(() => button("Cancel setup").focus());

  reads[DESTINATIONS] = tested({
    state: "accepted",
    newMessage: arrived,
    reply: arrived,
    unmet: [],
  });
  reads[DETAILS] = answers(testing(proved()));
  await act(async () => {
    await client.invalidateQueries();
  });
  await pass(5000);

  expect(screen.getByRole("heading", { name: "The test passed" })).toBeTruthy();
  expect(document.activeElement).toBe(button("Cancel setup"));
  expect(spoken).toStrictEqual(["The test passed"]);
});

const complete = { newMessage: arrived, reply: arrived, unmet: [] };

const accepting = async (answer: Answer) => {
  const page = openSetupPage(testing(), {
    reads: { [DESTINATIONS]: tested() },
    search: "?step=verify",
    writes: [answer],
  });

  await pass(1000);
  page.reads[DESTINATIONS] = tested(complete);
  await pass(25_000);
  spoken.length = 0;

  fireEvent.click(
    screen.getByRole("combobox", { name: "Who reads what arrives here?" }),
  );
  await pass(1000);
  const person = screen.getByRole("option", { name: /^Bo/u });
  fireEvent.mouseMove(person);
  fireEvent.click(person);
  await pass(1000);

  return page;
};

const changed = {
  outcome: "unmet",
  unmet: [{ code: "setup_changed" as const, message: "The setup changed." }],
};

test("speaks once why the test isn’t accepted, when the test itself shows it", async () => {
  const { reads } = await accepting(answers(changed));
  reads[DESTINATIONS] = tested({ ...complete, unmet: changed.unmet });
  press("Accept the test");
  await pass(5000);

  expect(spoken).toStrictEqual([
    "This test can’t pass any more. The setup changed.",
  ]);
});

test("speaks why the test isn’t accepted, when only the answer says it", async () => {
  await accepting(answers(changed));
  press("Accept the test");
  await pass(5000);

  expect(spoken).toStrictEqual(["The setup changed."]);
});

test.each([
  ["an answer", answers({ outcome: "accepted" })],
  ["a lost answer", lost],
])(
  "stays at the accepted test until everything about it is there, with %s",
  async (_, answer) => {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const { asked, reads } = await accepting(answer);
    const title = (name: string) => screen.queryByRole("heading", { name });
    const before = asked.length;

    reads[DESTINATIONS] = tested({ ...complete, state: "accepted" });
    reads[DETAILS] = async () => {
      await promise;

      return Response.json(testing(proved()));
    };

    press("Accept the test");
    await pass(5000);
    expect(asked.slice(before)).toContain(DESTINATIONS);
    expect(title("Both messages arrived")).toBeTruthy();
    expect(button("Start a new test").ariaDisabled).toBe("true");

    resolve(undefined);
    await pass(5000);
    expect(document.activeElement).toBe(title("The test passed"));
    expect(spoken).toStrictEqual([]);
  },
);

const readyToTest = (known = destinations({ mailboxes: [testMailbox()] })) => ({
  reads: { [DESTINATIONS]: answers(known) },
  search: "?step=verify",
});

test("speaks why no test message was sent", async () => {
  openSetupPage(testing(proof()), {
    ...readyToTest(),
    writes: [answers({ outcome: "wait", until: null })],
  });

  await pass(1000);
  press("Send the test message");
  await pass(5000);
  expect(spoken).toStrictEqual([
    "You can’t send a test message right now. Try again later.",
  ]);
});

test.each([
  ["sender_not_ready", ["That didn’t work."]],
  ["invalid", []],
])(
  "speaks why no code was sent, but leaves %s to its field",
  async (reason, words) => {
    openSetupPage(testing(proof()), {
      ...readyToTest(destinations()),
      writes: [
        answers({ outcome: "refused", reason, message: "That didn’t work." }),
      ],
    });

    await pass(1000);
    fireEvent.change(
      screen.getByRole("textbox", { name: "Mailbox outside Asym" }),
      { target: { value: HOME } },
    );
    press("Send a code to this mailbox");
    await pass(5000);
    expect(
      screen.getByText("That didn’t work.", { selector: "form *" }),
    ).toBeTruthy();
    expect(spoken).toStrictEqual(words);
  },
);

test("says why a running test ended", async () => {
  const { client, reads } = openSetupPage(testing(), {
    reads: { [DESTINATIONS]: tested() },
    search: "?step=verify",
  });

  await pass(5000);
  reads[DESTINATIONS] = tested({ state: "expired" });
  reads[DETAILS] = answers(
    testing(proof({ state: "expired", reason: "check_expired" })),
  );
  await act(async () => {
    await client.invalidateQueries();
  });
  await pass(5000);

  expect(spoken).toStrictEqual([
    "The last test ran out before everything had arrived.",
  ]);
});

test("speaks a wrong code when the person went on to something else", async () => {
  const { promise, resolve } = Promise.withResolvers<undefined>();

  openSetupPage(details(), {
    reads: { [DESTINATIONS]: checked() },
    writes: [
      async () => {
        await promise;

        return Response.json({ outcome: "wrong" });
      },
    ],
  });

  await pass(1000);
  fireEvent.change(
    screen.getByRole("textbox", { name: "Code from the message" }),
    { target: { value: "ASYM-0000" } },
  );
  press("Confirm the code");
  await pass(1000);
  act(() => button("Cancel setup").focus());
  resolve(undefined);
  await pass(5000);

  expect(document.activeElement).toBe(button("Cancel setup"));
  expect(spoken).toStrictEqual([
    screen.getByText(/This isn’t the code/, { selector: "form *" }).textContent,
  ]);
});

const uncovered = answers(
  review({ unmet: [{ outcome: "inbox_not_covered" }] }),
);

const READY =
  "Everything is ready. Check the details below, then activate the inbox.";

const openReview = () =>
  openSetupPage(testing(proved()), {
    reads: { [REVIEW]: uncovered },
    search: "?step=review",
  });

test("says when nothing is left to do before the activation, and when something is again", async () => {
  const { reads } = openReview();
  await pass(5000);
  expect(spoken).toStrictEqual([]);

  reads[REVIEW] = answers(review());
  await pass(60_000);
  reads[REVIEW] = uncovered;
  await pass(60_000);

  expect(spoken).toStrictEqual([
    READY,
    "One thing still has to be done before you can activate this inbox.",
  ]);
});

test("doesn’t say the sentence a second time when the focus goes to it", async () => {
  const { reads } = openReview();
  await pass(1000);
  act(() => screen.getByRole("link", { name: "Choose who covers it" }).focus());

  reads[REVIEW] = answers(review());
  await pass(60_000);

  expect(document.activeElement).toBe(screen.getByText(READY));
  expect(spoken).toStrictEqual([]);
});

test("says when the mail held during the setup is in the inbox", async () => {
  const withHeld = (count: number) =>
    answers(
      review({
        setup: live(),
        waiting: { count, oldestAt: AT, expiresAt: "2099-01-12T08:00:00.000Z" },
      }),
    );

  const { reads } = openSetupPage(
    details({ setup: live(), obstacle: null, route: proved() }),
    { reads: { [REVIEW]: withHeld(1) } },
  );

  await pass(5000);
  expect(screen.getByText(/^1 message from the time/)).toBeTruthy();
  expect(spoken).toStrictEqual([]);

  reads[REVIEW] = withHeld(0);
  await pass(60_000);
  expect(spoken).toStrictEqual([
    "No held mail is left from the time of the setup.",
  ]);
});

const paused: OpenReview["unmet"] = [
  { outcome: "connection_not_ready", reason: "paused" },
];

test("says when something goes wrong with a live address, and when it is right again", async () => {
  const { reads } = openSettings();
  await pass(5000);
  expect(screen.getByText(FINE, { selector: "p" })).toBeTruthy();
  expect(spoken).toStrictEqual([]);

  reads[REVIEW] = answers(review({ setup: live(), unmet: paused }));
  await pass(60_000);
  reads[REVIEW] = answers(review({ setup: live() }));
  await pass(60_000);

  expect(spoken).toStrictEqual(["Receiving is paused", FINE]);
});

test("doesn’t say how a live address stands a second time when the focus goes there", async () => {
  const { reads } = openSettings({ unmet: paused });
  await pass(1000);
  act(() => screen.getByRole("link", { name: "Open Email delivery" }).focus());

  reads[REVIEW] = answers(review({ setup: live() }));
  await pass(60_000);

  expect(document.activeElement).toBe(
    screen.getByText(FINE, { selector: "p" }),
  );
  expect(spoken).toStrictEqual([]);
});

test("says when a live address has lost its test, and why", async () => {
  const { reads } = openSettings();
  await pass(5000);

  reads[DETAILS] = answers(
    inUse({ route: proof({ state: "expired", reason: "connection_changed" }) }),
  );
  reads[REVIEW] = answers(
    review({
      setup: live(),
      unmet: [
        {
          outcome: "route_unproved",
          state: "expired",
          reason: "connection_changed",
        },
      ],
    }),
  );
  await pass(60_000);

  expect(spoken).toStrictEqual([
    "This address has to be tested again",
    "The receiving connection changed after the last test, so it no longer counts.",
  ]);
});

test("says that a live address is fine once its new test is in use", async () => {
  const { reads, writes } = openSettings({
    unmet: [{ outcome: "test_unused" }],
  });

  const setup = live({ revision: 4 });
  await pass(5000);

  writes.push(async () => {
    reads[DETAILS] = answers(inUse({ setup }));
    reads[REVIEW] = answers(review({ setup }));

    return Response.json(setup);
  });
  press("Use the new test");
  await pass(5000);

  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "The test passed" }),
  );
  expect(spoken).toStrictEqual([FINE]);
});

test("says that older mail comes in and that it is done, but not every number", async () => {
  const setup = live({ revision: 4 });

  const olderMail = (count: number, onItsWay: number) => ({
    count,
    onItsWay,
    more: false,
    oldestAt: count === 0 ? null : "2026-12-20T08:00:00.000Z",
    until: "2026-12-29T10:00:00.000Z",
  });

  const { reads, writes } = openSettings({ olderMail: olderMail(12, 0) });
  await pass(5000);

  const moves = (count: number, onItsWay: number) => {
    reads[REVIEW] = answers(
      review({ setup, olderMail: olderMail(count, onItsWay) }),
    );
  };

  writes.push(async () => {
    reads[DETAILS] = answers(inUse({ setup }));
    moves(0, 12);

    return Response.json(setup);
  });
  press("Let them in");
  await pass(1000);
  fireEvent.click(
    within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Let them in",
    }),
  );
  await pass(5000);
  expect(spoken).toStrictEqual(["Older mail is on its way into the inbox."]);

  moves(0, 5);
  await pass(60_000);
  expect(screen.getByText(/^5 older messages are on their way/)).toBeTruthy();
  moves(0, 0);
  await pass(60_000);

  expect(spoken).toStrictEqual([
    "Older mail is on its way into the inbox.",
    "No older mail is waiting.",
  ]);
});

test("doesn’t take another live address for a change of the first one", async () => {
  const other = live({
    id: OTHER_SETUP_ID,
    inboxId: "gifts",
    publicAddress: "gifts@church.example",
  });

  const { rerender } = openSettings(
    {},
    {
      reads: {
        [`${DESK}/${OTHER_SETUP_ID}`]: answers(inUse({ setup: other })),
        [`${DESK}/${OTHER_SETUP_ID}/review`]: answers(
          review({ setup: other, unmet: paused }),
        ),
      },
    },
  );

  const show = async (setupId: string) => {
    rerender(
      <SetupPlace>
        <EmailSettings setupId={setupId} />
      </SetupPlace>,
    );
    await pass(5000);
  };

  await pass(5000);
  await show(OTHER_SETUP_ID);
  expect(
    screen.getByRole("heading", { name: "Receiving is paused" }),
  ).toBeTruthy();

  await show(SETUP_ID);
  expect(screen.getByText(FINE, { selector: "p" })).toBeTruthy();
  expect(spoken).toStrictEqual([]);
});
