// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it } from "vitest";
import {
  destination,
  elsewhere,
  emailReplyComposer,
  NOW,
  openEditor,
  press,
  readAgain,
  readyReview,
  refusal,
  replyDesk,
  target,
  wordsOf,
  write,
} from "../composer-email-reply-harness";
import type { OpenDesk, ReplyServer } from "../composer-email-reply-harness";

const moved = {
  ...destination,
  ...elsewhere,
  from: elsewhere.to,
  messageId: "message-2",
  messagesSeen: 2,
};

const NOT_TO_MARIA =
  "This reply now goes to office@example.test, not to maria@example.test.";

const stored = (
  change: Partial<NonNullable<OpenDesk["draft"]>> = {},
): NonNullable<OpenDesk["draft"]> => ({
  id: crypto.randomUUID(),
  revision: 3,
  answersMessageId: "message-1",
  messagesSeen: 1,
  to: target.to,
  body: wordsOf("Private words for Maria."),
  withSignature: true,
  updatedAt: NOW,
  ...change,
});

function somebodyElseWrote(server: ReplyServer) {
  server.desk = {
    enabled: true,
    draft: server.desk.enabled ? server.desk.draft : null,
    target: { ...moved, problem: null },
  };
  server.review = { ...readyReview, target: moved };
}

async function checkThenSend(server: ReplyServer) {
  await press("Send reply");

  const dialog = within(
    await screen.findByRole("dialog", { name: "Check your reply" }),
  );

  expect(server.sends).toEqual([]);
  expect(dialog.getByText(elsewhere.to)).toBeTruthy();
  expect(
    dialog.getByText("This email is not the one you saw before"),
  ).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Send reply" }));
  await waitFor(() => {
    expect(server.sends).toHaveLength(1);
  });
  expect(server.sends[0]).toMatchObject({ to: elsewhere.to });
}

describe("a Support reply whose recipient changes", () => {
  emailReplyComposer();

  it("names both addresses and is checked before it goes to somebody else", async () => {
    const { server } = replyDesk();
    await write("Private words for Maria.");
    somebodyElseWrote(server);
    await readAgain();
    await screen.findByText("There is a newer message");
    expect(screen.getByText(NOT_TO_MARIA)).toBeTruthy();

    await press("Continue with this reply");
    await waitFor(() => {
      expect(screen.queryByText("There is a newer message")).toBeNull();
    });
    expect(screen.getByText(NOT_TO_MARIA)).toBeTruthy();

    await checkThenSend(server);
    expect(server.saves).toMatchObject([
      { answersMessageId: "message-2", to: target.to },
    ]);
  });

  it("goes straight to the same person, however their address is written", async () => {
    const { server } = replyDesk();
    await write("About your first message.");

    const same = { ...moved, to: "Maria@Example.test" };

    server.desk = {
      enabled: true,
      draft: null,
      target: { ...same, problem: null },
    };
    server.review = { ...readyReview, target: same };
    await readAgain();
    await press("Continue with this reply");
    expect(screen.queryByText(/This reply now goes to/u)).toBeNull();
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toMatchObject([{ to: target.to }]);
    });
  });

  it.each([
    ["with the address it was written to", target.to, NOT_TO_MARIA],
    [
      "without any address",
      null,
      "This reply now goes to office@example.test. When you wrote it, there was no address yet.",
    ],
  ])(
    "is checked when a stored draft %s is opened after a newer message",
    async (_how, to, notice) => {
      const { server } = replyDesk({ draft: stored({ to }) });
      somebodyElseWrote(server);
      await openEditor();
      await readAgain();
      await screen.findByText("There is a newer message");
      expect(screen.getByText(notice)).toBeTruthy();
      await press("Continue with this reply");
      await checkThenSend(server);
    },
  );

  it("is still checked after it was kept as a draft and opened again", async () => {
    const { server } = replyDesk({
      draft: stored({ answersMessageId: "message-2", messagesSeen: 2 }),
      target: { ...moved, problem: null },
    });

    server.review = { ...readyReview, target: moved };
    await openEditor();
    expect(screen.queryByText("There is a newer message")).toBeNull();
    expect(screen.getByText(NOT_TO_MARIA)).toBeTruthy();
    await checkThenSend(server);
  });

  it("stores the address the person saw, not the one that took its place", async () => {
    const { server } = replyDesk();
    await write("Private words for Maria.");
    somebodyElseWrote(server);
    await readAgain();
    await press("Continue with this reply");
    await press("Save draft");
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        "Draft saved. Only you can see it.",
      );
    });
    expect(server.saves).toMatchObject([
      { answersMessageId: "message-2", to: target.to },
    ]);
    await checkThenSend(server);
  });

  it("is checked when another window went on with it", async () => {
    const { server } = replyDesk();
    server.saveAnswers = [
      () => refusal("draft_changed", "This draft was changed elsewhere."),
    ];
    await write("My older words.");
    await press("Save draft");
    await screen.findByText("This draft was changed elsewhere.");
    somebodyElseWrote(server);

    if (server.desk.enabled) {
      server.desk.draft = stored({
        answersMessageId: "message-2",
        messagesSeen: 2,
      });
    }

    await press("Load what is stored");
    await expect(screen.findByText(NOT_TO_MARIA)).resolves.toBeTruthy();
    await checkThenSend(server);
  });

  it("is checked when a send was refused because somebody else wrote", async () => {
    const { server } = replyDesk();
    await write("Private words for Maria.");
    server.sendAnswers = [
      () => {
        somebodyElseWrote(server);

        return refusal("newer_message", "There is a newer message.");
      },
    ];
    await press("Send reply");
    await screen.findByText("There is a newer message");
    expect(server.sends).toMatchObject([{ to: target.to }]);
    server.sends.length = 0;
    await press("Continue with this reply");
    await checkThenSend(server);
  });

  it("is checked again when the person looked at it and went back to writing", async () => {
    const { server } = replyDesk();
    await write("Private words for Maria.");
    somebodyElseWrote(server);
    await readAgain();
    await press("Continue with this reply");
    await press("Preview");

    const dialog = within(
      await screen.findByRole("dialog", { name: "Preview of your reply" }),
    );

    fireEvent.click(dialog.getByRole("button", { name: "Back to writing" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await checkThenSend(server);
  });
});
