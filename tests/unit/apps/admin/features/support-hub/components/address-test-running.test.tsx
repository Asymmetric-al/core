// @vitest-environment jsdom

import { supportHubQueryKeys as keys } from "@asym/database/query-keys";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, test } from "vitest";

import {
  BO,
  capturing,
  cover,
  destinations,
  details,
  HIDDEN_HOME,
  proof,
  proved,
  PUBLIC,
  REFERENCE,
  routeTest,
  SETUP_ID,
  TEST_ID,
  testMailbox,
} from "../address-fixture";
import type { OpenDetails } from "../address-fixture";
import { answers, lost, refuses } from "../address-page";
import type { Answer } from "../address-page";
import {
  choosePerson,
  COVER,
  DESTINATIONS,
  DETAILS,
  openSetupPage,
  REPLIES,
} from "../setup-page";

const anyText: unknown = expect.any(String);

const ACCEPT = `${REPLIES}/route-checks/${TEST_ID}/accept`;
const TITLE = `Test ${PUBLIC}`;
const RUNNING = "The test is running";
const ARRIVED = "Both messages arrived";
const PASSED = "The test passed";
const WHO = "Who reads what arrives here?";
const PASSWORD = "Enter your password, then press the button again.";
const NEW_TEST = "Start a new test";

const RECEIVED = "Message reached this inbox's receiving route";
const RETURNED = "Reply returned correctly";
const SENDS = "Sending qualified";

const NEXT_TEST_ID = "00000000-0000-4000-8000-00000000e002";

const AT = "2026-12-29T10:05:00.000Z";
const LATER = "2026-12-29T10:07:00.000Z";

type Test = NonNullable<ReturnType<typeof destinations>["route"]>;

afterEach(cleanup);

const testing = (change: Partial<OpenDetails> = {}) =>
  details({
    setup: capturing(),
    obstacle: null,
    mailbox: proved(),
    route: proof({ state: "checking" }),
    ...change,
  });

const found = (change: Partial<Test> = {}) =>
  answers(
    destinations({
      mailboxes: [testMailbox()],
      route: routeTest(change),
    }),
  );

const arrived = (arrivedAt: string) => ({ arrivedAt, problem: null });

const complete = (change: Partial<Test> = {}) =>
  found({
    newMessage: arrived(AT),
    reply: arrived(LATER),
    unmet: [],
    ...change,
  });

const passed = proved({ newMessageAt: AT, replyAt: LATER });

const open = ({
  known = found(),
  reads = {},
  stored = testing(),
  writes,
}: {
  known?: Answer;
  reads?: Record<string, Answer>;
  stored?: OpenDetails;
  writes?: Answer[];
} = {}) =>
  openSetupPage(stored, {
    reads: { [DESTINATIONS]: known, ...reads },
    search: "?step=verify",
    writes,
  });

const heading = async (name: string) =>
  await screen.findByRole("heading", { level: 3, name });

const button = async (name: string) =>
  await screen.findByRole("button", { name });

async function press(name: string) {
  const pressed = await button(name);
  pressed.focus();
  fireEvent.click(pressed);
}

async function line(words: string) {
  const title = await screen.findByText(words, { selector: "li *" });
  const item = title.closest("li");

  if (!item) {
    throw new Error("This line isn’t in the list.");
  }

  return item;
}

