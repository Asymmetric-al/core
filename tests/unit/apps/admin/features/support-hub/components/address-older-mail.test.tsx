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

import { desk, live, review, SETUP_ID } from "../address-fixture";
import type { OpenReview } from "../address-fixture";
import { answers, conflict, lost } from "../address-page";
import type { Answer } from "../address-page";
import { inUse, openSettings, panel, press } from "../settings-page";
import { DETAILS, REVIEW } from "../setup-page";

const OLDER = "Older mail";
const NONE = "No older mail is waiting.";
const LET_IN = "Let them in";
const NOT_NOW = "Not now";

const TWELVE = "12 older messages to this address wait for a decision";

const COMING =
  "12 older messages are on their way into the inbox. That can take up to half an hour.";

const BLOCKED = "You can decide once the problem above is solved.";

const PATH = `${DETAILS}/older-mail`;

const OLDEST = "2026-12-20T08:00:00.000Z";
const UNTIL = "2026-12-29T10:00:00.123456+00:00";
const LATER = "2026-12-29T10:05:00.654321+00:00";

const PAUSED = [
  { outcome: "connection_not_ready", reason: "paused" },
] satisfies OpenReview["unmet"];

const anyText: unknown = expect.any(String);

afterEach(cleanup);

const older = (
  change: Partial<OpenReview["olderMail"]> = {},
): OpenReview["olderMail"] => ({
  count: 12,
  onItsWay: 0,
  more: false,
  oldestAt: OLDEST,
  until: UNTIL,
  ...change,
});

const nothing = older({ count: 0, oldestAt: null });

const held = (count: number): OpenReview["waiting"] => ({
  count,
  oldestAt: "2026-12-29T08:00:00.000Z",
  expiresAt: "2027-01-12T08:00:00.000Z",
});

const letIn = live({ revision: 4 });

const reviewed = (change: Partial<OpenReview> = {}) =>
  answers(review({ setup: live(), ...change }));

const open = (found: Partial<OpenReview> = {}, writes?: Answer[]) =>
  openSettings({ olderMail: older(), ...found }, { writes });

const card = async () => within(await panel(OLDER));

const question = async () => await screen.findByRole("alertdialog");

async function agree(name = LET_IN) {
  const asked = within(await question());
  fireEvent.click(asked.getByRole("button", { name }));
}

const pressIn = async (name: string) => {
  await (await card()).findByRole("button", { name });
  press(name);
};

describe("the older mail of a live address", () => {
  it("is none when nothing waits", async () => {
    open({ olderMail: nothing });

    expect((await card()).getByText(NONE)).toBeTruthy();
    expect((await card()).queryByRole("button")).toBeNull();
  });

  it("says how much waits, since when, and what letting it in does", async () => {
    const { sent } = open();
    const older12 = await card();

    expect(
      older12.getByRole("heading", { level: 3, name: TWELVE }),
    ).toBeTruthy();
    expect(
      older12.getByText(/^Asym couldn’t tell where they belong/).textContent,
    ).toContain("The oldest is from");
    expect(
      older12
        .getByText(/^Asym couldn’t tell where they belong/)
        .querySelector("time")?.dateTime,
    ).toBe(OLDEST);
    expect(
      older12.getByText(
        "If you let them in, they show up in the Care inbox with the times when they arrived. Nobody gets an automatic answer. Messages that come this way later wait for a new decision.",
      ),
    ).toBeTruthy();
    expect(older12.queryByText(NONE)).toBeNull();
    expect(sent).toStrictEqual([]);
  });

  it("goes in after one question, exactly as much as was shown", async () => {
    const { reads, sent, writes } = open();

    writes.push(async () => {
      reads[DETAILS] = answers(inUse({ setup: letIn }));
      reads[REVIEW] = reviewed({
        setup: letIn,
        olderMail: { ...nothing, onItsWay: 12 },
      });

      return Response.json(letIn);
    });
    await pressIn(LET_IN);

    const asked = await question();
    expect(within(asked).getByRole("heading").textContent).toBe(
      "Let 12 messages into the Care inbox?",
    );
    expect(asked.textContent).toContain(
      "Everyone on staff can read them there. You can’t undo this.",
    );
    expect(sent).toStrictEqual([]);

    await agree();
    await expect((await card()).findByText(COMING)).resolves.toBeTruthy();

    expect(sent).toStrictEqual([
      {
        path: PATH,
        body: {
          requestId: anyText,
          expectedRevision: 3,
          until: UNTIL,
          count: 12,
        },
      },
    ]);
    expect((await card()).queryByRole("button")).toBeNull();
    expect((await card()).queryByText(NONE)).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("heading", { level: 2, name: OLDER }),
      );
    });
  });

  it("stays out when the question is answered with no", async () => {
    const { sent } = open();
    await pressIn(LET_IN);
    await agree(NOT_NOW);

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: LET_IN }),
      );
    });
    expect(sent).toStrictEqual([]);
  });

  it("goes in as it was when the question came up", async () => {
    const { client, reads, sent } = open({}, [answers(letIn)]);
    await pressIn(LET_IN);
    const asked = await question();

    reads[REVIEW] = reviewed({
      setup: letIn,
      olderMail: older({ count: 13, until: LATER }),
    });
    await client.invalidateQueries({ queryKey: keys.addressReview(SETUP_ID) });
    await expect(
      screen.findByText(/^13 older messages to this address/),
    ).resolves.toBeTruthy();
    expect(asked.textContent).toContain("Let 12 messages");
    await agree();

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toStrictEqual({
      requestId: anyText,
      expectedRevision: 3,
      until: UNTIL,
      count: 12,
    });
  });

  it("speaks of one message as one", async () => {
    open({ olderMail: older({ count: 1 }) });

    const one = await card();
    expect(
      one.getByRole("heading", {
        level: 3,
        name: "1 older message to this address waits for a decision",
      }),
    ).toBeTruthy();
    expect(
      one.getByText(/^Asym couldn’t tell where it belongs when it arrived/),
    ).toBeTruthy();
    expect(
      one.getByText(
        "If you let it in, it shows up in the Care inbox with the time when it arrived. Nobody gets an automatic answer. Messages that come this way later wait for a new decision.",
      ),
    ).toBeTruthy();

    await pressIn("Let it in");
    const asked = await question();
    expect(within(asked).getByRole("heading").textContent).toBe(
      "Let 1 message into the Care inbox?",
    );
    expect(asked.textContent).toContain("Everyone on staff can read it there.");
    expect(
      within(asked).getByRole("button", { name: "Let it in" }),
    ).toBeTruthy();
  });

  it("claims no exact number when it couldn’t count to the end", async () => {
    open({ olderMail: older({ count: 1000, more: true }) });

    expect(
      (await card()).getByRole("heading", {
        level: 3,
        name: "At least 1,000 older messages to this address wait for a decision",
      }),
    ).toBeTruthy();

    await pressIn(LET_IN);
    const asked = await question();
    expect(within(asked).getByRole("heading").textContent).toBe(
      "Let at least 1,000 messages into the Care inbox?",
    );
    expect(asked.textContent).toContain(
      "All of them go in, also those that aren’t counted here. Everyone on staff can read them there.",
    );
  });
});

