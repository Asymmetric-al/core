import { describe, expect, it } from "vitest";

import { safeNextParam } from "../../../packages/auth/demo-login";
import { SIGN_UP_CONFIRMATION_CALLBACK_PATH } from "../../../packages/auth/sign-up-confirmation";

describe("sign-up confirmation address", () => {
  it("lands on the public callback, which is never a post-sign-in destination", () => {
    // Each app's proxy lists /auth/callback as public, and `next` refuses it,
    // so the callback cannot be used to bounce a signed-in person.
    expect(SIGN_UP_CONFIRMATION_CALLBACK_PATH).toBe("/auth/callback");
    expect(safeNextParam(SIGN_UP_CONFIRMATION_CALLBACK_PATH)).toBeNull();
  });
});
