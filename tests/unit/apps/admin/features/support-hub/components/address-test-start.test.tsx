// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, test } from "vitest";

import {
  capturing,
  CHECK_ID,
  destinations,
  details,
  domain,
  HIDDEN_HOME,
  HOME,
  mailboxCheck,
  proof,
  proved,
  PUBLIC,
  routeTest,
  SETUP_ID,
  TEST_ID,
  testMailbox,
} from "../address-fixture";
import type { OpenDetails } from "../address-fixture";
import { answers, conflict, lost, refuses } from "../address-page";
import type { Answer } from "../address-page";
import { DESTINATIONS, DETAILS, openSetupPage, REPLIES } from "../setup-page";

const anyText: unknown = expect.any(String);

const START = `${REPLIES}/route-checks`;
const CODES = `${REPLIES}/mailbox-checks`;
const TITLE = `Test ${PUBLIC}`;
const RUNNING = "The test is running";
const SEND = "Send the test message";
const SEND_CODE = "Send a code to this mailbox";
const OTHER = "Another mailbox";
const MAILBOX = "Mailbox outside Asym";
const CODE = "Code from the message";
const PASSWORD = "Enter your password, then press the button again.";

const OTHER_MAILBOX_ID = "00000000-0000-4000-8000-00000000d002";
const THIRD_MAILBOX_ID = "00000000-0000-4000-8000-00000000d003";

afterEach(cleanup);

const toTest = (change: Partial<OpenDetails> = {}) =>
  details({
    setup: capturing(),
    obstacle: null,
    mailbox: proved(),
    route: proof(),
    ...change,
  });

const found = (change: Parameters<typeof destinations>[0] = {}) =>
  answers(destinations({ mailboxes: [testMailbox()], ...change }));

const open = ({
  known = found(),
  stored = toTest(),
  writes,
}: { known?: Answer; stored?: OpenDetails; writes?: Answer[] } = {}) =>
  openSetupPage(stored, { reads: { [DESTINATIONS]: known }, writes });

const heading = async (name: string) =>
  await screen.findByRole("heading", { level: 3, name });

const button = async (name: string) =>
  await screen.findByRole("button", { name });

async function press(name: string) {
  const pressed = await button(name);
  pressed.focus();
  fireEvent.click(pressed);
}

const mailboxField = async () =>
  await screen.findByRole<HTMLInputElement>("textbox", { name: MAILBOX });

async function type(mailbox: string) {
  fireEvent.change(await mailboxField(), { target: { value: mailbox } });
}

const started = answers({ outcome: "started", checkId: TEST_ID });

const twoMailboxes = [
  testMailbox(),
  testMailbox({ id: OTHER_MAILBOX_ID, label: "Phone" }),
];

const needsPassword = refuses(403, {
  code: "FRESH_PROOF_REQUIRED",
  error: "Confirm your identity to continue.",
});

