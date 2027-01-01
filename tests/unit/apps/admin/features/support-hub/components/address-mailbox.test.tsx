// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, test } from "vitest";

import {
  CHECK_ID,
  destinations,
  details,
  mailboxCheck,
  proof,
  PUBLIC,
} from "../address-fixture";
import type { OpenDetails } from "../address-fixture";
import { answers, conflict, lost, refuses } from "../address-page";
import type { Answer } from "../address-page";
import { DESTINATIONS, DETAILS, openSetupPage, REPLIES } from "../setup-page";

const anyText: unknown = expect.any(String);

const START = `${REPLIES}/mailbox-checks`;
const CONFIRM = `${START}/${CHECK_ID}/confirm`;
const TITLE = `Show that you can read ${PUBLIC}`;
const SEND = "Send a code to this mailbox";
const CODE = "Code from the message";
const TYPED = "ASYM-7K2M-9QXR-4TVB-1C8D";
const PASSWORD = "Enter your password, then press the button again.";

afterEach(cleanup);

const open = ({
  found = answers(destinations()),
  stored,
  writes,
}: { found?: Answer; stored?: OpenDetails; writes?: Answer[] } = {}) =>
  openSetupPage(stored, { reads: { [DESTINATIONS]: found }, writes });

const checked = (change: Parameters<typeof mailboxCheck>[0] = {}) =>
  answers(destinations({ check: mailboxCheck(change) }));

const button = async (name: string) =>
  await screen.findByRole("button", { name });

async function press(name: string) {
  const found = await button(name);
  found.focus();
  fireEvent.click(found);
}

const codeField = async () =>
  await screen.findByRole<HTMLInputElement>("textbox", { name: CODE });

async function enter(code: string) {
  fireEvent.change(await codeField(), { target: { value: code } });
  await press("Confirm the code");
}

const started = answers({ outcome: "started", checkId: CHECK_ID });

const needsPassword = refuses(403, {
  code: "FRESH_PROOF_REQUIRED",
  error: "Confirm your identity to continue.",
});

