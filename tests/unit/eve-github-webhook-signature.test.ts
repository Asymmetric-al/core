import { describe, expect, it, vi } from "vitest";

import { githubChannel } from "../../packages/eve-runtime/node_modules/eve/dist/src/public/channels/github/index.js";

describe("Eve GitHub webhook ingress", () => {
  it("rejects an invalid signature before dispatching a command", async () => {
    const onComment = vi.fn(() => null);

    const channel = githubChannel({
      botName: "eve-test",
      credentials: { webhookSecret: "test-secret" },
      onComment,
    });

    const route = channel.routes?.find((candidate) =>
      candidate.path.endsWith("/github"),
    );

    if (!route || route.transport === "websocket") {
      throw new Error("GitHub webhook route is missing");
    }

    const send = vi.fn();

    const response = await route.handler(
      new Request("https://example.test/eve/v1/github", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-github-event": "issue_comment",
          "x-github-delivery": "invalid-signature",
          "x-hub-signature-256": "sha256=invalid",
        },
        body: "{}",
      }),
      {
        send,
        waitUntil: vi.fn<(task: Promise<unknown>) => void>(),
        cancel: vi.fn(),
        receive: vi.fn(),
        getSession: vi.fn(),
        params: {},
        requestIp: null,
      },
    );

    expect(response.status).toBe(401);
    expect(onComment).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});