describe("older mail that can’t go in as asked", () => {
  it("is shown again when its number has changed", async () => {
    const words =
      "The older mail that waits has changed since you looked. Check it again before you let it in.";

    const { reads, sent, writes } = open();

    writes.push(async () => {
      reads[REVIEW] = reviewed({
        olderMail: older({ count: 9, until: LATER }),
      });

      return await conflict("setup_older_mail_changed", {}, words)();
    }, answers(letIn));
    await pressIn(LET_IN);
    await agree();

    const shown = await card();
    await expect(shown.findByText(words)).resolves.toBeTruthy();
    expect(shown.getByText("The mail wasn’t let in")).toBeTruthy();
    expect(
      shown.getByRole("heading", {
        name: "9 older messages to this address wait for a decision",
      }),
    ).toBeTruthy();

    await pressIn(LET_IN);
    await agree();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body).toMatchObject({ until: LATER, count: 9 });
    expect(sent[1]?.body.requestId).not.toBe(sent[0]?.body.requestId);
  });

  it("waits when somebody else changed the address", async () => {
    const newer = live({ revision: 5 });
    const { reads, sent, writes } = open();

    writes.push(
      async () => {
        reads[DETAILS] = answers(inUse({ setup: newer }));
        reads[REVIEW] = reviewed({ setup: newer, olderMail: older() });

        return await conflict("setup_changed", { current: newer })();
      },
      answers(live({ revision: 6 })),
    );
    await pressIn(LET_IN);
    await agree();

    await expect(
      (await card()).findByText(
        "Somebody else changed this address. Check it again before you let the mail in.",
      ),
    ).resolves.toBeTruthy();

    await pressIn(LET_IN);
    await agree();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body.expectedRevision).toBe(5);
  });

  it("says at once when the address doesn’t work any more", async () => {
    const answer = Promise.withResolvers<undefined>();
    const { reads, writes } = open();

    writes.push(async () => {
      reads[REVIEW] = async () => {
        await answer.promise;

        return await reviewed({ olderMail: older(), unmet: PAUSED })();
      };

      return await conflict("setup_not_ready", { unmet: PAUSED })();
    });
    await pressIn(LET_IN);
    await agree();

    await expect((await card()).findByText(BLOCKED)).resolves.toBeTruthy();
    expect((await card()).queryByRole("button")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2, name: OLDER }),
    );
    expect(
      screen.getByRole("heading", { name: "Receiving is paused" }),
    ).toBeTruthy();
    answer.resolve(undefined);
  });

  it("has no button while the address has a problem", async () => {
    open({ unmet: PAUSED });

    const blocked = await card();
    expect(blocked.getByRole("heading", { name: TWELVE })).toBeTruthy();
    expect(blocked.getByText(BLOCKED)).toBeTruthy();
    expect(blocked.queryByRole("button")).toBeNull();
    expect(blocked.queryByText(/^If you let them in/)).toBeNull();
  });
});

