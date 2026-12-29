import {
  registrationFixture,
  h,
  USER,
  HASH,
  LINK,
  WEAK,
  STRONG,
  jwt,
  provider,
  act,
  landingCleared,
  offeredForm,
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

describe("AL-2671: two submissions for one login", () => {
  const BUSY = "We’re still finishing your account. Try again in a moment.";

  const OTHER = "another strong phrase";

  const sealedOpening = (landing: string) => ({
    status: "sealed" as const,
    recipientUserId: USER.id,
    sealed: sealWithLanding(HASH, landing, LINK),
    awaitsConfirmation: true,
  });

  function paused(hook: typeof h.applying) {
    let resume = () => {};

    const waiting = new Promise<void>((resolve) => {
      resume = resolve;
    });

    let reached = () => {};

    const asked = new Promise<void>((resolve) => {
      reached = resolve;
    });

    hook.mockImplementationOnce(async () => {
      reached();
      await waiting;
    });

    return { asked, resume };
  }

  const writes = () =>
    h.timeline.filter((step) => /^(?:reset|save)/.test(step));

  it("asks the second one to try again and uses nothing for it; the password the first one chose is the last one written", async () => {
    provider();
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const read = paused(h.applying);
    const first = act(landing, STRONG);
    await read.asked;
    const second = await act(landing, OTHER);
    expect(second.status).toBe(409);
    expect(landingCleared(second)).toBe(false);
    await expect(second.text()).resolves.toContain(BUSY);
    expect(h.timeline).toEqual([]);
    read.resume();
    expect((await first).status).toBe(303);
    expect(writes()).toEqual(["reset", `save:${STRONG}`]);
    expect(h.leases.size).toBe(0);
  });

  it.each([
    ["before the reset is applied", () => paused(h.applying)],
    ["once the reset was applied", () => paused(h.extended)],
    [
      "just before it confirms the address",
      () => {
        h.extended.mockResolvedValueOnce(undefined);

        return paused(h.extended);
      },
    ],
  ])(
    "leaves a login alone that another page finished while the first one stood still %s: the chosen password and a name set since stay",
    async (_when, pause) => {
      provider();
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const held = pause();
      const first = act(landing, OTHER);
      await held.asked;
      h.leases.clear();
      expect((await act(landing, STRONG)).status).toBe(303);
      h.login.name = "Ada";
      held.resume();
      expect((await first).status).toBeGreaterThanOrEqual(400);
      expect(h.login).toEqual({ password: STRONG, name: "Ada" });
    },
  );

  it("holds the login until the password is saved, and gives it back whatever the answer", async () => {
    provider([WEAK]);
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    expect((await act(landing, WEAK)).status).toBe(422);
    expect(h.leaseCalls).toEqual([
      "reserve",
      "extend",
      "extend",
      "extend",
      "release",
    ]);
    expect(h.leases.size).toBe(0);
  });

  describe("when the last write or an answer hangs", () => {
    beforeEach(() => {
      vi.useFakeTimers({
        toFake: ["Date", "performance", "setTimeout", "clearTimeout"],
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("waits for a fresh attempt if the recorded confirmation answered after the reservation", async () => {
      provider();
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const held = paused(h.prepared);
      const first = act(landing, OTHER);
      await held.asked;
      await vi.advanceTimersByTimeAsync(31_000);
      held.resume();

      expect((await first).status).toBe(409);
      expect(h.redeem).not.toHaveBeenCalled();
      expect(h.stash).not.toHaveBeenCalled();
      expect(h.claim).not.toHaveBeenCalled();
      expect(writes()).toEqual(["reset"]);
      expect((await act(landing, STRONG)).status).toBe(303);
    });

    it("does not confirm the address when the attempt could not be recorded", async () => {
      provider();
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      h.down.add("prepare");
      const stopped = await act(landing, STRONG);

      expect(stopped.status).toBe(503);
      expect(landingCleared(stopped)).toBe(false);
      expect(h.redeem).not.toHaveBeenCalled();
      expect(h.stash).not.toHaveBeenCalled();
      h.down.clear();
      expect((await act(landing, OTHER)).status).toBe(303);
    });

    function reopen() {
      const sealed = h.stash.mock.calls[0]?.[3];
      assert.isDefined(sealed);
      h.open.mockResolvedValue({
        status: "session",
        recipientUserId: USER.id,
        sealed,
      });
    }

    async function firstTry(password: string) {
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      const save = paused(h.saving);
      const answered = vi.fn<() => void>();

      const submit = async () => {
        const response = await act(landing, password);
        answered();

        return response;
      };

      const first = submit();
      await save.asked;
      reopen();

      return { answered, first, landing, save };
    }

    it("gives the save up after 15 seconds and asks a second try to wait; once the reservation runs out, a completed save permits only the original password", async () => {
      provider();
      const { answered, first, landing, save } = await firstTry(STRONG);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(answered).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(answered).toHaveBeenCalledOnce();
      h.login.password = STRONG;
      const waited = await act(landing, OTHER);
      expect(waited.status).toBe(409);
      expect(landingCleared(waited)).toBe(false);
      await expect(waited.text()).resolves.toContain(BUSY);
      const gaveUp = await first;
      expect(gaveUp.status).toBe(503);
      expect(landingCleared(gaveUp)).toBe(false);
      await vi.advanceTimersByTimeAsync(15_000);

      const different = await act(
        landing,
        await offeredForm(gaveUp, landing, OTHER),
      );

      expect(different.status).toBe(422);
      expect(h.consume).not.toHaveBeenCalled();
      expect(h.claim).not.toHaveBeenCalled();

      const retry = await act(
        landing,
        await offeredForm(different, landing, STRONG),
      );

      expect(retry.status).toBe(303);
      save.resume();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.login.password).toBe(STRONG);
      expect(writes()).toEqual(["reset", `save:${STRONG}`]);
      expect(h.consume).toHaveBeenCalledOnce();
    });

    it("writes nothing over a second try's password when the first save stood still longer than the reservation", async () => {
      provider();
      const { first, landing, save } = await firstTry(STRONG);
      await vi.advanceTimersByTimeAsync(31_000);
      expect((await act(landing, OTHER)).status).toBe(303);
      save.resume();
      expect((await first).status).toBeGreaterThanOrEqual(400);
      expect(h.login.password).toBe(OTHER);
    });

    async function lastRenewal(password: string) {
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      h.extended
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined);
      const renewal = paused(h.extended);
      const first = act(landing, password);
      await renewal.asked;
      reopen();

      return { first, landing, renewal };
    }

    it("saves nothing when the last renewal is answered after another page has finished", async () => {
      provider();
      const { first, landing, renewal } = await lastRenewal(STRONG);
      await vi.advanceTimersByTimeAsync(31_000);
      expect((await act(landing, OTHER)).status).toBe(303);
      renewal.resume();
      expect((await first).status).toBe(409);
      expect(h.login.password).toBe(OTHER);
    });

    it("saves nothing when the last renewal is answered after more than 10 seconds", async () => {
      provider();
      const { first, renewal } = await lastRenewal(STRONG);
      await vi.advanceTimersByTimeAsync(10_001);
      renewal.resume();
      expect((await first).status).toBe(409);
      expect(h.timeline).not.toContain(`save:${STRONG}`);
      expect(h.leases.size).toBe(0);
    });

    it("lets a refresh before the save run its course, sends no save once the 15 seconds are over, and keeps the login reserved", async () => {
      provider();
      h.redeem.mockResolvedValue({
        accessToken: jwt("otp", 95),
        refreshToken: "otp-refresh",
        userId: USER.id,
      });

      const refresh = paused(h.refreshing);
      const { first, landing, renewal } = await lastRenewal(STRONG);
      await vi.advanceTimersByTimeAsync(9000);
      renewal.resume();
      await refresh.asked;
      await vi.advanceTimersByTimeAsync(16_000);
      refresh.resume();
      await vi.advanceTimersByTimeAsync(0);
      expect(h.timeline).toContain("refreshed");
      expect((await first).status).toBe(503);
      expect(h.timeline).not.toContain(`save:${STRONG}`);
      expect(h.leaseCalls).not.toContain("release");
      expect((await act(landing, OTHER)).status).toBe(409);
    });

    it("goes on when the answer to the last renewal takes less than 10 seconds", async () => {
      provider();
      const { first, renewal } = await lastRenewal(STRONG);
      await vi.advanceTimersByTimeAsync(9000);
      renewal.resume();
      expect((await first).status).toBe(303);
      expect(h.leases.size).toBe(0);
    });

    it.each([
      ["an outage", { down: [STRONG] }, false],
      ["a request time-out", { timedOut: [STRONG] }, false],
      ["another login", { stranger: [STRONG] }, true],
    ])(
      "holds the login after a save answered with %s until the reservation has run out",
      async (_what, options, saved) => {
        provider([], options);
        const landing = newLandingId();
        h.open.mockResolvedValue(sealedOpening(landing));
        const stopped = await act(landing, STRONG);
        expect(stopped.status).toBe(503);
        reopen();
        await vi.advanceTimersByTimeAsync(29_000);
        expect((await act(landing, OTHER)).status).toBe(409);
        expect(h.timeline).not.toContain(`save:${OTHER}`);
        await vi.advanceTimersByTimeAsync(1000);

        const retry = await act(
          landing,
          await offeredForm(stopped, landing, OTHER),
        );

        expect(retry.status).toBe(saved ? 422 : 303);
        expect(h.consume).toHaveBeenCalledTimes(saved ? 0 : 1);
        expect(h.claim.mock.calls).toEqual(saved ? [] : [["start"], ["issue"]]);

        const done = saved
          ? await act(landing, await offeredForm(retry, landing, STRONG))
          : retry;

        expect(done.status).toBe(303);
        expect(writes()).toEqual(
          saved
            ? ["reset", `save:${STRONG}`]
            : ["reset", `save:${STRONG}`, `save:${OTHER}`],
        );
        expect(h.consume).toHaveBeenCalledOnce();
        expect(h.login.password).toBe(saved ? STRONG : OTHER);
        expect(h.leases.size).toBe(0);
      },
    );

    it("lets the next try in at once after a clear refusal", async () => {
      provider([WEAK]);
      const landing = newLandingId();
      h.open.mockResolvedValue(sealedOpening(landing));
      expect((await act(landing, WEAK)).status).toBe(422);
      reopen();
      expect((await act(landing, STRONG)).status).toBe(303);
      expect(h.leases.size).toBe(0);
    });
  });

  it("finishes a retry with the password an earlier try has already saved", async () => {
    provider([], { same: [STRONG] });
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    const response = await act(landing, STRONG);
    expect(response.status).toBe(303);
    expect(h.consume).toHaveBeenCalledOnce();
  });

  it("confirms nothing while what an earlier sign-up left can't be taken away", async () => {
    provider();
    h.down.add("reset");
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    await expect(act(landing, STRONG)).rejects.toThrow("unavailable");
    expect(h.timeline).toEqual([]);
    expect(h.redeem).not.toHaveBeenCalled();
    expect(h.leases.size).toBe(0);
  });

  it("refuses the link of a login that no longer exists", async () => {
    provider();
    h.gone = true;
    const landing = newLandingId();
    h.open.mockResolvedValue(sealedOpening(landing));
    expect((await act(landing, STRONG)).status).toBe(410);
    expect(h.timeline).toEqual([]);
    expect(h.leases.size).toBe(0);
  });
});