describe("a running test", () => {
  it("says what to do, with the subject to copy", async () => {
    const { container } = open();
    await heading(RUNNING);

    const sending = await line(`A test message went to ${HIDDEN_HOME}`);
    expect(sending.textContent).toContain("Checking");

    const answer = await line("Answer the test message");
    expect(answer.textContent).toContain(HIDDEN_HOME);
    expect(answer.textContent).toContain(PUBLIC);

    const message = await line("Write a new message");
    expect(message.textContent).toContain(PUBLIC);
    const subject = within(message).getByRole("group", { name: "Subject" });
    expect(within(subject).getByText(REFERENCE)).toBeTruthy();
    expect(within(subject).getByRole("button", { name: /Copy/ })).toBeTruthy();

    expect(
      container.querySelector('time[datetime="2026-12-30T10:00:00.000Z"]'),
    ).toBeTruthy();
    expect(
      screen.getByText(/a missing message alone doesn’t show what is wrong/),
    ).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: WHO })).toBeNull();
    expect(screen.queryByText("The reply hasn’t arrived yet.")).toBeNull();
  });

  it.each(["starting", "sending"] as const)(
    "doesn’t say that a message has left while it is %s",
    async (mail) => {
      open({ known: found({ mail }) });

      await expect(
        line(`Asym sends a test message to ${HIDDEN_HOME}`),
      ).resolves.toBeTruthy();
      expect(screen.queryByText(/A test message went to/)).toBeNull();
    },
  );

  it("shows what arrived, each with its own time", async () => {
    open({
      known: found({
        newMessage: arrived(AT),
        unmet: [{ code: "reply_missing", message: "The reply is missing." }],
      }),
    });

    const received = await line(RECEIVED);
    expect(received.querySelector(`time[datetime="${AT}"]`)).toBeTruthy();
    expect(received.textContent).toContain("Done");
    expect(screen.queryByText(RETURNED)).toBeNull();
    expect(screen.queryByText(SENDS)).toBeNull();
    expect(screen.queryByText("Subject")).toBeNull();

    const waiting = await line("Answer the test message");
    expect(waiting.textContent).toContain("Checking");
  });

  it("counts the way out as proved by the answer to the message", async () => {
    open({
      known: found({
        reply: arrived(AT),
        unmet: [{ code: "new_message_missing", message: "It is missing." }],
      }),
    });

    await expect(line(RETURNED)).resolves.toBeTruthy();
    expect((await line(SENDS)).textContent).toContain("Done");
    await expect(line("Write a new message")).resolves.toBeTruthy();
  });

  it("shows at its line why a message didn’t count", async () => {
    open({
      known: found({
        newMessage: { arrivedAt: null, problem: "It went elsewhere." },
        reply: { arrivedAt: null, problem: "It looked automatic." },
      }),
    });

    const answer = await line("Answer the test message");
    expect(answer.textContent).toContain("It looked automatic.");
    expect(answer.textContent).toContain("Action needed");

    const message = await line("Write a new message");
    expect(message.textContent).toContain("It went elsewhere.");
    expect(message.textContent).toContain("Action needed");
  });

  it("says when the subject came from another mailbox", async () => {
    open({ known: found({ otherSenderAt: AT }) });

    const message = await line("Write a new message");
    expect(message.textContent).toMatch(/came from another mailbox/u);
    expect(message.textContent).toContain("Action needed");
  });

  it("gives the reason of a message from the right mailbox first", async () => {
    open({
      known: found({
        newMessage: { arrivedAt: null, problem: "It went elsewhere." },
        otherSenderAt: AT,
      }),
    });

    const message = await line("Write a new message");
    expect(message.textContent).toContain("It went elsewhere.");
    expect(message.textContent).not.toMatch(/came from another mailbox/u);
  });

  it("doesn’t claim that a message without an answer left", async () => {
    open({ known: found({ mail: "unknown" }) });

    const sending = await line(`Asym sends a test message to ${HIDDEN_HOME}`);
    expect(sending.textContent).toMatch(/isn’t clear whether/u);
    await expect(line("Answer the test message")).resolves.toBeTruthy();
  });

  it.each([
    ["returned", "The mailbox didn’t accept the email."],
    ["not_sent", "It took too long to send."],
  ] as const)(
    "asks for no answer to a message that was %s",
    async (mail, reason) => {
      open({ known: found({ mail, reason }) });

      await heading("The test message didn’t arrive");
      expect(screen.getByText(new RegExp(reason, "u"))).toBeTruthy();
      expect(screen.queryByText("Answer the test message")).toBeNull();
      expect(screen.queryByText("Write a new message")).toBeNull();
      await expect(button(NEW_TEST)).resolves.toBeTruthy();
    },
  );

  it("keeps what is proved when the message came back later", async () => {
    open({
      known: complete({ mail: "returned", reason: "It came back." }),
    });

    await expect(heading(ARRIVED)).resolves.toBeTruthy();
    await expect(line(SENDS)).resolves.toBeTruthy();
    expect(screen.queryByText(/It came back/)).toBeNull();
  });

  it.each(["setup_changed", "connection_changed", "expired"] as const)(
    "asks for no more messages when it can’t pass any more: %s",
    async (code) => {
      open({
        known: found({
          newMessage: arrived(AT),
          unmet: [
            { code, message: "Start a new test." },
            { code: "reply_missing", message: "The reply is missing." },
          ],
        }),
      });

      await heading("This test can’t pass any more");
      expect(screen.getByText("Start a new test.")).toBeTruthy();
      await expect(line(RECEIVED)).resolves.toBeTruthy();
      expect(screen.queryByText("Answer the test message")).toBeNull();
      expect(screen.queryByText(/It runs until/)).toBeNull();
      await expect(button(NEW_TEST)).resolves.toBeTruthy();
    },
  );

  it("leads to the connection also when it is over, because a new one needs it", async () => {
    const { shown } = open({
      known: found({
        unmet: [
          { code: "expired", message: "This test ran out." },
          { code: "receiving_not_ready", message: "Asym can’t receive now." },
        ],
      }),
    });

    await heading("This test can’t pass any more");
    expect(screen.getByText("Asym can’t receive now.")).toBeTruthy();
    await press("Look at the connection");
    await waitFor(() => expect(shown.at(-1)).toContain("step=connection"));
  });

  it("leads to the connection when Asym can’t receive the messages now", async () => {
    const { shown } = open({
      known: found({
        unmet: [
          { code: "receiving_not_ready", message: "Asym can’t receive now." },
          { code: "reply_missing", message: "The reply is missing." },
        ],
      }),
    });

    await heading(RUNNING);
    expect(screen.getByText("Asym can’t receive now.")).toBeTruthy();
    await expect(line("Answer the test message")).resolves.toBeTruthy();
    await press("Look at the connection");
    await waitFor(() => expect(shown.at(-1)).toContain("step=connection"));
  });
});

