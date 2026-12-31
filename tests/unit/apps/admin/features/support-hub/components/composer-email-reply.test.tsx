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

import { SUPPORT_AGENT_SETUP_MESSAGE } from "../../../../../../../apps/admin/features/support-hub/lib/agent-setup";
import {
  emailReplyComposer,
  conversation,
  DIGEST,
  FINGERPRINT,
  SENT,
  target,
  elsewhere,
  readyReview,
  GREETING,
  wordsOf,
  refusal,
  lost,
  AGENT,
  replyDesk,
  openEditor,
  write,
  button,
  press,
  readAgain,
  destination,
} from "../composer-email-reply-harness";

describe("a Support reply by email", () => {
  emailReplyComposer();

  it("says who gets it, who sends it and that others are left out", async () => {
    replyDesk({
      target: { ...target, to: "office@example.test", others: 2 },
    });
    await openEditor();

    expect(screen.getByText("office@example.test")).toBeTruthy();
    expect(screen.getByText("Mission Help <help@mission.test>")).toBeTruthy();
    expect(screen.getByText("Re: Receipt help")).toBeTruthy();
    expect(
      screen.getByText(
        /wrote from maria@example\.test and asks for answers at office@example\.test/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(/2 other people were on this message/),
    ).toBeTruthy();
    expect(screen.queryByText(/not sent by email/)).toBeNull();
    expect(screen.queryByRole("button", { name: /attach/i })).toBeNull();
  });

  it("tells assistive technology that the message is required", async () => {
    replyDesk();
    const { textbox } = await openEditor();

    expect(textbox.getAttribute("aria-required")).toBe("true");
  });

  it("stores the words, then sends exactly what was stored, once", async () => {
    const { server } = replyDesk();
    const { editor } = await write("Your receipt is on its way.");
    await press("Send reply");

    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(SENT);
    });

    expect(server.saves).toEqual([
      {
        draftId: server.sends[0]?.draftId,
        revision: 0,
        answersMessageId: "message-1",
        messagesSeen: 1,
        fingerprint: FINGERPRINT,
        to: target.to,
        body: wordsOf("Your receipt is on its way."),
        withSignature: true,
      },
    ]);
    expect(server.sends).toEqual([
      {
        draftId: server.saves[0]?.draftId,
        revision: 1,
        digest: DIGEST,
        to: target.to,
      },
    ]);
    expect(editor.getText()).toBe("");
    expect(button("Send reply").hasAttribute("disabled")).toBe(true);
  });

  it("starts a new draft for the next reply", async () => {
    const { server } = replyDesk();
    await write("First answer.");
    await press("Send reply");
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(SENT);
    });
    await write("Second answer.");
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toHaveLength(2);
    });

    expect(server.saves[1]?.revision).toBe(0);
    expect(server.saves[1]?.draftId).not.toBe(server.saves[0]?.draftId);
  });

  it("opens the person's own stored draft and saves over it", async () => {
    const draftId = crypto.randomUUID();

    const { server } = replyDesk({
      draft: {
        id: draftId,
        revision: 4,
        answersMessageId: "message-1",
        messagesSeen: 1,
        to: target.to,
        body: wordsOf("Half a thought"),
        withSignature: false,
        updatedAt: "2026-12-27T09:00:00.000Z",
      },
    });

    const { editor } = await openEditor();
    expect(editor.getText()).toBe("Half a thought");
    await write("A whole thought");
    await press("Save draft");
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        "Draft saved. Only you can see it.",
      );
    });

    expect(server.saves).toMatchObject([
      { draftId, revision: 4, withSignature: false },
    ]);
    expect(server.sends).toEqual([]);
    expect(editor.getText()).toBe("A whole thought");
  });

  it("shows words it filled in before anything leaves", async () => {
    const { server } = replyDesk();
    server.review = { ...readyReview, hasFields: true };
    const { textbox } = await write("Dear {{donor.name}}");
    await press("Send reply");

    const dialog = await screen.findByRole("dialog", {
      name: "Check your reply",
    });

    const frame = within(dialog).getByTitle("The email as it will look");
    expect(frame.getAttribute("srcdoc")).toBe(readyReview.html);
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(server.sends).toEqual([]);

    fireEvent.click(within(dialog).getByRole("button", { name: "Send reply" }));
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(textbox);
    });
    expect(server.saves).toHaveLength(1);
  });

  it("sends nothing from a preview that was closed", async () => {
    const { server } = replyDesk();
    const { editor, textbox } = await write("Only looking.");
    await press("Preview");

    const dialog = await screen.findByRole("dialog", {
      name: "Preview of your reply",
    });

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Back to writing" }),
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(textbox);
    });

    expect(server.sends).toEqual([]);
    expect(editor.getText()).toBe("Only looking.");
  });

  it.each([
    ["the donor wrote again", "message-2"],
    ["a colleague answered", "message-1"],
  ])("stops when %s, until the person goes on", async (_name, messageId) => {
    const { server } = replyDesk();
    const { textbox } = await write("About your first message.");
    server.desk = {
      enabled: true,
      draft: null,
      target: { ...target, messageId, messagesSeen: 2 },
    };
    await readAgain();

    await expect(
      screen.findByText("There is a newer message"),
    ).resolves.toBeTruthy();
    expect(button("Send reply").hasAttribute("disabled")).toBe(true);
    await press("Continue with this reply");
    await waitFor(() => {
      expect(document.activeElement).toBe(textbox);
    });
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });

    expect(server.saves).toMatchObject([
      { answersMessageId: messageId, messagesSeen: 2 },
    ]);
  });

  it("asks for a second look when the email changed since the first", async () => {
    const { server } = replyDesk();
    server.sendAnswers = [
      () => refusal("review_changed", "The email changed since you saw it."),
    ];
    await write("Thank you.");
    await press("Send reply");
    await expect(
      screen.findByText("The email changed since you saw it."),
    ).resolves.toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();

    server.review = { ...readyReview, digest: "b".repeat(64) };
    await press("Send reply");

    const dialog = await screen.findByRole("dialog", {
      name: "Check your reply",
    });

    expect(server.sends).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Send reply" }));
    await waitFor(() => {
      expect(server.sends).toHaveLength(2);
    });

    expect(server.sends[1]).toMatchObject({
      revision: 2,
      digest: "b".repeat(64),
    });
  });

  it("keeps a reply that cannot go out as a draft and says why", async () => {
    const { server } = replyDesk({
      target: {
        ...target,
        problem: { code: "suppressed", message: "This address is blocked." },
      },
    });

    await write("A kind answer.");
    expect(screen.getByText("This address is blocked.")).toBeTruthy();
    expect(button("Send reply").hasAttribute("disabled")).toBe(true);
    expect(button("Preview").hasAttribute("disabled")).toBe(true);
    await press("Save draft");
    await waitFor(() => {
      expect(server.saves).toHaveLength(1);
    });
    expect(server.sends).toEqual([]);
  });

  it("says what is missing in words that cannot be sent yet", async () => {
    const { server } = replyDesk();
    server.review = {
      ready: false,
      problem: { code: "field_unknown", message: "{{x.y}}: not a field." },
    };
    await write("Dear {{x.y}}");
    await press("Send reply");
    await expect(
      screen.findByText("{{x.y}}: not a field."),
    ).resolves.toBeTruthy();
    expect(server.sends).toEqual([]);
  });

  it("sends what the dialog shows and nothing else", async () => {
    const { server } = replyDesk();
    server.review = { ...readyReview, hasFields: true };
    server.sendAnswers = [lost];
    const { editor } = await write("Dear {{donor.name}}");
    await press("Send reply");
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send reply" }));
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });
    await waitFor(() => {
      expect(editor.isEditable).toBe(true);
    });
    await act(async () => {
      editor.commands.setContent("<p>Something else.</p>");
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send reply" }));
    await waitFor(() => {
      expect(server.sends).toHaveLength(2);
    });

    expect(server.saves).toHaveLength(1);
    expect(server.sends[1]).toEqual(server.sends[0]);
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(SENT);
    });
    expect(editor.getText()).toBe("Something else.");
  });

  it("looks again when the reason a reply had to wait is gone", async () => {
    const { server } = replyDesk();
    server.review = {
      ready: false,
      problem: { code: "field_empty", message: "{{agent.title}}: empty." },
    };
    await write("From {{agent.title}}");
    await press("Send reply");
    await screen.findByText("{{agent.title}}: empty.");
    server.review = readyReview;
    await press("Send reply");
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });
    expect(server.saves).toHaveLength(2);
  });

  it.each(["the / menu", "a macro"])(
    "leaves every name from %s to the server",
    async (way) => {
      const { server } = replyDesk();
      server.review = { ...readyReview, hasFields: true };
      const { editor } = await openEditor();

      if (way === "a macro") {
        await press("Open macros");
        fireEvent.click(
          await screen.findByRole("option", { name: /Greet the donor/ }),
        );
      } else {
        await act(async () => {
          editor.commands.insertContent("/thanks");
        });
        fireEvent.click(
          await screen.findByRole("option", { name: /Thank you/ }),
        );
      }

      await waitFor(() => {
        expect(editor.getText()).toContain(GREETING);
      });
      await press("Send reply");
      await screen.findByRole("dialog", { name: "Check your reply" });

      const stored = JSON.stringify(server.saves);

      expect(stored).toContain(GREETING);
      expect(stored).not.toContain(AGENT.name);
      expect(stored).not.toContain(conversation.externalContactName);
      expect(server.sends).toEqual([]);
    },
  );

  it("shows where the email goes now, when that is not what the person saw", async () => {
    const { server } = replyDesk();
    server.review = {
      ...readyReview,
      changed: true,
      target: { ...destination, ...elsewhere },
    };
    await write("Thank you.");
    await press("Send reply");

    const check = () =>
      screen.findByRole("dialog", { name: "Check your reply" });

    const first = within(await check());

    expect(first.getByText(elsewhere.to)).toBeTruthy();
    expect(
      first.getByText("This email is not the one you saw before"),
    ).toBeTruthy();
    expect(first.queryByText("Some words were filled in for you")).toBeNull();

    fireEvent.click(first.getByRole("button", { name: "Back to writing" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await press("Send reply");

    const second = within(await check());

    expect(server.sends).toEqual([]);
    fireEvent.click(second.getByRole("button", { name: "Send reply" }));
    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
    });
    expect(server.saves).toHaveLength(1);
  });

  it("says which addresses the person had seen when the writing began", async () => {
    const { server } = replyDesk();
    await write("Thank you.");
    server.desk = {
      enabled: true,
      draft: null,
      target: { ...target, ...elsewhere },
    };
    await readAgain();
    await expect(screen.findByText(elsewhere.to)).resolves.toBeTruthy();
    await press("Save draft");

    await waitFor(() => {
      expect(server.saves).toMatchObject([{ fingerprint: FINGERPRINT }]);
    });
  });

  it("tells staff who are not agents before anything is asked", async () => {
    const { server } = replyDesk({ agents: [] });
    await write("Hello.");
    await press("Send reply");
    await press("Save draft");

    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenCalledWith(SUPPORT_AGENT_SETUP_MESSAGE);
    expect(server.saves).toEqual([]);
  });
});
