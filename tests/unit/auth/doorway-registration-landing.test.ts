import {
  registrationFixture,
  h,
  USER,
  HASH,
  FRESH,
  LINK,
  WEAK,
  STRONG,
  provider,
  act,
  offeredForm,
  authCookies,
  authSetCookies,
  landingCleared,
  saves,
} from "./doorway-registration-fixtures";
import { assert, describe, expect, it } from "vitest";
import {
  newLandingId,
  sealWithLanding,
} from "../../../packages/api/src/auth/link-seal";

registrationFixture();

describe("AL-2671 N4 2b fix round F1 (ruling D4): a registration's landing step writes no session to the browser before the password stands", () => {
  it("answers a password the provider refuses with no session in the browser, having already replaced any earlier password with one nobody keeps; nothing is confirmed and the landing stays", async () => {
    const calls = provider([WEAK]);
    const landing = newLandingId();
    h.open.mockResolvedValue({
      status: "sealed",
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing, LINK),
      awaitsConfirmation: true,
    });
    const response = await act(landing, WEAK);
    expect(response.status).toBe(422);
    expect(saves(calls)).toEqual([WEAK]);
    expect(h.timeline.slice(0, 3)).toEqual(["reset", "mint", "verify"]);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(h.consume).not.toHaveBeenCalled();
    expect(authCookies()).toEqual([]);
    expect(authSetCookies(response)).toEqual([]);
    expect(landingCleared(response)).toBe(false);
  });

  it("lands on the retry from the stashed session with a stronger password: the save comes before the landing is confirmed and used, and only then is the person signed in", async () => {
    provider([WEAK]);
    const landing = newLandingId();
    h.open.mockResolvedValue({
      status: "sealed",
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing, LINK),
      awaitsConfirmation: true,
    });
    await act(landing, WEAK);
    const firstCall = h.stash.mock.calls[0];
    assert.isDefined(firstCall);
    const stashed = firstCall[3];
    assert.isTrue(Buffer.isBuffer(stashed));
    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: stashed,
    });
    h.timeline.length = 0;
    const calls = provider();
    const response = await act(landing, STRONG);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/donor-dashboard");
    expect(h.redeem).toHaveBeenCalledOnce();
    expect(saves(calls)).toEqual([STRONG]);
    expect(h.timeline).toEqual([
      `save:${STRONG}`,
      "others",
      "start",
      "issue",
      "confirm",
      "use",
      "end",
      "sign-in",
    ]);
    expect(authCookies()).not.toEqual([]);
  });

  it("stops at once when the records refuse to keep the verified session: no session, no save, nothing confirmed", async () => {
    const calls = provider();
    const landing = newLandingId();
    h.open.mockResolvedValue({
      status: "sealed",
      recipientUserId: USER.id,
      sealed: sealWithLanding(HASH, landing, LINK),
      awaitsConfirmation: true,
    });
    h.stash.mockResolvedValue(false);
    const response = await act(landing, STRONG);
    expect(response.status).toBe(410);
    expect(calls.filter((call) => call.url.endsWith("/auth/v1/user"))).toEqual(
      [],
    );
    expect(h.confirm).not.toHaveBeenCalled();
    expect(authCookies()).toEqual([]);
  });
});