describe("accepting the test", () => {
  it("needs a person who reads the mail, and doesn’t choose one", async () => {
    const { sent } = open({ known: complete() });
    await heading(ARRIVED);
    const who = await screen.findByRole("combobox", { name: WHO });
    expect(who.textContent).toContain("Choose a person");
    await press("Accept the test");

    expect(sent).toStrictEqual([]);
    expect(who.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(who);
  });

  it("names the person, then shows that the test passed", async () => {
    const { reads, sent } = open({
      known: complete(),
      writes: [answers({ outcome: "accepted" })],
    });

    await choosePerson(/^Bo/u);
    reads[DESTINATIONS] = complete({
      state: "accepted",
      acceptedAt: LATER,
      monitoredBy: BO,
    });
    reads[DETAILS] = answers(testing({ route: passed }));
    await press("Accept the test");

    const next = await heading(PASSED);
    expect(document.activeElement).toBe(next);
    expect(sent).toStrictEqual([
      { path: ACCEPT, body: { requestId: anyText, monitoredBy: BO } },
    ]);
  });

  it("offers everybody on the staff, also people who don’t answer mail", async () => {
    open({ known: complete() });
    fireEvent.click(await screen.findByRole("combobox", { name: WHO }));

    const names = (await screen.findAllByRole("option")).map(
      ({ textContent }) => textContent,
    );

    expect(names).toStrictEqual(["Ana (ana@church.example)", "Bo"]);
  });

  it("shows at the field that this person can’t read the mail", async () => {
    open({
      known: complete(),
      writes: [
        answers({
          outcome: "unmet",
          unmet: [{ code: "monitor_missing", message: "Choose a person." }],
        }),
      ],
    });

    await choosePerson(/^Bo/u);
    await press("Accept the test");
    await screen.findByText("Choose a person.", { selector: "form [id]" });

    const said = () =>
      screen.queryAllByText("Choose a person.", { selector: "form *" });

    const who = screen.getByRole("combobox", { name: WHO });
    expect(who.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(who);
    expect(said()).toHaveLength(1);

    await choosePerson(/^Ana/u);
    expect(said()).toHaveLength(0);
  });

  it("shows what changed when it can’t be accepted any more", async () => {
    const { reads } = open({
      known: complete(),
      writes: [
        answers({
          outcome: "unmet",
          unmet: [{ code: "setup_changed", message: "The setup changed." }],
        }),
      ],
    });

    await choosePerson(/^Bo/u);
    reads[DESTINATIONS] = complete({
      unmet: [{ code: "setup_changed", message: "The setup changed." }],
    });
    await press("Accept the test");

    await expect(
      heading("This test can’t pass any more"),
    ).resolves.toBeTruthy();
    expect(screen.getByText("The setup changed.")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: WHO })).toBeNull();
  });

  it.each([
    [
      {
        outcome: "unmet",
        unmet: [{ code: "receiving_not_ready", message: "Not ready now." }],
      },
      "Not ready now.",
    ],
    [{ outcome: "ended" }, "This test has ended. Reload the page to go on."],
  ])(
    "never drops a refusal that the next read doesn’t show: %j",
    async (answer, words) => {
      open({ known: complete(), writes: [answers(answer)] });
      await choosePerson(/^Bo/u);
      await press("Accept the test");

      await expect(
        screen.findByText(words, { selector: "form p" }),
      ).resolves.toBeTruthy();
    },
  );

  it("starts from the beginning when the test ended meanwhile", async () => {
    const { reads } = open({
      known: complete(),
      writes: [answers({ outcome: "ended" })],
    });

    await choosePerson(/^Bo/u);
    reads[DESTINATIONS] = found({ state: "expired" });
    reads[DETAILS] = answers(
      testing({ route: proof({ state: "expired", reason: "check_expired" }) }),
    );
    await press("Accept the test");

    const next = await heading(TITLE);
    expect(document.activeElement).toBe(next);
    expect(screen.getByText(/The last test ran out/)).toBeTruthy();
  });

  it("doesn’t show the answer about an ended test at the next one", async () => {
    const { client, reads } = open({
      known: complete(),
      writes: [answers({ outcome: "ended" })],
    });

    await choosePerson(/^Bo/u);
    reads[DESTINATIONS] = found({ state: "expired" });
    await press("Accept the test");
    await heading(TITLE);

    reads[DESTINATIONS] = complete({ id: NEXT_TEST_ID });
    await client.invalidateQueries();
    await heading(ARRIVED);
    await expect(
      screen.findByRole("combobox", { name: WHO }),
    ).resolves.toBeTruthy();
    expect(
      screen.queryByText(/This test has ended/, { selector: "p" }),
    ).toBeNull();
  });

  it("keeps the request when its answer was lost", async () => {
    const { sent } = open({
      known: complete(),
      writes: [lost, answers({ outcome: "accepted" })],
    });

    await choosePerson(/^Bo/u);
    await press("Accept the test");
    await screen.findByText("Your change isn’t confirmed");

    await choosePerson(/^Ana/u);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    const who = await screen.findByRole("combobox", { name: WHO });
    expect(who.textContent).toMatch(/^Bo/u);
    await press("Send again");

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(1)).toStrictEqual(sent.at(0));
  });

  it("counts as accepted once that is stored", async () => {
    const { reads, writes } = open({ known: complete() });

    writes.push(async () => {
      reads[DESTINATIONS] = complete({ state: "accepted", monitoredBy: BO });
      reads[DETAILS] = answers(testing({ route: passed }));

      return await lost();
    });

    await choosePerson(/^Bo/u);
    await press("Accept the test");
    await expect(heading(PASSED)).resolves.toBeTruthy();
  });

  it("asks for the password and keeps the person", async () => {
    const { sent } = open({
      known: complete(),
      writes: [
        refuses(403, {
          code: "FRESH_PROOF_REQUIRED",
          error: "Confirm your identity to continue.",
        }),
        answers({ outcome: "accepted" }),
      ],
    });

    await choosePerson(/^Bo/u);
    await press("Accept the test");
    await screen.findByText(PASSWORD);
    await press("Accept the test");

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(1)).toStrictEqual(sent.at(0));
  });

  it("offers a retry when the staff can’t be loaded", async () => {
    const { reads } = open({ known: complete(), reads: { [COVER]: lost } });
    const again = await button("Try again");
    expect(screen.queryByRole("combobox", { name: WHO })).toBeNull();

    reads[COVER] = answers(cover());
    fireEvent.click(again);
    await expect(
      screen.findByRole("combobox", { name: WHO }),
    ).resolves.toBeTruthy();
  });
});