describe("an answer about older mail that got lost", () => {
  it("retains the approved request when its answer and the next read both fail", async () => {
    const { reads, sent, writes } = open();

    writes.push(async () => {
      reads[REVIEW] = lost;

      return await lost();
    });
    await pressIn(LET_IN);
    await agree();

    const mail = await card();
    await mail.findByText("Couldn’t load the older mail");
    reads[REVIEW] = reviewed({ olderMail: older({ until: LATER }) });
    fireEvent.click(mail.getByRole("button", { name: "Try again" }));
    await mail.findByText("Your change isn’t confirmed");
    expect(sent).toHaveLength(1);

    writes.push(answers(letIn));
    await pressIn("Send again");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toStrictEqual(sent[0]);
    expect(sent[1]?.body.until).toBe(UNTIL);
  });

  it("is asked for again with the same request, and without the question", async () => {
    const { sent, writes } = open({}, [lost]);
    await pressIn(LET_IN);
    await agree();

    const again = await (
      await card()
    ).findByRole("button", { name: "Send again" });

    expect(
      (await card()).getByText("Your change isn’t confirmed"),
    ).toBeTruthy();

    writes.push(answers(letIn));
    again.focus();
    fireEvent.click(again);
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toStrictEqual(sent[0]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await expect(
      (await card()).findByRole("button", { name: LET_IN }),
    ).resolves.toBeTruthy();
  });

  it("needs nothing more when the page shows that it was done", async () => {
    const { client, reads, sent, writes } = open();

    writes.push(async () => {
      reads[DETAILS] = answers(inUse({ setup: letIn }));
      reads[REVIEW] = reviewed({
        setup: letIn,
        olderMail: { ...nothing, onItsWay: 12 },
      });

      return await lost();
    });
    await pressIn(LET_IN);
    await agree();

    await expect((await card()).findByText(COMING)).resolves.toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send again" })).toBeNull();
    expect(screen.queryByText("Your change isn’t confirmed")).toBeNull();

    reads[REVIEW] = reviewed({
      setup: letIn,
      olderMail: older({ until: LATER, count: 1 }),
    });
    await client.invalidateQueries({ queryKey: keys.addressReview(SETUP_ID) });
    await pressIn("Let it in");
    expect((await question()).textContent).toContain("Let 1 message");
    expect(sent).toHaveLength(1);
  });
});

describe("older mail that is on its way", () => {
  it.each([
    [
      "held during the setup",
      { waiting: held(3), olderMail: nothing },
      "3 messages from the time of the setup are on their way into the inbox. That can take up to half an hour. They keep the times when they arrived.",
    ],
    [
      "let in, one message",
      { olderMail: { ...nothing, onItsWay: 1 } },
      "1 older message is on its way into the inbox. That can take up to half an hour.",
    ],
    [
      "let in, more than were counted",
      { olderMail: { ...nothing, onItsWay: 1000, more: true } },
      "At least 1,000 older messages are on their way into the inbox. That can take up to half an hour.",
    ],
  ] as const)("is named: %s", async (_what, found, words) => {
    open(found);

    expect((await card()).getByText(words)).toBeTruthy();
    expect((await card()).queryByText(NONE)).toBeNull();
    expect((await card()).queryByRole("button")).toBeNull();
  });

  it("stands beside what still waits", async () => {
    open({ waiting: held(1), olderMail: older({ onItsWay: 2 }) });

    const all = await card();
    expect(
      all.getByText(/^1 message from the time of the setup is on its way/),
    ).toBeTruthy();
    expect(all.getByText(/^2 older messages are on their way/)).toBeTruthy();
    expect(all.getByRole("heading", { name: TWELVE })).toBeTruthy();
  });
});

describe("older mail when something else is wrong", () => {
  it("can be let in while no new address can be set up", async () => {
    const { sent } = openSettings(
      { olderMail: older() },
      { known: desk({ canStart: false }), writes: [answers(letIn)] },
    );

    await pressIn(LET_IN);
    await agree();
    await waitFor(() => expect(sent).toHaveLength(1));
  });

  it("isn’t taken for none when it can’t be read again", async () => {
    const { client, reads } = open({ olderMail: nothing });
    await card();
    expect((await card()).getByText(NONE)).toBeTruthy();

    reads[REVIEW] = lost;
    await client.invalidateQueries({ queryKey: keys.addressReview(SETUP_ID) });

    await expect(
      (await card()).findByText("Couldn’t load the older mail"),
    ).resolves.toBeTruthy();
    expect((await card()).queryByText(NONE)).toBeNull();

    reads[REVIEW] = reviewed({ olderMail: older() });
    const again = (await card()).getByRole("button", { name: "Try again" });
    again.focus();
    fireEvent.click(again);

    await expect(
      (await card()).findByRole("heading", { name: TWELVE }),
    ).resolves.toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { level: 2, name: OLDER }),
    );
  });
});
