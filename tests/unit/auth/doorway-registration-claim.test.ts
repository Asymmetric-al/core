import {
  registrationFixture,
  h,
  TENANT,
  USER,
  HASH,
  LINK,
  WEAK,
  STRONG,
  DOWN,
  provider,
  context,
  producer,
  offeredForm,
  act,
  authCookies,
  authSetCookies,
  landingCleared,
  saves,
} from "./doorway-registration-fixtures";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  newLandingId,
  sealWithLanding,
} from "../../../packages/api/src/auth/link-seal";

registrationFixture();

describe("AL-2671 FR-114: the registration link also adds the giving history", () => {
  const sealedOpening = (landing: string) => ({
    status: "sealed" as const,
    recipientUserId: USER.id,
    sealed: sealWithLanding(HASH, landing, LINK),
    awaitsConfirmation: true,
  });

  const opened = () => ({
    status: "open" as const,
    recipientUserId: USER.id,
    sealed: null,
  });

  const answers =
    (redeemed = "linked") =>
    (step: string) => {
      if (step === "issue") {
        return Response.json({ issued: true });
      }

      return Response.json({
        status: step === "start" ? "received" : redeemed,
      });
    };

  const FUND = "2c6b1c52-8f8e-4d5b-9a35-0d9f3c1b7e42";

  const GIFT = `asym-entry-gift=${Buffer.from(
    `/checkout?fund_id=${FUND}&amount=29.00`,
  ).toString("base64url")}`;

  it("claims as the new login after its password stands and its other sessions have ended, and before the link is used", async () => {
    const calls = provider();
    h.claim.mockImplementation(answers());
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/donor-dashboard");
    expect(h.timeline.slice(h.timeline.indexOf("others"))).toEqual([
      "others",
      "start",
      "issue",
      "redeem",
      "confirm",
      "use",
      "end",
      "sign-in",
    ]);

    const redeemed = calls.find((call) =>
      call.url.endsWith("/redeem_account_claim"),
    );

    assert.isDefined(redeemed);
    const token: unknown = expect.stringMatching(/^[A-Za-z0-9_-]{43}$/);
    expect(JSON.parse(redeemed.body)).toEqual({
      p_tenant_id: TENANT,
      p_token: token,
    });
  });

  it.each([
    "names",
    "start",
    "issue",
    "busy",
    "malformed",
    "invalid retry",
    "redeem",
  ])(
    "keeps the same landing and gift for a retry when the claim's %s step is unavailable after saving the password",
    async (failing) => {
      provider();

      const errors = vi.spyOn(console, "error").mockReturnValue(undefined);

      if (failing === "names") {
        h.down.add("names");
      }

      h.claim.mockImplementation((step) => {
        if (step === "issue" && failing === "malformed") {
          return Response.json({});
        }

        if (step === "issue" && failing === "invalid retry") {
          return Response.json({ issued: false, retry: "no" });
        }

        if (step === "issue" && failing === "busy") {
          return Response.json({ issued: false, retry: true });
        }

        return step === failing ? DOWN() : answers()(step);
      });
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const response = await act(landing, STRONG, GIFT);
      expect(response.status).toBe(503);
      expect(landingCleared(response)).toBe(false);
      expect(authSetCookies(response)).toEqual([]);
      expect(
        response.headers
          .getSetCookie()
          .some((cookie) => cookie.startsWith("asym-entry-gift=")),
      ).toBe(false);
      expect(h.consume).not.toHaveBeenCalled();
      expect(h.confirm).toHaveBeenCalledOnce();
      expect(h.advance).not.toHaveBeenCalled();
      expect(h.timeline.at(-1)).toBe("end");
      await expect(response.text()).resolves.toContain(
        "Try again with the same password",
      );
      expect(errors.mock.calls).toEqual([
        ["[auth] registration_claim_not_finished"],
        ...(failing === "names" ? [["[auth] registration_text_not_read"]] : []),
      ]);

      h.open.mockResolvedValue(opened());
      h.down.delete("names");
      h.claim.mockImplementation(answers());
      h.timeline.length = 0;
      const retry = await act(landing, STRONG, GIFT);
      expect(retry.status).toBe(303);
      expect(retry.headers.get("location")).toBe(
        `/checkout?fund_id=${FUND}&amount=29.00`,
      );
      expect(h.timeline).toContain("redeem");
      expect(h.consume).toHaveBeenCalledOnce();
      expect(h.redeem).toHaveBeenCalledOnce();
      expect(authCookies()).not.toEqual([]);
    },
  );

  it.each([false, true])(
    "lets the donor retry from the offered form if the claim and confirmation are down (page text down: %s)",
    async (textDown) => {
      const calls = provider();
      vi.spyOn(console, "error").mockReturnValue(undefined);
      h.claim.mockImplementation(DOWN);

      if (textDown) {
        h.down.add("names");
      }

      h.confirm.mockRejectedValueOnce(new Error("down"));
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const stopped = await act(landing, STRONG);
      expect(stopped.status).toBe(503);
      expect(landingCleared(stopped)).toBe(false);
      expect(h.consume).not.toHaveBeenCalled();
      expect(h.advance).not.toHaveBeenCalled();
      expect(h.timeline).not.toContain("end");

      const stash = h.stash.mock.calls[0];
      assert.isDefined(stash);
      h.open.mockResolvedValue({
        status: "session",
        recipientUserId: USER.id,
        sealed: stash[3],
      });
      h.down.delete("names");
      h.claim.mockImplementation(answers());

      const page = textDown
        ? await act(landing, await offeredForm(stopped, landing))
        : stopped;

      expect(page.status).toBe(textDown ? 200 : 503);
      const wrong = await act(landing, await offeredForm(page, landing, WEAK));
      expect(wrong.status).toBe(422);
      expect(landingCleared(wrong)).toBe(false);
      expect(authSetCookies(wrong)).toEqual([]);
      expect(authCookies()).toEqual([]);
      expect(saves(calls)).toEqual([STRONG]);
      expect(h.login.password).toBe(STRONG);
      expect(h.consume).not.toHaveBeenCalled();
      expect(h.claim).toHaveBeenCalledTimes(textDown ? 0 : 1);
      const fields = await offeredForm(wrong, landing, STRONG);
      expect((await act(landing, fields)).status).toBe(303);
      expect(saves(calls)).toEqual([STRONG]);
      expect(h.timeline.filter((entry) => entry === "redeem")).toHaveLength(1);
      expect(h.consume).toHaveBeenCalledOnce();
      expect(h.redeem).toHaveBeenCalledOnce();
    },
  );

  it("answers the same whether there is no record or the record can't be claimed", async () => {
    const seen: string[] = [];

    for (const claim of [
      () => Response.json({ issued: false, status: "received" }),
      answers("refused"),
    ]) {
      provider();
      h.waiting = true;
      h.claim.mockImplementation(claim);
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const response = await act(landing, STRONG);
      seen.push(
        `${response.status} ${response.headers.get("location")} ${await response.text()}`,
      );
    }

    expect(new Set(seen).size).toBe(1);
  });

  it("returns a donor whose record was added to the gift they came from", async () => {
    provider();
    h.claim.mockImplementation(answers());
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG, GIFT);
    expect(response.headers.get("location")).toBe(
      `/checkout?fund_id=${FUND}&amount=29.00`,
    );
    expect(
      response.headers
        .getSetCookie()
        .some((cookie) => cookie.startsWith("asym-entry-gift=;")),
    ).toBe(true);
  });

  it("also returns to the waiting gift when no record can be added", async () => {
    provider();
    h.claim.mockImplementation((step) =>
      step === "issue" ? Response.json({ issued: false }) : answers()(step),
    );
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG, GIFT);
    expect(response.headers.get("location")).toBe(
      `/checkout?fund_id=${FUND}&amount=29.00`,
    );
    expect(
      response.headers
        .getSetCookie()
        .some((cookie) => cookie.startsWith("asym-entry-gift=;")),
    ).toBe(true);
  });

  it("finishes a retry on a page an earlier try has opened: it signs in with the password already chosen, claims and uses the link", async () => {
    const calls = provider();
    h.waiting = false;
    h.login.password = STRONG;
    h.claim.mockImplementation(answers());
    h.open.mockResolvedValue(opened());
    const response = await act(newLandingId(), STRONG);
    expect(response.status).toBe(303);
    expect(h.timeline).toEqual([
      "sign-in",
      "others",
      "start",
      "issue",
      "redeem",
      "use",
      "end",
      "sign-in",
    ]);
    expect(saves(calls)).toEqual([]);
    expect(h.confirm).not.toHaveBeenCalled();
    expect(authCookies()).not.toEqual([]);
  });

  describe("for a separate donor login (AL-2671)", () => {
    const MAILBOX = "owner@example.test";
    const LOGIN = `${"7".repeat(32)}@donor-login.invalid`;

    beforeEach(() => {
      USER.email = LOGIN;
      h.mailbox = MAILBOX;
      h.claim.mockImplementation(answers());
    });

    afterEach(() => {
      USER.email = MAILBOX;
      h.mailbox = null;
    });

    it.each(["the first try", "a retry on a page an earlier try has opened"])(
      "clears the mailbox's tries and signs in at the login's address, on %s",
      async (which) => {
        const calls = provider();
        const landing = newLandingId();
        h.waiting = which === "the first try";
        h.login.password = STRONG;
        h.open.mockResolvedValue(h.waiting ? sealedOpening(landing) : opened());
        expect((await act(landing, STRONG)).status).toBe(303);
        expect(h.clear).toHaveBeenCalledExactlyOnceWith(MAILBOX);

        const signedIn = calls.filter(({ url }) => url.includes("/token?"));
        expect(signedIn).not.toEqual([]);

        for (const { body } of signedIn) {
          expect(body).toContain(LOGIN);
        }
      },
    );

    it("checks both retries against only this organization’s login after the claim and landing confirmation fail", async () => {
      const calls = provider();
      vi.spyOn(console, "error").mockReturnValue(undefined);
      h.claim.mockImplementation(DOWN);
      h.confirm.mockRejectedValueOnce(new Error("down"));
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const stopped = await act(landing, STRONG);
      expect(stopped.status).toBe(503);
      const stash = h.stash.mock.calls[0];
      assert.isDefined(stash);
      h.open.mockResolvedValue({
        status: "session",
        recipientUserId: USER.id,
        sealed: stash[3],
      });
      h.claim.mockImplementation(answers());

      const wrong = await act(
        landing,
        await offeredForm(stopped, landing, WEAK),
      );

      expect(wrong.status).toBe(422);
      expect(h.consume).not.toHaveBeenCalled();
      expect(h.claim).toHaveBeenCalledOnce();
      expect(authCookies()).toEqual([]);
      const fields = await offeredForm(wrong, landing, STRONG);
      expect((await act(landing, fields)).status).toBe(303);
      expect(saves(calls)).toEqual([STRONG]);
      expect(h.consume).toHaveBeenCalledOnce();
      expect(h.redeem).toHaveBeenCalledOnce();
      expect(h.clear).toHaveBeenCalledExactlyOnceWith(MAILBOX);

      const entries = calls.filter(({ url }) =>
        url.includes("grant_type=password"),
      );

      expect(entries).toHaveLength(3);

      for (const { body } of entries) {
        expect(body).toContain(LOGIN);
        expect(body).not.toContain(MAILBOX);
      }
    });

    it("keeps the page for a retry while the mailbox cannot be read, and saves nothing", async () => {
      h.mailbox = null;
      const calls = provider();
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const response = await act(landing, STRONG);
      expect(response.status).toBe(503);
      expect(landingCleared(response)).toBe(false);
      expect(saves(calls)).toEqual([]);
    });
  });

  it("returns to the waiting gift from the retry that finishes the account", async () => {
    provider();
    h.waiting = false;
    h.login.password = STRONG;
    h.open.mockResolvedValue(opened());
    const response = await act(newLandingId(), STRONG, GIFT);
    expect(response.headers.get("location")).toBe(
      `/checkout?fund_id=${FUND}&amount=29.00`,
    );
  });

  it("asks for the password already chosen on an opened page although this browser is signed in as the recipient", async () => {
    const calls = provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    expect((await act(landing, STRONG)).status).toBe(303);
    expect(authCookies()).not.toEqual([]);

    h.open.mockResolvedValue(opened());
    h.timeline.length = 0;
    const response = await act(newLandingId(), WEAK);
    expect(response.status).toBe(422);
    expect(h.timeline).toEqual(["sign-in"]);
    expect(saves(calls)).toEqual([STRONG]);
  });

  it("asks again on an opened page when the password is not the one already chosen, and changes nothing", async () => {
    const calls = provider();
    h.waiting = false;
    h.login.password = STRONG;
    h.open.mockResolvedValue(opened());
    const response = await act(newLandingId(), WEAK);
    expect(response.status).toBe(422);
    await expect(response.text()).resolves.toContain(
      "Enter the password you chose a moment ago.",
    );
    expect(h.timeline).toEqual(["sign-in"]);
    expect(saves(calls)).toEqual([]);
    expect(landingCleared(response)).toBe(false);
  });

  it("keeps an opened page for a retry while the sign-in service is down", async () => {
    provider([], { signInDown: true });
    h.waiting = false;
    h.login.password = STRONG;
    h.open.mockResolvedValue(opened());
    const response = await act(newLandingId(), STRONG);
    expect(response.status).toBe(503);
    expect(landingCleared(response)).toBe(false);

    provider();
    h.adminDown = ["GET"];
    const unread = await act(newLandingId(), STRONG);
    expect(unread.status).toBe(503);
    expect(h.consume).not.toHaveBeenCalled();
  });

  it("names the organization and both purposes, and says neither that a record exists nor that none does", async () => {
    provider();
    h.sender.mockReturnValue({
      tenant_id: TENANT,
      default_from_name: "Harbor Mission",
      id: "sender",
      is_connected: false,
      domain_authenticated: false,
      default_from_email: null,
      reply_to_email: null,
      resend_api_key_encrypted: null,
    });
    const { message } = await producer().landing(context(newLandingId()));
    expect(message).toBe(
      "Choose the password you’ll use to sign in. This creates your account with Harbor Mission and adds any giving history Harbor Mission can match to you by this address.",
    );
  });

  it("names the organization as Core knows it when its sender has no name", async () => {
    provider();
    const { message } = await producer().landing(context(newLandingId()));
    expect(message).toContain("your account with Harbor Trust and adds any");
  });

  it("names the account alone, and adds nothing to it, when that is all the mail said", async () => {
    provider();
    h.claim.mockImplementation(answers());
    h.names = false;
    const { message } = await producer().landing(context(newLandingId()));
    expect(message).toBe(
      "Choose the password you’ll use to sign in. This creates your account with Harbor Trust.",
    );

    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG, GIFT);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("/checkout?");
    expect(h.claim).not.toHaveBeenCalled();
  });

  it.each([
    ["the organization's name", () => h.sender.mockReturnValue({ down: true })],
    ["Core's own name for it", () => h.down.add("tenant")],
    ["what the mail said", () => h.down.add("names")],
  ])(
    "offers to try again when %s can't be read, uses nothing, and then shows the page",
    async (_what, outage) => {
      provider();
      vi.spyOn(console, "error").mockReturnValue(undefined);
      outage();
      const place = context(newLandingId());
      const view = await producer().landing(place);
      expect(view.message).not.toContain("your organization");
      expect(view.form).toMatchObject({ step: "show", button: "Try again" });
      expect(view.form?.password).toBeUndefined();

      const show = async () =>
        await producer().act(place, new URLSearchParams({ step: "show" }));

      expect((await show()).status).toBe(503);
      h.sender.mockReturnValue(null);
      h.down.clear();
      const shown = await show();
      expect(shown.status).toBe(200);
      await expect(shown.text()).resolves.toContain('name="password"');
      expect(h.open).not.toHaveBeenCalled();
    },
  );
});