describe("asking for a code", () => {
  it("sends one only after the click, then asks for the code", async () => {
    const { reads, sent } = open({ writes: [started] });
    await screen.findByRole("heading", { level: 3, name: TITLE });
    await button(SEND);
    expect(sent).toStrictEqual([]);

    reads[DESTINATIONS] = checked();
    await press(SEND);

    const field = await codeField();
    expect(document.activeElement).toBe(field);
    expect(sent).toStrictEqual([
      {
        path: START,
        body: { requestId: anyText, mailbox: PUBLIC, label: null },
      },
    ]);
    expect(
      screen.getByText(
        new RegExp(`A message with a code went to ${PUBLIC}`, "u"),
        { selector: "p" },
      ),
    ).toBeTruthy();
  });

  it.each([
    [
      {
        outcome: "refused",
        reason: "received_here",
        message: "Mail to this address arrives in Asym.",
      },
      "Mail to this address arrives in Asym.",
    ],
    [
      { outcome: "wait", until: null },
      "You can’t ask for a code right now. Try again later.",
    ],
  ])("shows why nothing was sent: %j", async (answer, words) => {
    open({ writes: [answers(answer)] });
    await press(SEND);

    await expect(screen.findByText(words)).resolves.toBeTruthy();
    await expect(button(SEND)).resolves.toBeTruthy();
  });

  it("takes an old answer away while it asks again", async () => {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const words = "You can’t ask for a code right now. Try again later.";

    const { reads } = open({
      writes: [
        answers({ outcome: "wait", until: null }),
        async () => {
          await promise;

          return await started();
        },
      ],
    });

    await press(SEND);
    await screen.findByText(words, { selector: "p" });
    await press(SEND);
    await button("One moment…");
    expect(screen.queryByText(words, { selector: "p" })).toBeNull();

    reads[DESTINATIONS] = checked();
    resolve(undefined);
    await expect(codeField()).resolves.toBeTruthy();
  });

  it("says from when a new code can be asked for", async () => {
    const { container } = open({
      found: checked(),
      writes: [answers({ outcome: "wait", until: "2026-12-29T10:01:00.000Z" })],
    });

    await press("Send a new code");
    await screen.findByText(/You can ask for a new code from/);
    expect(
      container.querySelector('time[datetime="2026-12-29T10:01:00.000Z"]'),
    ).toBeTruthy();
  });

  it("offers no button while codes can’t be sent at all", async () => {
    open({ found: answers(destinations({ enabled: false })) });

    await expect(
      screen.findByText(/Codes can’t be sent yet/),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: SEND })).toBeNull();
  });

  it("still takes an open code while no new one can be sent", async () => {
    open({
      found: answers(destinations({ enabled: false, check: mailboxCheck() })),
    });

    await expect(codeField()).resolves.toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Send a new code" }),
    ).toBeNull();
  });

  it("shows the refusal when sending was switched off meanwhile", async () => {
    open({ writes: [conflict("sending_off", {}, "Codes can’t be sent now.")] });
    await press(SEND);

    await expect(
      screen.findByText("Codes can’t be sent now."),
    ).resolves.toBeTruthy();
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

describe("a request without a clear answer", () => {
  it("is sent again as it was while nobody knows more", async () => {
    const { sent } = open({ writes: [lost, started] });
    await press(SEND);
    await screen.findByText("Your change isn’t confirmed");
    await press("Send again");

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(1)).toStrictEqual(sent.at(0));
  });

  it("isn’t settled by a refusal that never looked at the first one", async () => {
    const { sent } = open({
      writes: [
        lost,
        conflict("sending_off", {}, "Codes can’t be sent now."),
        started,
      ],
    });

    await press(SEND);
    await screen.findByText("Your change isn’t confirmed");
    await press("Send again");
    await waitFor(() => expect(sent).toHaveLength(2));
    await press("Send again");

    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent.at(2)).toStrictEqual(sent.at(0));
  });

  it("isn’t taken as made because of another check", async () => {
    const { reads, writes } = open();

    writes.push(async () => {
      reads[DESTINATIONS] = checked({ state: "expired" });

      return await lost();
    });

    await press(SEND);
    await expect(
      screen.findByText("Your change isn’t confirmed"),
    ).resolves.toBeTruthy();
    await expect(button("Send again")).resolves.toBeTruthy();
  });

  it("counts as made once the check is there", async () => {
    const { reads, sent, writes } = open();

    writes.push(async () => {
      reads[DESTINATIONS] = checked({ id: String(sent.at(0)?.body.requestId) });

      return await lost();
    });

    await press(SEND);
    await expect(codeField()).resolves.toBeTruthy();
    expect(screen.queryByText("Your change isn’t confirmed")).toBeNull();
    await expect(button("Send a new code")).resolves.toBeTruthy();
  });

  it("is finished later under its own name when its message was never written", async () => {
    const { sent } = open({
      found: checked({
        state: "not_written",
        mail: "starting",
        expiresAt: null,
      }),
      writes: [started],
    });

    await screen.findByText(/Asym hasn’t written the message yet/);
    await press(SEND);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent.at(0)?.body.requestId).toBe(CHECK_ID);
  });

  it("makes place for a new one after it has ended", async () => {
    const { sent } = open({
      found: checked({
        state: "not_written",
        mail: "starting",
        expiresAt: null,
      }),
      writes: [conflict("ended", {}, "This request has ended."), started],
    });

    await press(SEND);
    await screen.findByText(/That request can’t be used any more/);
    await press(SEND);

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(0)?.body.requestId).toBe(CHECK_ID);
    expect(sent.at(1)?.body.requestId).not.toBe(CHECK_ID);
  });
});

