// @vitest-environment jsdom
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it } from "vitest";
import {
  emailReplyComposer,
  DIGEST,
  SENT,
  NOT_CONFIRMED,
  NOW,
  target,
  wordsOf,
  refusal,
  lost,
  take,
  replyDesk,
  returnFocus,
  openEditor,
  write,
  button,
  press,
  readAgain,
  typeOver,
  readyReview,
} from "../composer-email-reply-harness";

describe("a Support reply by email", () => {
  emailReplyComposer();

  it("offers what another window stored instead of writing over it", async () => {
    const { server } = replyDesk();
    server.saveAnswers = [
      () => refusal("draft_changed", "This draft was changed elsewhere."),
    ];
    const { editor, textbox } = await write("My older words.");
    await press("Save draft");
    await screen.findByText("This draft was changed elsewhere.");
    expect(button("Send reply").hasAttribute("disabled")).toBe(true);
    expect(editor.getText()).toBe("My older words.");

    const draftId = crypto.randomUUID();
    server.desk = {
      enabled: true,
      target,
      draft: {
        id: draftId,
        revision: 7,
        answersMessageId: "message-1",
        messagesSeen: 1,
        to: target.to,
        body: wordsOf("The newer words."),
        withSignature: true,
        updatedAt: "2026-12-27T09:30:00.000Z",
      },
    };
    await press("Load what is stored");
    await waitFor(() => {
      expect(editor.getText()).toBe("The newer words.");
      expect(document.activeElement).toBe(textbox);
    });
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toEqual([
        { draftId, revision: 8, digest: DIGEST, to: target.to },
      ]);
    });
  });

  it("asks again for the same reply when the answer to a send was lost", async () => {
    const { server } = replyDesk();
    server.sendAnswers = [lost];
    const { editor } = await write("Sent once.");
    await press("Send reply");
    const retry = await screen.findByRole("button", { name: "Retry" });
    await waitFor(() => {
      expect(editor.isEditable).toBe(true);
    });
    await act(async () => {
      editor.commands.setContent("<p>Typed after it.</p>");
    });
    fireEvent.click(retry);
    await waitFor(() => {
      expect(server.sends).toHaveLength(2);
    });
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(SENT);
    });

    expect(server.sends[1]).toEqual(server.sends[0]);
    expect(server.saves).toHaveLength(1);
    expect(editor.getText()).toBe("Typed after it.");
  });

  it.each(["Send reply", "Preview"])(
    "uses the words of now when %s is tried again after a lost save",
    async (asked) => {
      const { server } = replyDesk();
      server.saveAnswers = [lost];
      server.review = { ...readyReview, hasFields: true };
      const { editor } = await write("Old words.");
      await press(asked);
      const retry = await screen.findByRole("button", { name: "Retry" });
      await waitFor(() => {
        expect(editor.isEditable).toBe(true);
      });
      await act(async () => {
        editor.commands.setContent("<p>New words.</p>");
      });
      fireEvent.click(retry);

      const dialog = await screen.findByRole("dialog");

      expect(server.saves).toMatchObject([
        { revision: 0, body: wordsOf("Old words.") },
        { revision: 0, body: wordsOf("Old words.") },
        { revision: 1, body: wordsOf("New words.") },
      ]);
      expect(server.sends).toEqual([]);
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Send reply" }),
      );
      await waitFor(() => {
        expect(server.sends).toMatchObject([{ revision: 2 }]);
      });
      expect(server.saves).toHaveLength(3);
    },
  );

  it("says that nothing left when a retry needs a conversation that was closed", async () => {
    const { leave, server } = replyDesk();
    server.saveAnswers = [lost];
    server.review = { ...readyReview, hasFields: true };
    await write("Dear {{donor.name}}");
    await press("Send reply");
    const retry = await screen.findByRole("button", { name: "Retry" });
    leave();
    fireEvent.click(retry);

    await expect(
      screen.findByText(
        "This reply is not sent. Open its conversation to check it, then send it from there.",
      ),
    ).resolves.toBeTruthy();
    expect(server.sends).toEqual([]);
  });

  it("does not bring a reply back as a draft after it was sent", async () => {
    const { promise, resolve } = Promise.withResolvers<Response>();

    const { comeBack, leave, server } = replyDesk({
      draft: {
        id: crypto.randomUUID(),
        revision: 1,
        answersMessageId: "message-1",
        messagesSeen: 1,
        to: target.to,
        body: wordsOf("Sent while away."),
        withSignature: true,
        updatedAt: "2026-12-27T09:00:00.000Z",
      },
    });

    server.sendAnswers = [() => promise];
    await openEditor();
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });
    leave();
    await act(async () => {
      resolve(take(server));
      await promise;
    });
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(SENT);
    });
    server.deskAnswers = [() => Promise.withResolvers<Response>().promise];
    comeBack();

    const { editor } = await openEditor();

    expect(editor.getText()).toBe("");
  });

  it.each([
    ["sent", "Sent"],
    ["sending", "Not confirmed yet"],
    ["failed", "Failed"],
    ["unknown", "Not known"],
  ] as const)(
    "takes a reply that is %s for sent, and shows how it stands",
    async (deliveryState, label) => {
      const { server } = replyDesk({ hasTimeline: true });
      server.sendAnswers = [() => take(server, deliveryState)];
      const { editor } = await write("One answer.");
      await press("Send reply");
      await expect(screen.findByText(label)).resolves.toBeTruthy();
      await waitFor(() => {
        expect(toast.success).toHaveBeenCalledWith(SENT);
      });

      expect(editor.getText()).toBe("");
      await typeOver(editor, "The next one.");
      await press("Save draft");
      await waitFor(() => {
        expect(server.saves).toHaveLength(2);
      });
      expect(server.saves[1]).toMatchObject({ revision: 0, messagesSeen: 2 });
      expect(server.saves[1]?.draftId).not.toBe(server.saves[0]?.draftId);
      expect(server.sends).toHaveLength(1);
    },
  );

  describe("whose answer was lost after it was taken", () => {
    async function loseTheAnswer() {
      const { server } = replyDesk();

      server.sendAnswers = [
        () => {
          take(server);
          server.isBehind = true;

          return lost();
        },
      ];
      const { editor, textbox } = await write("Sent once.");
      await press("Send reply");
      await screen.findByText(NOT_CONFIRMED);
      await waitFor(() => {
        expect(editor.isEditable).toBe(true);
        expect(document.activeElement).toBe(textbox);
      });

      return {
        editor,
        server,
        seeTheMessage: () => {
          server.isBehind = false;

          return readAgain();
        },
      };
    }

    const settled = () =>
      waitFor(() => {
        expect(screen.queryByText(NOT_CONFIRMED)).toBeNull();
      });

    it("starts the next reply once the conversation shows it", async () => {
      const { editor, seeTheMessage, server } = await loseTheAnswer();
      expect(editor.getText()).toBe("Sent once.");
      button("Retry").focus();
      await seeTheMessage();
      await settled();
      expect(returnFocus).toHaveBeenCalledOnce();

      expect(editor.getText()).toBe("");
      expect(toast.success).toHaveBeenCalledWith(SENT);
      expect(screen.queryByText("There is a newer message")).toBeNull();
      expect(server.sends).toHaveLength(1);
    });

    it("keeps what was written since as the next reply", async () => {
      const { editor, seeTheMessage, server } = await loseTheAnswer();
      await typeOver(editor, "And one thing more.");
      await seeTheMessage();
      await settled();

      expect(editor.getText()).toBe("And one thing more.");
      expect(screen.queryByText("There is a newer message")).toBeNull();
      await press("Send reply");
      await waitFor(() => {
        expect(server.sends).toHaveLength(2);
      });
      expect(server.saves[1]).toMatchObject({
        revision: 0,
        answersMessageId: "message-1",
        messagesSeen: 2,
        body: wordsOf("And one thing more."),
      });
      expect(server.saves[1]?.draftId).not.toBe(server.saves[0]?.draftId);
    });

    it("still says that the donor wrote again meanwhile", async () => {
      const { editor, seeTheMessage, server } = await loseTheAnswer();
      await typeOver(editor, "And one thing more.");
      server.desk = {
        enabled: true,
        draft: null,
        target: { ...target, messageId: "message-2", messagesSeen: 3 },
      };
      await seeTheMessage();
      await settled();

      await expect(
        screen.findByText("There is a newer message"),
      ).resolves.toBeTruthy();
      expect(editor.getText()).toBe("And one thing more.");
      expect(button("Send reply").hasAttribute("disabled")).toBe(true);
    });

    it("keeps what was written since when the server names it first", async () => {
      const { editor, server } = await loseTheAnswer();
      await typeOver(editor, "And one thing more.");
      server.saveAnswers = [
        () => refusal("draft_sent", "This reply was already sent."),
      ];
      await press("Save draft");
      await expect(screen.findByText("Already sent")).resolves.toBeTruthy();
      expect(
        screen.queryByRole("button", { name: "Load what is stored" }),
      ).toBeNull();
      expect(editor.getText()).toBe("And one thing more.");

      await press("Save draft");
      await waitFor(() => {
        expect(server.saves).toHaveLength(3);
      });
      expect(server.saves[2]).toMatchObject({
        revision: 0,
        messagesSeen: 2,
        body: wordsOf("And one thing more."),
      });
      expect(server.saves[2]?.draftId).not.toBe(server.saves[0]?.draftId);
    });
  });

  it("keeps the words when another window sent this draft first", async () => {
    const draftId = crypto.randomUUID();

    const { server } = replyDesk({
      draft: {
        id: draftId,
        revision: 1,
        answersMessageId: "message-1",
        messagesSeen: 1,
        to: target.to,
        body: wordsOf("Sent from the other window."),
        withSignature: true,
        updatedAt: NOW,
      },
    });

    const { editor } = await write("Words that are only here.");
    server.saveAnswers = [
      () => {
        take(server, "sent", draftId);

        return refusal("draft_sent", "This reply was already sent.");
      },
    ];
    await press("Save draft");
    await press("Continue with this reply");
    expect(editor.getText()).toBe("Words that are only here.");
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });
    expect(server.saves[1]).toMatchObject({ revision: 0, messagesSeen: 2 });
    expect(server.sends[0]?.draftId).not.toBe(draftId);
  });

  it("does not guess the way out when it could not be read", async () => {
    replyDesk({ deskAnswers: [lost] });
    await screen.findByText("Reply could not be loaded");
    expect(screen.queryByRole("textbox", { name: "Reply message" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Record reply" })).toBeNull();
    fireEvent.click(button("Try again"));
    await openEditor();
    expect(button("Send reply")).toBeTruthy();
  });
});
