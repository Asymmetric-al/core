import { afterEach, assert, describe, expect, it, vi } from "vitest";

import {
  isDonorLogin,
  loginMailbox,
} from "../../../packages/auth/login-mailbox";
import { SessionUnavailableError } from "../../../packages/auth/provider-answer";

const GENERATED = "0123456789abcdef0123456789abcdef@donor-login.invalid";
const MAILBOX = "donor@example.test";

afterEach(() => {
  vi.restoreAllMocks();
});

const answering = (data: unknown, error: unknown = null) => ({
  rpc: vi.fn(async (_name: "own_login_mailbox") => ({ data, error })),
});

describe("the address of a signed-in person (AL-2671 FR-59, FR-87)", () => {
  it("is the login's own address, without a question to the database, for everybody but a separate donor login", async () => {
    const client = answering(MAILBOX);

    for (const email of [
      "staff@example.test",
      "Mixed.Case@Example.Test",
      "somebody@donor-login.invalid.example.test",
      "somebody@xdonor-login.invalid",
    ]) {
      await expect(loginMailbox(client, { email })).resolves.toBe(email);
      expect(isDonorLogin({ email })).toBe(false);
    }

    await expect(loginMailbox(client, {})).resolves.toBeNull();
    await expect(loginMailbox(client, { email: "" })).resolves.toBeNull();
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it("is the mailbox Core keeps for a separate donor login, however its address is written", async () => {
    for (const email of [GENERATED, GENERATED.toUpperCase()]) {
      const client = answering(MAILBOX);
      await expect(loginMailbox(client, { email })).resolves.toBe(MAILBOX);
      expect(client.rpc.mock.calls).toEqual([["own_login_mailbox"]]);
      expect(isDonorLogin({ email })).toBe(true);
    }
  });

  it.each([
    ["the database refuses", answering(null, { message: "down" })],
    ["the database refuses beside an answer", answering(MAILBOX, {})],
    ["there is no mailbox", answering(null)],
    ["the mailbox is empty", answering("")],
    ["the answer is the generated address itself", answering(GENERATED)],
    ["the answer is no text", answering([MAILBOX])],
    [
      "the call breaks off",
      {
        rpc: async () => {
          throw new TypeError("fetch failed");
        },
      },
    ],
  ])(
    "fails, and names the generated address nowhere, when %s",
    async (_how, client) => {
      const failure: unknown = await loginMailbox(client, {
        email: GENERATED,
      }).catch((error: unknown) => error);

      assert.instanceOf(failure, SessionUnavailableError);
      expect(failure.message).not.toContain("donor-login.invalid");
    },
  );
});
