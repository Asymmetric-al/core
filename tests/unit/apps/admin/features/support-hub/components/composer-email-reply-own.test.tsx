// @vitest-environment jsdom
import { act, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { describe, expect, it } from "vitest";
import {
  button,
  emailReplyComposer,
  lost,
  openEditor,
  press,
  readyReview,
  replyDesk,
  SENT,
  take,
  target,
  typeOver,
  write,
} from "../composer-email-reply-harness";
import type { ReplyServer } from "../composer-email-reply-harness";

const NEWER = "There is a newer message";

function shownTarget({ desk }: ReplyServer) {
  return desk.enabled ? desk.target : target;
}

function somebodyWrites(
  server: ReplyServer,
  change: Partial<typeof target> = {},
) {
  const now = shownTarget(server);

  server.desk = {
    enabled: true,
    draft: null,
    target: { ...now, messagesSeen: now.messagesSeen + 1, ...change },
  };
}

function checkTheCount(server: ReplyServer) {
  const saved = server.saves.at(-1);
  const now = shownTarget(server);

  const isCurrent =
    saved?.messagesSeen === now.messagesSeen &&
    saved.answersMessageId === now.messageId;

  return Response.json({
    draft: {
      id: saved?.draftId,
      revision: Number(saved?.revision) + 1,
      updatedAt: "2026-12-27T10:00:00.000Z",
    },
    review: isCurrent
      ? readyReview
      : {
          ready: false,
          problem: { code: "newer_message", message: "Read it first." },
        },
  });
}

async function sendFirst(
  readAfterwards: () => Promise<Response> | Response,
  meanwhile: (server: ReplyServer) => void = () => undefined,
) {
  const desk = replyDesk({ hasTimeline: true });
  const { server } = desk;

  server.saveAnswers = [
    () => checkTheCount(server),
    () => checkTheCount(server),
  ];
  server.sendAnswers = [
    () => {
      const answer = take(server);

      meanwhile(server);
      server.deskAnswers = [readAfterwards];

      return answer;
    },
  ];

  const { editor } = await write("The first reply.");

  await press("Send reply");

  return { ...desk, editor };
}

const isQueued = () =>
  waitFor(() => {
    expect(toast.success).toHaveBeenCalledWith(SENT);
  });

describe("the next Support reply after one's own", () => {
  emailReplyComposer();

  const unread: [string, () => Promise<Response> | Response][] = [
    ["failed", lost],
    [
      "lost its connection",
      () => Promise.reject(new TypeError("Failed to fetch")),
    ],
    [
      "was aborted",
      () => Promise.reject(new DOMException("Aborted", "AbortError")),
    ],
  ];

  it.each(unread)(
    "is sent when the read after the first one %s",
    async (_how, read) => {
      const { editor, server } = await sendFirst(read);
      await isQueued();
      expect(screen.queryByText(NEWER)).toBeNull();

      await typeOver(editor, "The second reply.");
      await press("Send reply");
      await waitFor(() => {
        expect(server.sends).toHaveLength(2);
      });
      expect(server.saves).toMatchObject([
        { messagesSeen: 1 },
        { messagesSeen: 2 },
      ]);
      expect(server.sends[1]?.draftId).not.toBe(server.sends[0]?.draftId);
      expect(screen.queryByText(NEWER)).toBeNull();
    },
  );

  const others: [string, Partial<typeof target>][] = [
    ["a colleague replied", {}],
    ["the donor wrote", { messageId: "message-2" }],
  ];

  it.each(others)(
    "waits when %s in the same moment and the read failed",
    async (_who, change) => {
      const { editor, server } = await sendFirst(lost, (at) => {
        somebodyWrites(at, change);
      });

      await isQueued();
      await typeOver(editor, "The second reply.");
      await press("Send reply");
      await screen.findByText(NEWER);
      await waitFor(() => {
        expect(button("Send reply").hasAttribute("disabled")).toBe(true);
      });
      expect(editor.getText()).toBe("The second reply.");
      expect(server.sends).toHaveLength(1);
    },
  );

  const slow: [string, ((server: ReplyServer) => void) | undefined, boolean][] =
    [
      ["does not take the own reply for a newer message", undefined, false],
      ["still names a colleague's reply", somebodyWrites, true],
    ];

  it.each(slow)(
    "%s when the composer is opened again during a slow read",
    async (_what, meanwhile, isNewer) => {
      const { promise, resolve } = Promise.withResolvers<Response>();

      const { comeBack, leave, server } = await sendFirst(
        () => Promise.withResolvers<Response>().promise,
        meanwhile,
      );

      await screen.findByText("Sent");
      expect(screen.queryByText(NEWER)).toBeNull();

      leave();
      server.deskAnswers = [() => promise];
      comeBack();

      const { editor } = await openEditor();

      await typeOver(editor, "The second reply.");
      await act(async () => {
        resolve(Response.json(server.desk));
        await promise;
      });
      await isQueued();

      await waitFor(() => {
        expect(screen.queryByText(NEWER) !== null).toBe(isNewer);
      });
      expect(editor.getText()).toBe("The second reply.");
      expect(server.sends).toHaveLength(1);
    },
  );

  it("does not name the own reply while the conversation is still being read", async () => {
    const { server } = await sendFirst(
      () => Promise.withResolvers<Response>().promise,
      (at) => {
        at.isBehind = true;
      },
    );

    await waitFor(() => {
      expect(server.sends).toHaveLength(1);
      expect(server.deskAnswers).toEqual([]);
    });
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
    });
    expect(screen.queryByText(NEWER)).toBeNull();
  });
});