describe("starting the test", () => {
  it("says what happens and sends nothing before the click", async () => {
    const { reads, sent } = open({ writes: [started] });
    await heading(TITLE);
    const known = await screen.findByRole("radio", { name: HIDDEN_HOME });
    expect(known.getAttribute("aria-checked")).toBe("true");

    expect(screen.queryByText(/last test/iu, { selector: "p" })).toBeNull();

    const steps = screen
      .getAllByRole("listitem")
      .map(({ textContent }) => textContent)
      .filter((words) => /test message|answer|new message/iu.test(words ?? ""));

    expect(steps).toHaveLength(3);
    expect(sent).toStrictEqual([]);

    reads[DESTINATIONS] = found({ route: routeTest() });
    await press(SEND);

    const next = await heading(RUNNING);
    expect(document.activeElement).toBe(next);
    expect(sent).toStrictEqual([
      {
        path: START,
        body: {
          requestId: anyText,
          setupId: SETUP_ID,
          generation: 2,
          testMailboxId: testMailbox().id,
        },
      },
    ]);
  });

  it.each([
    [
      {
        outcome: "refused",
        reason: "still_sending",
        message: "The last test message is still on its way.",
      },
      "The last test message is still on its way.",
    ],
    [
      { outcome: "wait", until: null },
      "You can’t send a test message right now. Try again later.",
    ],
  ])("shows why nothing was sent: %j", async (answer, words) => {
    open({ writes: [answers(answer)] });
    await press(SEND);

    await expect(screen.findByText(words)).resolves.toBeTruthy();
    await expect(button(SEND)).resolves.toBeTruthy();
  });

  it("says from when a new message can be sent", async () => {
    const until = "2026-12-29T10:01:00.000Z";

    const { container } = open({
      writes: [answers({ outcome: "wait", until })],
    });

    await press(SEND);
    await screen.findByText(/You can send a new test message from/);
    expect(container.querySelector(`time[datetime="${until}"]`)).toBeTruthy();
  });

  it("offers nothing to send while test messages can’t be sent at all", async () => {
    open({ known: found({ enabled: false }) });

    await expect(
      screen.findByText(
        "Test messages can’t be sent yet. Your setup stays saved.",
      ),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("asks for the password and keeps the request for the next press", async () => {
    const { sent } = open({ writes: [needsPassword, started] });
    await press(SEND);
    await screen.findByText(PASSWORD);
    await press(SEND);

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(1)?.body.requestId).toBe(sent.at(0)?.body.requestId);
  });
});

test("drops a refusal with the next choice", async () => {
  open({
    known: found({ mailboxes: twoMailboxes }),
    writes: [answers({ outcome: "wait", until: null })],
  });

  const refusal = () =>
    screen.queryByText(/You can’t send a test message right now/, {
      selector: "p",
    });

  await press(SEND);
  await waitFor(() => expect(refusal()).toBeTruthy());
  fireEvent.click(screen.getByRole("radio", { name: /^Phone/u }));
  expect(refusal()).toBeNull();
});

test("shows what is there after a request was refused", async () => {
  const { reads } = open({
    writes: [conflict("sender_changed", {}, "The sender has changed.")],
  });

  await button(SEND);
  reads[DESTINATIONS] = found({ route: routeTest() });
  await press(SEND);
  await expect(heading(RUNNING)).resolves.toBeTruthy();
});

describe("a request without a clear answer", () => {
  it("is sent again as it was while nobody knows more", async () => {
    const { sent } = open({
      known: found({ mailboxes: twoMailboxes }),
      writes: [lost, started],
    });

    await press(SEND);
    await screen.findByText("Your change isn’t confirmed");
    fireEvent.click(screen.getByRole("radio", { name: /^Phone/u }));
    expect(
      screen
        .getByRole("radio", { name: HIDDEN_HOME })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await press("Send again");

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(1)).toStrictEqual(sent.at(0));
  });

  it("counts as made once the test is there", async () => {
    const { reads, sent, writes } = open();

    writes.push(async () => {
      reads[DESTINATIONS] = found({
        route: routeTest({ id: String(sent.at(0)?.body.requestId) }),
      });

      return await lost();
    });

    await press(SEND);
    await expect(heading(RUNNING)).resolves.toBeTruthy();
    expect(screen.queryByText("Your change isn’t confirmed")).toBeNull();
  });

  it("isn’t taken as made because of another test", async () => {
    const { reads, writes } = open();

    writes.push(async () => {
      reads[DESTINATIONS] = found({ route: routeTest({ state: "expired" }) });

      return await lost();
    });

    await press(SEND);
    await expect(
      screen.findByText("Your change isn’t confirmed"),
    ).resolves.toBeTruthy();
  });

  const unwritten = found({
    route: routeTest({ state: "not_written", mail: "starting" }),
  });

  it("is finished later under its own name when its message was never written", async () => {
    const { sent } = open({ known: unwritten, writes: [started] });
    await screen.findByText(/Asym hasn’t written the last test message yet/);
    await press(SEND);

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent.at(0)?.body.requestId).toBe(TEST_ID);
  });

  it.each(["ended", "key_reused"])(
    "makes place for a new one after the answer %s",
    async (code) => {
      const { sent } = open({
        known: unwritten,
        writes: [conflict(code, {}, "Reload the page."), started],
      });

      await press(SEND);
      await screen.findByText(/Press the button again to start a new test/);
      await press(SEND);

      await waitFor(() => expect(sent).toHaveLength(2));
      expect(sent.at(0)?.body.requestId).toBe(TEST_ID);
      expect(sent.at(1)?.body.requestId).not.toBe(TEST_ID);
    },
  );

  it("doesn’t lend its name to a test with another mailbox", async () => {
    const { sent } = open({
      known: found({
        mailboxes: [testMailbox({ mailbox: "b•••@home.example" })],
        route: routeTest({ state: "not_written", mail: "starting" }),
      }),
      writes: [started],
    });

    await press(SEND);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent.at(0)?.body.requestId).not.toBe(TEST_ID);
  });
});