describe("AL-2671 N4 2c item zero: the landing step around the password save", () => {
  const sealedOpening = (landing: string) => ({
    status: "sealed" as const,
    recipientUserId: USER.id,
    sealed: sealWithLanding(HASH, landing, LINK),
    awaitsConfirmation: true,
  });

  it.each(["session", "recipient"])(
    "refuses to continue after a lost receipt when the stored %s differs",
    async (different) => {
      const calls = provider();
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      h.stash.mockImplementationOnce(async (_key, _kind, _user, sealed) => {
        h.open.mockResolvedValue({
          status: "session",
          recipientUserId:
            different === "recipient" ? crypto.randomUUID() : USER.id,
          sealed:
            different === "session" ? Buffer.alloc(sealed.length) : sealed,
        });
        throw new Error("receipt lost");
      });
      h.stash.mockResolvedValueOnce(false);

      expect((await act(landing, STRONG)).status).toBe(410);
      expect(saves(calls)).toEqual([]);
      expect(h.consume).not.toHaveBeenCalled();
      expect(h.claim).not.toHaveBeenCalled();
      expect(authCookies()).toEqual([]);
    },
  );

  it.each([
    [422, [WEAK], []],
    [503, [], [WEAK]],
  ] as const)(
    "keeps the retry in the same landing when the session stash fails on a database error and the password then answers %s (item 31)",
    async (outcome, refuse, down) => {
      let failures = 2;
      let written: Buffer | null = null;
      h.stash.mockImplementation(
        async (
          _key: unknown,
          _kind: unknown,
          _user: unknown,
          sealed: Buffer,
        ) => {
          if (failures > 0) {
            failures -= 1;
            throw new Error("database");
          }

          written = sealed;

          return true;
        },
      );
      provider([...refuse], { down: [...down] });
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const response = await act(landing, WEAK);
      expect(response.status).toBe(outcome);
      expect(landingCleared(response)).toBe(false);
      expect(
        written,
        "the verified session is kept for the retry",
      ).not.toBeNull();

      h.open.mockResolvedValue({
        status: "session",
        recipientUserId: USER.id,
        sealed: written,
      });
      provider();
      expect(h.leases.size).toBe(outcome === 503 ? 1 : 0);
      h.leases.clear();
      const retry = await act(landing, STRONG);
      expect(retry.status).toBe(303);
      expect(h.redeem).toHaveBeenCalledOnce();
    },
  );

  it("answers 503 and keeps the landing while, after the save, the landing can be neither confirmed nor used and the login's earlier links cannot be ended; it finishes once the advance is acknowledged (item 38)", async () => {
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    h.confirm.mockRejectedValue(new Error("down"));
    h.advance.mockRejectedValue(new Error("down"));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(503);
    expect(h.advance.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(landingCleared(response)).toBe(false);
    expect(authSetCookies(response)).toEqual([]);

    const firstCall1 = h.stash.mock.calls[0];
    assert.isDefined(firstCall1);
    const stashed = firstCall1[3];
    assert.isTrue(Buffer.isBuffer(stashed));
    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: stashed,
    });
    h.advance.mockReset();
    h.advance
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(undefined);
    provider();
    const retry = await act(landing, STRONG);
    expect(retry.status).toBe(303);
    expect(h.advance).toHaveBeenCalledTimes(2);
  });

  it("stashes again before it answers 503 after a saved password when every first stash failed, so the retry lands in the same landing (R7, the review's case)", async () => {
    let failures = 3;
    let written: Buffer | null = null;
    h.stash.mockImplementation(
      async (_key: unknown, _kind: unknown, _user: unknown, sealed: Buffer) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error("database");
        }

        written = sealed;

        return true;
      },
    );
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    h.confirm.mockRejectedValue(new Error("down"));
    h.advance.mockRejectedValue(new Error("down"));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(503);
    expect(landingCleared(response)).toBe(false);
    expect(h.stash).toHaveBeenCalledTimes(4);
    expect(
      written,
      "the verified session is kept for the retry",
    ).not.toBeNull();

    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: written,
    });
    h.confirm.mockReset();
    h.confirm.mockResolvedValue(true);
    h.advance.mockReset();
    h.advance.mockResolvedValue(undefined);
    provider();
    const retry = await act(landing, STRONG);
    expect(retry.status).toBe(303);
    expect(h.redeem).toHaveBeenCalledOnce();
  });

  it("counts a stash that did not happen as not done: while the records stay down it tries again with its own attempts before the 503, and keeps the landing (R7)", async () => {
    h.stash.mockRejectedValue(new Error("database"));
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    h.confirm.mockRejectedValue(new Error("down"));
    h.advance.mockRejectedValue(new Error("down"));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(503);
    expect(landingCleared(response)).toBe(false);
    expect(h.stash).toHaveBeenCalledTimes(6);
  });

  it("keeps the choice open when the session was stored but every reply was lost before a save", async () => {
    const calls = provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    h.stash.mockRejectedValue(new Error("no reply"));
    const stopped = await act(landing, STRONG);
    expect(stopped.status).toBe(503);
    expect(saves(calls)).toEqual([]);
    expect(h.consume).not.toHaveBeenCalled();
    expect(h.claim).not.toHaveBeenCalled();
    expect(authCookies()).toEqual([]);
    const written = h.stash.mock.calls[0];
    assert.isDefined(written);

    for (const attempt of h.stash.mock.calls) {
      expect(attempt[3]).toEqual(written[3]);
    }

    h.open.mockResolvedValue({
      status: "session",
      recipientUserId: USER.id,
      sealed: written[3],
    });
    const choice = "the password I chose after the interruption";
    const form = await offeredForm(stopped, landing, choice);
    const finished = await act(landing, form);
    expect(finished.status).toBe(303);
    expect(saves(calls)).toEqual([choice]);
    expect(h.consume).toHaveBeenCalledOnce();
    expect(h.redeem).toHaveBeenCalledOnce();
  });

  it("sends a person whose fresh sign-in fails after the save to sign in, with a sentence that the password was saved (item 39)", async () => {
    provider([], { signInDown: true });
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    const html = await response.text();
    expect(html).toContain("Your password is saved");
    expect(html).toContain('href="/login"');
    expect(landingCleared(response)).toBe(true);
    expect(h.consume).toHaveBeenCalledOnce();
    expect(authCookies()).toEqual([]);
  });
});