describe("entering the code", () => {
  it("goes on to the next step when the code is right", async () => {
    const { reads, sent, shown } = open({
      found: checked(),
      writes: [answers({ outcome: "confirmed" })],
    });

    await codeField();
    reads[DESTINATIONS] = answers(destinations());
    reads[DETAILS] = answers(details({ obstacle: null }));
    await enter(TYPED);

    const next = await screen.findByRole("heading", {
      level: 3,
      name: "Get the forwarding address",
    });

    expect(document.activeElement).toBe(next);
    expect(sent).toStrictEqual([{ path: CONFIRM, body: { code: TYPED } }]);
    expect(shown).toStrictEqual([]);
  });

  it("sends nothing without a code", async () => {
    const { sent } = open({ found: checked() });
    const field = await codeField();
    await press("Confirm the code");

    expect(sent).toStrictEqual([]);
    expect(document.activeElement).toBe(field);
    expect(screen.getByText("Enter the code.")).toBeTruthy();
  });

  it("keeps a wrong code at its field", async () => {
    const { asked } = open({
      found: checked(),
      writes: [answers({ outcome: "wrong" })],
    });

    await enter("ASYM-0000");
    await screen.findByText(/This isn’t the code/);
    const field = await codeField();
    expect(field.value).toBe("ASYM-0000");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);
    expect(asked.filter((path) => path === DESTINATIONS)).toHaveLength(1);
  });

  it.each([
    ["ended", "This code doesn’t count any more. Ask for a new one."],
    ["other_person", "Somebody else asked for this code. Ask for your own."],
  ])("says what to do when the check %s", async (outcome, words) => {
    open({ found: checked(), writes: [answers({ outcome })] });
    await enter(TYPED);

    await expect(screen.findByText(words)).resolves.toBeTruthy();
  });

  it("asks for the password and keeps the code for the next press", async () => {
    const { sent } = open({
      found: checked(),
      writes: [needsPassword, answers({ outcome: "wrong" })],
    });

    await enter(TYPED);
    await screen.findByText(PASSWORD);
    await press("Confirm the code");

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent.at(1)).toStrictEqual(sent.at(0));
  });

  it("reads again what is stored when the answer was lost", async () => {
    const { asked } = open({ found: checked(), writes: [lost] });
    await enter(TYPED);

    await expect(
      screen.findByText(/It isn’t clear whether the code was taken/),
    ).resolves.toBeTruthy();
    await waitFor(() =>
      expect(asked.filter((path) => path === DESTINATIONS)).toHaveLength(2),
    );
  });

  it("forgets the old code when a new one was sent", async () => {
    const { reads } = open({ found: checked(), writes: [started] });
    fireEvent.change(await codeField(), { target: { value: "ASYM-7K2M" } });

    reads[DESTINATIONS] = checked({
      id: "00000000-0000-4000-8000-00000000c002",
    });
    await press("Send a new code");

    await waitFor(async () => expect((await codeField()).value).toBe(""));
    expect(document.activeElement).toBe(await button("Send a new code"));
  });
});

describe("what became of the last code", () => {
  it.each([
    ["expired", "The last code has run out."],
    [
      "replaced",
      "Somebody else asked for a newer code, so yours no longer works.",
    ],
    ["tries_used", "The last code was entered wrong too often."],
  ] as const)("offers a new one when it is %s", async (state, words) => {
    open({ found: checked({ state }) });

    await expect(screen.findByText(words)).resolves.toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    await expect(button(SEND)).resolves.toBeTruthy();
  });

  it.each([
    ["returned", "The mailbox didn’t accept the email."],
    ["not_sent", "It took too long to send."],
  ] as const)(
    "shows the reason and no code field when the message was %s",
    async (mail, reason) => {
      open({ found: checked({ mail, reason }) });

      await expect(screen.findByText(reason)).resolves.toBeTruthy();
      expect(screen.queryByRole("textbox")).toBeNull();
      await expect(button(SEND)).resolves.toBeTruthy();
    },
  );

  it("doesn’t claim that a message without an answer left", async () => {
    open({ found: checked({ mail: "unknown" }) });

    await expect(
      screen.findByText(/It isn’t clear whether the message left/),
    ).resolves.toBeTruthy();
    await expect(codeField()).resolves.toBeTruthy();
    await expect(button("Send a new code")).resolves.toBeTruthy();
  });

  it("names the other mailbox when the last code was for one", async () => {
    open({ found: checked({ mailbox: "ana@home.example" }) });

    await expect(
      screen.findByText(/The last code you asked for is for ana@home\.example/),
    ).resolves.toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    await expect(button(SEND)).resolves.toBeTruthy();
  });

  it.each([
    ["checking", null, "There is an open code for this mailbox already"],
    ["expired", "person_inactive", "no longer checks reply addresses here"],
    ["expired", "mail_returned", "came back"],
    ["expired", "check_expired", "has run out"],
    ["refused", "mail_not_sent", "didn’t leave"],
    ["unknown", "mail_unknown", "It isn’t clear"],
  ] as const)(
    "says what others know of this mailbox: %s, %s",
    async (state, reason, words) => {
      open({
        stored: details({
          mailbox: proof({ state, reason }),
          obstacle: { outcome: "mailbox_unproved", state, reason },
        }),
      });

      await expect(
        screen.findByText(new RegExp(words, "u")),
      ).resolves.toBeTruthy();
      await expect(button(SEND)).resolves.toBeTruthy();
    },
  );
});

test("tells an administrator without the right who can do this step", async () => {
  open({ found: refuses(403, { error: "Not permitted." }) });

  await expect(
    screen.findByText(/the right “Check reply addresses”/),
  ).resolves.toBeTruthy();
  expect(screen.queryByRole("button", { name: SEND })).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("keeps a failed read apart from a check that never started", async () => {
  const { reads } = open({ found: lost });
  const again = await button("Try again");
  expect(screen.queryByRole("button", { name: SEND })).toBeNull();

  reads[DESTINATIONS] = answers(destinations());
  fireEvent.click(again);
  await expect(button(SEND)).resolves.toBeTruthy();
});
