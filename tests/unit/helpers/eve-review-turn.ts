import { assert } from "vitest";
import { eveSession } from "./eve-session";
import githubReviewChannel from "../../../packages/eve-runtime/agent/channels/github";
import { isCompiledChannel } from "../../../packages/eve-runtime/node_modules/eve/dist/src/channel/compiled-channel.js";
import {
  ContextContainer,
  contextStorage,
} from "../../../packages/eve-runtime/node_modules/eve/dist/src/context/container.js";
import { SessionKey } from "../../../packages/eve-runtime/node_modules/eve/dist/src/context/keys.js";

export async function completeReviewTurn({
  session = eveSession(),
  headSha = "a".repeat(40),
  pullRequestNumber = 430,
  repo = "core",
} = {}) {
  const { id, turn } = session;

  if (!isCompiledChannel(githubReviewChannel)) {
    throw new Error("Expected the compiled GitHub channel.");
  }

  const { adapter } = githubReviewChannel;
  const publish = adapter["message.completed"];
  assert.isDefined(publish);

  const auth = {
    current: {
      attributes: { delivery_id: "delivery-one", user_login: "octocat" },
      authenticator: "github-webhook",
      principalId: "github:42",
      principalType: "user",
    },
    initiator: null,
  };

  const context = new ContextContainer();
  context.set(SessionKey, { auth, sessionId: id, turn });

  const channel: unknown = adapter.createAdapterContext?.({
    ctx: context,
    session: {
      auth,
      continuationToken: "",
      id,
      setContinuationToken: () => undefined,
    },
    state: {
      ...adapter.state,
      headSha,
      installationId: 42,
      owner: "Asymmetric-al",
      pullRequestNumber,
      repo,
    },
  });

  assert.isDefined(channel);

  await contextStorage.run(context, async () => {
    await publish(
      {
        finishReason: "stop",
        message: JSON.stringify({ findings: [], summary: "Looks sound." }),
        sequence: turn.sequence,
        stepIndex: 0,
        turnId: turn.id,
      },
      channel,
    );
  });
}