describe("AL-2671: an unfinished earlier sign-up leaves nothing behind", () => {
  const sealedOpening = (landing: string) => ({
    status: "sealed" as const,
    recipientUserId: USER.id,
    sealed: sealWithLanding(HASH, landing, LINK),
    awaitsConfirmation: true,
  });

  it("replaces an earlier password before the address is confirmed, and ends every other session after the new password is saved and before the landing is used", async () => {
    const calls = provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(303);
    expect(h.redeem).toHaveBeenCalledWith("signup", FRESH, "198.51.100.40");
    expect(h.timeline).toEqual([
      "reset",
      "mint",
      "verify",
      `save:${STRONG}`,
      "others",
      "start",
      "issue",
      "confirm",
      "use",
      "end",
      "sign-in",
    ]);

    expect(calls.filter((call) => call.url.includes("/admin/users/"))).toEqual(
      [],
    );
    expect(saves(calls)).toEqual([STRONG]);
  });

  it.each([408, 503])(
    "keeps the landing when the provider answers %i while replacing the signup token, then finishes on retry",
    async (mintFailure) => {
      provider([], { mintFailure });
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const response = await act(landing, STRONG);
      expect(response.status).toBe(503);
      expect(landingCleared(response)).toBe(false);
      expect(h.redeem).not.toHaveBeenCalled();
      expect(h.timeline).toEqual(["reset"]);

      provider();
      expect((await act(landing, STRONG)).status).toBe(303);
    },
  );

  it("leaves the password of a login that is already confirmed to the provider's own answer", async () => {
    const calls = provider();
    h.waiting = false;
    h.redeem.mockResolvedValue("refused");
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(410);
    expect(h.redeem).toHaveBeenCalledWith("signup", HASH, "198.51.100.40");
    expect(h.timeline).toEqual(["verify"]);
    expect(calls.filter((call) => call.method === "PUT")).toEqual([]);
  });

  it.each([401, 403, 404, 503])(
    "keeps the landing and tries again when the provider answers %i while ending other sessions",
    async (status) => {
      const calls = provider();
      h.othersStatus = status;
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const response = await act(landing, STRONG);
      expect(response.status).toBe(503);
      expect(landingCleared(response)).toBe(false);
      expect(authCookies()).toEqual([]);
      expect(h.timeline).toContain("others");
      expect(h.claim).not.toHaveBeenCalled();
      expect(h.advance).not.toHaveBeenCalled();
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.consume).not.toHaveBeenCalled();

      const firstCall = h.stash.mock.calls[0];
      assert.isDefined(firstCall);
      h.open.mockResolvedValue({
        status: "session",
        recipientUserId: USER.id,
        sealed: firstCall[3],
      });
      h.othersStatus = 204;

      const wrong = await act(
        landing,
        await offeredForm(response, landing, WEAK),
      );

      expect(wrong.status).toBe(422);
      expect(h.claim).not.toHaveBeenCalled();
      expect(h.confirm).not.toHaveBeenCalled();
      expect(h.consume).not.toHaveBeenCalled();
      expect(authCookies()).toEqual([]);

      const retry = await act(
        landing,
        await offeredForm(wrong, landing, STRONG),
      );

      expect(retry.status).toBe(303);
      expect(saves(calls)).toEqual([STRONG]);
      expect(h.timeline.filter((step) => step === "others")).toHaveLength(4);
      expect(h.redeem).toHaveBeenCalledOnce();
      expect(h.consume).toHaveBeenCalledOnce();
    },
  );

  it("offers a retry on an opened page when ending other sessions fails", async () => {
    const calls = provider();
    h.waiting = false;
    h.login.password = STRONG;
    h.open.mockResolvedValue({
      status: "open",
      recipientUserId: USER.id,
      sealed: null,
    });
    h.othersStatus = 403;
    const landing = newLandingId();
    const response = await act(landing, STRONG);
    expect(response.status).toBe(503);
    expect(landingCleared(response)).toBe(false);
    expect(authCookies()).toEqual([]);
    expect(h.claim).not.toHaveBeenCalled();
    expect(h.consume).not.toHaveBeenCalled();
    h.othersStatus = 204;

    const retry = await act(
      landing,
      await offeredForm(response, landing, STRONG),
    );

    expect(retry.status).toBe(303);
    expect(saves(calls)).toEqual([]);
    expect(h.redeem).not.toHaveBeenCalled();
    expect(h.consume).toHaveBeenCalledOnce();
  });
});