describe("a new test instead of the running one", () => {
  it("replaces it only after another click, under its own name", async () => {
    const { reads, sent } = open({
      writes: [answers({ outcome: "started", checkId: TEST_ID })],
    });

    await press(NEW_TEST);
    const start = await heading(TITLE);
    expect(document.activeElement).toBe(start);
    expect(
      screen.getByText("A new test replaces the one that is running now."),
    ).toBeTruthy();
    expect(sent).toStrictEqual([]);

    reads[DESTINATIONS] = found({ id: NEXT_TEST_ID });
    await press("Send the test message");
    const next = await heading(RUNNING);
    expect(document.activeElement).toBe(next);
    expect(sent.at(0)?.body.requestId).not.toBe(TEST_ID);
  });

  it("doesn’t speak of a running test when that one has failed", async () => {
    open({ known: found({ mail: "returned", reason: "It came back." }) });
    await press(NEW_TEST);
    await heading(TITLE);
    expect(screen.queryByText(/that is running now/)).toBeNull();
    await expect(button("Send the test message")).resolves.toBeTruthy();
  });

  it("goes back to the running one", async () => {
    open();
    await press(NEW_TEST);
    await press("Back to the last test");

    const running = await heading(RUNNING);
    expect(document.activeElement).toBe(running);
  });

  it("stays at the start while its own message isn’t written", async () => {
    const { reads, sent, writes } = open({
      stored: testing({ route: passed }),
    });

    writes.push(
      async () => {
        reads[DESTINATIONS] = found({
          id: String(sent.at(0)?.body.requestId),
          state: "not_written",
          mail: "starting",
        });

        return await refuses(503, { code: "unconfirmed", error: "Unknown." })();
      },
      answers({ outcome: "started", checkId: NEXT_TEST_ID }),
    );

    await press(NEW_TEST);
    await press("Send the test message");
    await expect(
      screen.findByText(/Asym hasn’t written the last test message yet/),
    ).resolves.toBeTruthy();
    expect(screen.queryByText("Your change isn’t confirmed")).toBeNull();
    expect(screen.queryByText(PASSED)).toBeNull();

    await press("Send the test message");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(1)).toStrictEqual(sent.at(0));
  });
});

