import { describe, expect, it } from "vitest";

import {
  hasSignInAsk,
  signInAskCookie,
  signedInNoticeCookie,
} from "../../../packages/auth/sign-in-ask";

const jar = (entries: Record<string, string>) => {
  const values = new Map(Object.entries(entries));

  return {
    get(name: string) {
      const value = values.get(name);

      return value === undefined ? undefined : { value };
    },
  };
};

describe("the cookies of a sign-in by mail (AL-2671)", () => {
  it("are bound to their host over HTTPS and name nobody", () => {
    expect([signInAskCookie(true), signedInNoticeCookie(true)]).toEqual([
      "__Host-sign-in",
      "__Host-signed-in",
    ]);
    expect([signInAskCookie(false), signedInNoticeCookie(false)]).toEqual([
      "sign-in",
      "signed-in",
    ]);
  });

  it.each([true, false])(
    "say that this browser asked for a mail (secure: %s)",
    (secure) => {
      expect(hasSignInAsk(jar({ [signInAskCookie(secure)]: "secret." }))).toBe(
        true,
      );
    },
  );

  it.each([
    ["no cookie", {}],
    ["an emptied cookie", { "__Host-sign-in": "", "sign-in": "" }],
    ["the notice alone", { "__Host-signed-in": "1", "signed-in": "1" }],
  ])("say nothing for %s", (_label, cookies) => {
    expect(hasSignInAsk(jar(cookies))).toBe(false);
  });
});