describe("the mailbox to test with", () => {
  it("offers every mailbox but the one that is tested", async () => {
    const sameTime = { provedAt: "2026-12-29T09:30:00+00:00" };

    open({
      known: found({
        mailboxes: [
          testMailbox(),
          testMailbox({
            id: OTHER_MAILBOX_ID,
            mailbox: "c•••@church.example",
            ...sameTime,
          }),
          testMailbox({
            id: THIRD_MAILBOX_ID,
            mailbox: "b•••@home.example",
            ...sameTime,
          }),
        ],
      }),
    });

    await screen.findByRole("radio", { name: HIDDEN_HOME });
    expect(screen.getAllByRole("radio")).toHaveLength(3);
    expect(
      screen.getByRole("radio", { name: "b•••@home.example" }),
    ).toBeTruthy();
    expect(screen.getByRole("radio", { name: OTHER })).toBeTruthy();
  });

  it("keeps a mailbox that only looks like the tested one", async () => {
    open({
      known: found({
        mailboxes: [testMailbox({ mailbox: "c•••@church.example" })],
      }),
    });

    await expect(
      screen.findByRole("radio", { name: "c•••@church.example" }),
    ).resolves.toBeTruthy();
  });

  it("sends to the chosen one, and shows its label", async () => {
    const { sent } = open({
      known: found({ mailboxes: twoMailboxes }),
      writes: [started],
    });

    fireEvent.click(await screen.findByRole("radio", { name: /^Phone/u }));
    await press(SEND);

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent.at(0)?.body.testMailboxId).toBe(OTHER_MAILBOX_ID);
  });

  it("asks to confirm one first when there is none, then chooses it", async () => {
    const { reads, sent } = open({
      known: found({ mailboxes: [] }),
      writes: [
        answers({ outcome: "started", checkId: CHECK_ID }),
        answers({ outcome: "confirmed" }),
      ],
    });

    await type(` ${HOME} `);
    expect(
      screen.getByText(
        "First confirm the mailbox that you want to use for it.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();
    reads[DESTINATIONS] = found({
      mailboxes: [],
      check: mailboxCheck({ mailbox: HOME }),
    });
    await press(SEND_CODE);

    const code = await screen.findByRole("textbox", { name: CODE });
    expect(document.activeElement).toBe(code);
    expect(sent).toStrictEqual([
      { path: CODES, body: { requestId: anyText, mailbox: HOME, label: null } },
    ]);

    fireEvent.change(code, { target: { value: "ASYM-7K2M-9QXR-4TVB-1C8D" } });
    reads[DESTINATIONS] = found();
    await press("Confirm the code");

    const send = await button(SEND);
    expect(document.activeElement).toBe(send);
    expect(
      screen
        .getByRole("radio", { name: HIDDEN_HOME })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("can be confirmed beside the known ones, and is chosen then", async () => {
    const { client, reads } = open();
    fireEvent.click(await screen.findByRole("radio", { name: OTHER }));
    await expect(mailboxField()).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();

    reads[DESTINATIONS] = found({
      mailboxes: [
        testMailbox({ id: OTHER_MAILBOX_ID, mailbox: "b•••@home.example" }),
        testMailbox(),
      ],
    });
    await client.invalidateQueries();

    const added = await screen.findByRole("radio", {
      name: "b•••@home.example",
    });

    expect(added.getAttribute("aria-checked")).toBe("true");
    await expect(button(SEND)).resolves.toBeTruthy();
  });

  it("stays chosen when it is no longer the newest", async () => {
    const { client, reads, sent } = open({ writes: [started] });
    fireEvent.click(await screen.findByRole("radio", { name: HIDDEN_HOME }));

    reads[DESTINATIONS] = found({
      mailboxes: [testMailbox({ provedAt: "2026-12-29T09:50:00.000Z" })],
    });
    await client.invalidateQueries();
    await press(SEND);

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent.at(0)?.body.testMailboxId).toBe(testMailbox().id);
  });

  it("sends nothing without an address", async () => {
    const { sent } = open({ known: found({ mailboxes: [] }) });
    const field = await mailboxField();
    await press(SEND_CODE);

    expect(sent).toStrictEqual([]);
    expect(document.activeElement).toBe(field);
    expect(screen.getByText("Enter the mailbox.")).toBeTruthy();
  });

  it("keeps a refused address at its field", async () => {
    open({
      known: found({ mailboxes: [] }),
      writes: [
        answers({
          outcome: "refused",
          reason: "invalid",
          message: "Enter one full email address.",
        }),
      ],
    });

    await type("ana");
    await press(SEND_CODE);
    await screen.findByText("Enter one full email address.");
    const field = await mailboxField();
    expect(field.value).toBe("ana");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);

    await type(HOME);
    expect(field.getAttribute("aria-invalid")).not.toBe("true");
    expect(screen.queryByText("Enter one full email address.")).toBeNull();
  });

  it("keeps the address while it isn’t clear whether the code was sent", async () => {
    const { sent } = open({
      known: found({ mailboxes: [] }),
      writes: [lost, answers({ outcome: "started", checkId: CHECK_ID })],
    });

    await type(HOME);
    await press(SEND_CODE);
    await screen.findByText("Your change isn’t confirmed");
    await expect(mailboxField()).resolves.toHaveProperty("readOnly", true);
    await press("Send again");

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(1)).toStrictEqual(sent.at(0));
  });

  it("doesn’t pull the person back to a refused address", async () => {
    const { promise, resolve } = Promise.withResolvers<undefined>();

    open({
      known: found({ mailboxes: [] }),
      writes: [
        async () => {
          await promise;

          return Response.json({
            outcome: "refused",
            reason: "invalid",
            message: "Enter one full email address.",
          });
        },
      ],
    });

    await type("ana");
    await press(SEND_CODE);
    const elsewhere = await button("Cancel setup");
    elsewhere.focus();
    resolve(undefined);

    await screen.findByText("Enter one full email address.", {
      selector: "form *",
    });
    expect(document.activeElement).toBe(elsewhere);
  });

  it("shows beside the button what isn’t about the address", async () => {
    open({
      known: found({ mailboxes: [] }),
      writes: [
        answers({
          outcome: "refused",
          reason: "sender_not_ready",
          message: "Your organization can’t send email yet.",
        }),
      ],
    });

    await type(HOME);
    await press(SEND_CODE);
    await screen.findByText("Your organization can’t send email yet.", {
      selector: "form p",
    });
    const field = await mailboxField();
    expect(field.getAttribute("aria-invalid")).not.toBe("true");
  });

  it("follows the address as the server wrote it", async () => {
    const { reads } = open({
      known: found({ mailboxes: [] }),
      writes: [answers({ outcome: "started", checkId: CHECK_ID })],
    });

    await type("ana@HOME.example");
    reads[DESTINATIONS] = found({
      mailboxes: [],
      check: mailboxCheck({ mailbox: HOME }),
    });
    await press(SEND_CODE);

    await expect(
      screen.findByRole("textbox", { name: CODE }),
    ).resolves.toBeTruthy();
  });

  it("lets the person correct the address while a code is open, and go back", async () => {
    open({
      known: found({
        mailboxes: [],
        check: mailboxCheck({ mailbox: HOME }),
      }),
    });

    await screen.findByRole("textbox", { name: CODE });
    await press("Use another mailbox");
    const field = await mailboxField();
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
    expect(screen.queryByRole("textbox", { name: CODE })).toBeNull();

    await press("Enter that code");
    await expect(
      screen.findByRole("textbox", { name: CODE }),
    ).resolves.toBeTruthy();
  });

  it("doesn’t mix it up with a code for the tested address", async () => {
    open({ known: found({ mailboxes: [], check: mailboxCheck() }) });

    const field = await mailboxField();
    expect(field.value).toBe("");
    expect(screen.queryByRole("textbox", { name: CODE })).toBeNull();
    expect(screen.queryByText(/The last code/)).toBeNull();
  });
});

describe("before the test starts", () => {
  it.each([
    ["check_expired", "The last test ran out before everything had arrived."],
    [
      "connection_changed",
      "The receiving connection changed after the last test, so it no longer counts.",
    ],
    [
      "not_used_in_time",
      "The last test passed, but the address wasn’t activated within seven days.",
    ],
    [
      "person_inactive",
      "The person who accepted the last test no longer checks reply addresses here.",
    ],
    [
      "receiving_not_ready",
      "Asym can’t receive mail at this address now, so the last test doesn’t count.",
    ],
    [
      "setup_changed",
      "The address or its inbox changed after the last test, so it no longer counts.",
    ],
  ])("says why the last one doesn’t count: %s", async (reason, words) => {
    open({
      known: found({ route: routeTest({ state: "expired" }) }),
      stored: toTest({ route: proof({ state: "expired", reason }) }),
    });

    await expect(screen.findByText(words)).resolves.toBeTruthy();
    await expect(button(SEND)).resolves.toBeTruthy();
  });

  it("doesn’t show an older test of another address as running", async () => {
    open({
      known: found({ route: routeTest({ generation: 1 }) }),
      stored: toTest({
        route: proof({ state: "expired", reason: "setup_changed" }),
      }),
    });

    await expect(heading(TITLE)).resolves.toBeTruthy();
    expect(screen.queryByText(RUNNING)).toBeNull();
  });
});

describe("a domain whose last check doesn’t count any more", () => {
  const stored = (change: Parameters<typeof domain>[0]) =>
    toTest({
      connection: {
        state: "ready",
        reason: null,
        domains: [
          domain({ name: "other.example", state: "pending" }),
          domain(change),
        ],
      },
      route: proof({ state: "expired", reason: "check_expired" }),
    });

  const openOld = (change: Parameters<typeof domain>[0], known = found()) =>
    openSetupPage(stored(change), {
      reads: { [DESTINATIONS]: known },
      search: "?step=verify",
    });

  it("is checked before a test message goes out", async () => {
    const { reads, sent, writes } = openOld({ state: "unknown" });
    await heading(TITLE);

    expect(
      screen.getByText("First make sure that this domain can receive mail."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();

    writes.push(async () => {
      reads[DETAILS] = answers(stored({}));

      return Response.json({ outcome: "checked", domain: domain() });
    });
    await press("Check in.church.example");

    await expect(button(SEND)).resolves.toBeTruthy();
    expect(document.activeElement).toBe(await heading(TITLE));
    expect(sent.map(({ path }) => path)).toStrictEqual([
      "/api/email/receiving/domains/check",
    ]);
  });

  it("doesn’t matter when it isn’t the one that gets this mail", async () => {
    openOld({ name: "in.church.example" });
    await heading(TITLE);

    expect(screen.getByRole("button", { name: SEND })).toBeTruthy();
  });

  it("doesn’t have to be checked while test messages can’t be sent", async () => {
    openOld({ state: "unknown" }, found({ enabled: false }));
    await screen.findByText(/Test messages can’t be sent yet/);

    expect(
      screen.queryByRole("button", { name: "Check in.church.example" }),
    ).toBeNull();
  });

  it("says what is wrong with it", async () => {
    openOld({ state: "failed" });
    await heading(TITLE);

    expect(
      screen.getByText(
        /^in\.church\.example: Resend couldn’t confirm its DNS records/,
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();
  });
});

test.each([
  [proof(), "No test has run yet."],
  [proof({ state: "checking" }), "A test is running."],
  [
    proof({ state: "expired", reason: "check_expired" }),
    "The last test ran out before everything had arrived.",
  ],
])(
  "tells an administrator without the right who can do this step",
  async (route, words) => {
    open({
      known: refuses(403, { error: "Not permitted." }),
      stored: toTest({ route }),
    });

    await expect(
      screen.findByText(/the right “Check reply addresses”/),
    ).resolves.toBeTruthy();
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  },
);

test("says so when tests aren’t available here, and asks for nothing", async () => {
  const { asked } = open({
    stored: toTest({ route: proof({ state: "unavailable" }) }),
  });

  await expect(heading("Not available yet")).resolves.toBeTruthy();
  expect(asked).not.toContain(DESTINATIONS);
});

test("keeps a failed read apart from a test that never ran", async () => {
  const { reads } = open({ known: lost });
  const again = await button("Try again");
  const step = screen.getByRole("region", { name: "Verify" });
  expect(within(step).queryByRole("button", { name: SEND })).toBeNull();

  reads[DESTINATIONS] = found();
  fireEvent.click(again);
  await expect(button(SEND)).resolves.toBeTruthy();
});