test("says that a test ran out, although only the test was read again", async () => {
  const { client, reads } = open();
  await heading(RUNNING);

  reads[DESTINATIONS] = found({ state: "expired" });
  await client.invalidateQueries({
    queryKey: keys.replyDestinations(SETUP_ID),
  });

  await heading(TITLE);
  expect(
    screen.getByText("The last test ran out before everything had arrived."),
  ).toBeTruthy();
});

test("forgets why a test couldn’t start once a newer one has run", async () => {
  const { client, reads } = open({
    known: found({ state: "expired" }),
    writes: [
      answers({
        outcome: "refused",
        reason: "still_sending",
        message: "The last message is still on its way.",
      }),
    ],
  });

  await press("Send the test message");
  await screen.findByText("The last message is still on its way.", {
    selector: "p",
  });

  reads[DESTINATIONS] = found({ id: NEXT_TEST_ID });
  await client.invalidateQueries();
  await heading(RUNNING);

  reads[DESTINATIONS] = found({ id: NEXT_TEST_ID, state: "expired" });
  await client.invalidateQueries();
  await heading(TITLE);
  expect(
    screen.queryByText("The last message is still on its way.", {
      selector: "p",
    }),
  ).toBeNull();
});

describe("a test that passed", () => {
  const accepted = complete({
    state: "accepted",
    acceptedAt: LATER,
    monitoredBy: BO,
  });

  const stored = testing({ route: passed });

  it("shows what it proved, until when it counts and who reads the mail", async () => {
    const { container, shown } = open({ known: accepted, stored });
    await heading(PASSED);

    expect((await line(RECEIVED)).querySelector("time")?.dateTime).toBe(AT);
    expect((await line(RETURNED)).querySelector("time")?.dateTime).toBe(LATER);
    await expect(line(SENDS)).resolves.toBeTruthy();
    await expect(
      screen.findByText("Bo reads what arrives here."),
    ).resolves.toBeTruthy();
    expect(
      container.querySelector('time[datetime="2027-01-05T09:30:00.000Z"]'),
    ).toBeTruthy();

    expect(screen.queryByText(/You don’t have to repeat it/)).toBeNull();

    await press("Continue");
    await waitFor(() => expect(shown.at(-1)).toContain("step=review"));
  });

  it("still counts while a new one is prepared and running", async () => {
    const { reads } = open({
      known: accepted,
      stored,
      writes: [answers({ outcome: "started", checkId: TEST_ID })],
    });

    await press("Test again");
    await heading(TITLE);
    expect(
      screen.getByText(
        "The test that passed counts until a new one has passed too.",
      ),
    ).toBeTruthy();

    reads[DESTINATIONS] = found({ id: NEXT_TEST_ID });
    await press("Send the test message");
    await heading(RUNNING);
    expect(
      screen.getByText(
        "The test that passed counts until a new one has passed too.",
      ),
    ).toBeTruthy();
    await expect(button("Continue")).resolves.toBeTruthy();

    await press(NEW_TEST);
    await heading(TITLE);
    expect(
      screen.getByText(
        "The test that passed counts until a new one has passed too.",
      ),
    ).toBeTruthy();
  });

  it("goes back from a new one that wasn’t sent", async () => {
    open({ known: accepted, stored });
    await press("Test again");
    await press("Back to the last test");
    await expect(heading(PASSED)).resolves.toBeTruthy();
  });

  it("says when a newer one ran out", async () => {
    open({ known: found({ state: "expired" }), stored });

    await heading(PASSED);
    expect(
      screen.getByText(
        "A newer test ran out before everything had arrived. The one that passed is still valid.",
      ),
    ).toBeTruthy();
  });

  it("says when the person who reads the mail has left", async () => {
    open({
      known: accepted,
      reads: { [COVER]: answers(cover({ staff: [] })) },
      stored,
    });

    await heading(PASSED);
    await expect(
      screen.findByText(/isn’t on your staff any more/),
    ).resolves.toBeTruthy();
  });

  it("is shown without a new test to people without the right", async () => {
    open({ known: refuses(403, { error: "Not permitted." }), stored });

    await heading(PASSED);
    await expect(line(RECEIVED)).resolves.toBeTruthy();
    await expect(button("Continue")).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: "Test again" })).toBeNull();
    expect(screen.queryByText(/reads what arrives here/)).toBeNull();
  });
});
