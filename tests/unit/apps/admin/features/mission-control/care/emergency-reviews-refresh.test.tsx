// @vitest-environment jsdom
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { invalidateAdminSurfaceQuery } from "@asym/database/query-keys";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { Activity } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PersonnelProfileActions } from "../../../../../../../apps/admin/features/mission-control/care/components/PersonnelProfile";
import {
  EmergencyAccessBanner,
  EmergencyReviews,
} from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/emergency-access";
import {
  CASE,
  WORKER,
  OTHER,
  REASON,
  API,
  answers,
  router,
  sent,
  answer,
  show,
  comeBack,
  kept,
  write,
  press,
  read,
  send,
  review,
  takenOver,
  setupSealedCare,
} from "./sealed-care-fixture";

setupSealedCare();

describe("emergency review refresh (AL-3339)", () => {
  async function advanceClock(milliseconds: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(milliseconds);
    });
  }

  function reviewRoute(page: "overview" | "case") {
    return (
      <QueryProvider>
        <AppRouterContext.Provider value={router}>
          <Activity mode={page === "overview" ? "visible" : "hidden"}>
            <EmergencyReviews />
          </Activity>
          {page === "case" ? <EmergencyReviews caseId={CASE} /> : null}
        </AppRouterContext.Provider>
      </QueryProvider>
    );
  }

  const departures = [
    { departure: "while idle", reactStrictMode: false },
    { departure: "during a poll", reactStrictMode: false },
    { departure: "while idle", reactStrictMode: true },
    { departure: "during a poll", reactStrictMode: true },
  ] as const;

  async function openReviewCase(
    rerender: ReturnType<typeof render>["rerender"],
    departure: (typeof departures)[number]["departure"],
    status: 200 | 500,
  ) {
    const poll = Promise.withResolvers<Response>();
    const request = vi.fn(() => poll.promise);
    const polling = departure === "during a poll";
    answers.set(read, request);
    await advanceClock(polling ? 60_001 : 0);
    expect(request).toHaveBeenCalledTimes(polling ? 1 : 0);

    answer(
      read,
      status === 200 ? { reviews: [takenOver] } : { error: "x" },
      status,
    );
    rerender(reviewRoute("case"));
    poll.resolve(Response.json({ reviews: [takenOver] }));
    await advanceClock(status === 200 ? 0 : 10_000);
  }

  it.each(departures)(
    "withholds the review and blocks submission on Back from a case opened $departure until access is confirmed (Strict Mode $reactStrictMode)",
    async ({ departure, reactStrictMode }) => {
      vi.useFakeTimers();
      answer(read, { reviews: [takenOver] });
      const { rerender } = render(reviewRoute("overview"), { reactStrictMode });
      await advanceClock(0);
      press("Review access by Ode Outsider");
      write("What did you find or do?", "I spoke with Ode.");
      await openReviewCase(rerender, departure, 200);
      expect(screen.getByRole("link", { name: "Loss" })).toBeTruthy();

      const reread = Promise.withResolvers<Response>();
      const reads: AbortSignal[] = [];
      answers.set(read, async ({ signal }) => {
        reads.push(signal);

        return (await reread.promise).clone();
      });
      rerender(reviewRoute("overview"));
      await advanceClock(0);

      expect(reads.filter((signal) => !signal.aborted)).toHaveLength(1);
      const dialog = screen.getByRole("dialog");
      expect(dialog.textContent).not.toContain("Ode Outsider");
      expect(screen.queryByText(REASON)).toBeNull();
      expect(
        within(dialog).getByText("Checking for updated reviews…"),
      ).toBeTruthy();
      expect(
        within(dialog).getByRole<HTMLButtonElement>("button", {
          name: "Mark as reviewed",
        }).disabled,
      ).toBe(true);
      expect(sent).not.toHaveBeenCalled();

      reread.resolve(Response.json({ error: "x" }, { status: 403 }));
      await advanceClock(0);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByText("Couldn’t load the reviews")).toBeTruthy();
      expect(kept()).not.toContain(REASON);
    },
  );

  it.each(departures)(
    "blocks Retry on Back from a case opened $departure after its refresh failed, then keeps the next poll quiet (Strict Mode $reactStrictMode)",
    async ({ departure, reactStrictMode }) => {
      vi.useFakeTimers();
      answer(read, { reviews: [takenOver] });
      const { rerender } = render(reviewRoute("overview"), { reactStrictMode });
      await advanceClock(0);
      expect(screen.getByText(REASON)).toBeTruthy();
      await openReviewCase(rerender, departure, 500);
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

      const reread = Promise.withResolvers<Response>();
      answers.set(read, async () => (await reread.promise).clone());
      let refresh = Promise.resolve();
      act(() => {
        refresh = invalidateAdminSurfaceQuery(getQueryClient(), "sealedCare");
      });
      rerender(reviewRoute("overview"));
      await advanceClock(0);
      expect(
        screen
          .getByRole("button", { name: "Retry" })
          .getAttribute("aria-disabled"),
      ).toBe("true");

      await act(async () => {
        reread.resolve(Response.json({ reviews: [takenOver] }));
        await refresh;
      });
      await advanceClock(1);
      const link = screen.getByRole("link", { name: "Loss" });
      link.focus();
      const poll = Promise.withResolvers<Response>();
      const request = vi.fn(() => poll.promise);
      answers.set(read, request);
      await advanceClock(60_001);
      expect(request).toHaveBeenCalledOnce();
      expect(screen.getByText(REASON)).toBeTruthy();
      expect(document.activeElement).toBe(link);
      poll.resolve(Response.json({ reviews: [takenOver] }));
      await advanceClock(0);
    },
  );

  async function showReviewsWithAccess(expiresIn: number) {
    vi.useFakeTimers();
    answer(read, { reviews: [takenOver] });
    show(
      <>
        <EmergencyAccessBanner
          emergency={{
            id: OTHER,
            expires_at: new Date(Date.now() + expiresIn).toISOString(),
          }}
        />
        <EmergencyReviews />
      </>,
    );
    await advanceClock(0);
  }

  async function resumeOfflineAction(action: string) {
    fireEvent(window, new Event("offline"));

    try {
      press(action);
      await advanceClock(1);
      expect(sent).not.toHaveBeenCalled();
      expect(getQueryClient().isMutating()).toBe(1);
    } finally {
      fireEvent(window, new Event("online"));
    }

    await advanceClock(1);
    expect(sent).toHaveBeenCalledOnce();
  }

  it("withholds details when a poll finishes before the offline review resumes processing", async () => {
    vi.useFakeTimers();
    answer(read, { reviews: [takenOver] });
    show(<EmergencyReviews />);
    await advanceClock(59_900);
    press("Review access by Ode Outsider");
    write("What did you find or do?", "I spoke with Ode.");
    const save = Promise.withResolvers<Response>();
    answers.set(send, () => save.promise);
    const poll = vi.fn(() => Response.json({ reviews: [takenOver] }));
    answers.set(read, poll);

    await resumeOfflineAction("Mark as reviewed");
    await advanceClock(150);
    expect(poll).toHaveBeenCalledOnce();
    expect(getQueryClient().isMutating()).toBe(1);
    expect(getQueryClient().isFetching()).toBe(0);
    expect(screen.getByRole("dialog").textContent).toContain(
      "Checking for updated reviews…",
    );
    expect(screen.queryByText(REASON)).toBeNull();

    const refreshed = Promise.withResolvers<{
      reviews: (typeof takenOver)[];
    }>();

    answers.set(read, async () => Response.json(await refreshed.promise));
    save.resolve(Response.json({ error: "x" }, { status: 500 }));
    await advanceClock(10);
    expect(getQueryClient().isFetching()).toBe(1);
    expect(screen.getByRole("dialog").textContent).toContain(
      "Checking for updated reviews…",
    );
    expect(screen.queryByText(REASON)).toBeNull();
    refreshed.resolve({ reviews: [] });
    await advanceClock(10);
    expect(getQueryClient().isMutating()).toBe(0);
    expect(getQueryClient().isFetching()).toBe(0);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  function openProfile() {
    const save = Promise.withResolvers<Response>();
    const flag = `PATCH ${API}/attention`;
    answers.set(flag, () => save.promise);

    const { rerender } = render(
      <QueryProvider>
        <PersonnelProfileActions
          personnel={{
            id: WORKER,
            name: "Sol Second",
            initials: "SS",
            role: "Nurse",
            location: "Kenya",
            timezone: "UTC",
            region: "Africa",
            status: "Healthy",
            lastCheckIn: null,
            healthSignals: {
              emotional: null,
              spiritual: null,
              physical: null,
              financial: null,
            },
            careGaps: [],
          }}
        />
      </QueryProvider>,
    );

    return { flag, rerender, save };
  }

  async function returnWhileFlagSaves() {
    const { flag, rerender, save } = openProfile();
    await resumeOfflineAction("Flag for attention");
    expect(sent).toHaveBeenCalledWith(flag, {
      personnelId: WORKER,
      manualAttention: true,
    });
    answer(read, { reviews: [takenOver] });
    rerender(reviewRoute("overview"));
    await advanceClock(1);
    expect(screen.getByText(REASON)).toBeTruthy();

    return save;
  }

  async function pollWhileFlagSaves(status: 200 | 500) {
    vi.useFakeTimers();
    const save = await returnWhileFlagSaves();

    const poll = vi.fn(() =>
      Response.json({ reviews: [takenOver] }, { status }),
    );

    answers.set(read, poll);
    await advanceClock(70_000);
    expect(poll).toHaveBeenCalledTimes(status === 500 ? 3 : 1);
    expect(getQueryClient().isFetching()).toBe(0);
    expect(getQueryClient().isMutating()).toBe(1);

    return save;
  }

  async function completeFlag(save: PromiseWithResolvers<Response>) {
    const reconnect = Promise.withResolvers<Response>();
    const request = vi.fn(() => reconnect.promise);
    answers.set(read, request);
    save.resolve(Response.json({ id: WORKER }));
    await advanceClock(1);
    expect(request).toHaveBeenCalledOnce();
    expect(getQueryClient().isFetching()).toBe(1);

    return { reconnect, request };
  }

  async function openOverviewWhileOffline() {
    vi.useFakeTimers();
    const { rerender, save } = openProfile();
    fireEvent(window, new Event("offline"));

    try {
      press("Flag for attention");
      await advanceClock(1);
      expect(sent).not.toHaveBeenCalled();
      rerender(reviewRoute("overview"));
      await advanceClock(1);
      expect(screen.queryByText(REASON)).toBeNull();
    } finally {
      fireEvent(window, new Event("online"));
    }

    await advanceClock(1);
    expect(sent).toHaveBeenCalledOnce();

    return save;
  }

  it("reads reviews on reconnect even when the unrelated profile write never finishes", async () => {
    const save = await openOverviewWhileOffline();
    const readNow = vi.fn(() => Response.json({ reviews: [takenOver] }));
    answers.set(read, readNow);
    await advanceClock(12_000);
    expect(getQueryClient().isMutating()).toBe(1);
    expect(readNow).toHaveBeenCalledOnce();
    expect(screen.getByText(REASON)).toBeTruthy();
    const { reconnect } = await completeFlag(save);
    expect(screen.queryByText(REASON)).toBeNull();
    reconnect.resolve(Response.json({ reviews: [] }));
    await advanceClock(1);
    expect(screen.queryByText(REASON)).toBeNull();
  });

  it("lets the carer retry a failed review read without waiting for the profile write", async () => {
    const save = await openOverviewWhileOffline();
    answer(read, { error: "Unavailable" }, 500);
    await advanceClock(20_000);
    expect(screen.queryByText(REASON)).toBeNull();
    expect(getQueryClient().isMutating()).toBe(1);
    answer(read, { reviews: [takenOver] });
    press("Try again");
    await advanceClock(1);
    expect(screen.getByText(REASON)).toBeTruthy();
    const { reconnect } = await completeFlag(save);
    expect(screen.queryByText(REASON)).toBeNull();
    reconnect.resolve(Response.json({ reviews: [] }));
    await advanceClock(1);
    expect(screen.queryByText(REASON)).toBeNull();
  });

  it("uses a fresh focus read during a stalled profile write and guards the later reconnect", async () => {
    const save = await openOverviewWhileOffline();
    answer(read, { reviews: [takenOver] });
    comeBack();
    await advanceClock(1);
    expect(getQueryClient().isMutating()).toBe(1);
    expect(getQueryClient().isFetching()).toBe(0);
    expect(screen.getByText(REASON)).toBeTruthy();
    await advanceClock(600_000);
    expect(screen.getByText(REASON)).toBeTruthy();
    const { reconnect } = await completeFlag(save);
    expect(screen.queryByText(REASON)).toBeNull();
    reconnect.resolve(Response.json({ reviews: [takenOver] }));
    await advanceClock(1);
    expect(screen.getByText(REASON)).toBeTruthy();
  });

  it("hides the reason and prevents a review during reconnect after a profile flag and a successful poll", async () => {
    const save = await pollWhileFlagSaves(200);
    press("Review access by Ode Outsider");
    write("What did you find or do?", "I spoke with Ode.");
    const { reconnect } = await completeFlag(save);
    expect.soft(screen.queryByText(REASON)).toBeNull();
    const dialog = screen.getByRole("dialog");
    expect.soft(dialog.textContent).toContain("Checking for updated reviews…");

    const submit = within(dialog).getByRole<HTMLButtonElement>("button", {
      name: "Mark as reviewed",
    });

    expect.soft(submit.disabled).toBe(true);
    answer(send, { changed: true });
    fireEvent.click(submit);
    await advanceClock(1);
    expect.soft(sent).toHaveBeenCalledOnce();
    reconnect.resolve(Response.json({ reviews: [takenOver] }));
    await advanceClock(1);
    expect(screen.getByText(REASON)).toBeTruthy();
    expect(submit.disabled).toBe(false);
    expect(screen.getByDisplayValue("I spoke with Ode.")).toBeTruthy();
  });

  it("blocks Retry during reconnect after a profile flag and a failed poll", async () => {
    const save = await pollWhileFlagSaves(500);
    const { reconnect, request } = await completeFlag(save);
    const retry = screen.getByRole("button", { name: "Retry" });
    expect.soft(retry.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(retry);
    expect(request).toHaveBeenCalledOnce();
    reconnect.resolve(Response.json({ reviews: [takenOver] }));
    await advanceClock(1);
    expect(screen.getByText(REASON)).toBeTruthy();
  });

  async function failReviewPoll() {
    answer(read, { error: "x" }, 500);
    await advanceClock(70_000);
    const retry = screen.getByRole("button", { name: "Retry" });
    retry.focus();
    const reread = Promise.withResolvers<Response>();
    const request = vi.fn<() => Promise<Response>>(() => reread.promise);
    answers.set(read, request);

    return { retry, request, reread };
  }

  it("switches from Retry to checking when emergency access expires after a failed review poll", async () => {
    await showReviewsWithAccess(75_000);
    press("Review access by Ode Outsider");
    const dialog = screen.getByRole("dialog");
    const { request, reread } = await failReviewPoll();

    await advanceClock(5001);

    expect(request).toHaveBeenCalledOnce();
    expect(
      within(dialog).getByText("Checking for updated reviews…"),
    ).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Retry" })).toBeNull();

    reread.resolve(Response.json({ reviews: [takenOver] }));
    await advanceClock(0);
    expect(
      within(dialog).queryByText("Checking for updated reviews…"),
    ).toBeNull();
    expect(dialog.textContent).toContain("They also took over this case");
  });

  it.each(["End now", "sealed care invalidation"])(
    "blocks Retry while %s refreshes a failed review poll",
    async (action) => {
      await showReviewsWithAccess(3_600_000);
      const { retry, request, reread } = await failReviewPoll();
      const end = `DELETE ${API}/emergency-access/${OTHER}`;
      let refresh = Promise.resolve();

      if (action === "End now") {
        answer(end, { changed: true });
        press("End now");
      } else {
        act(() => {
          refresh = invalidateAdminSurfaceQuery(getQueryClient(), "sealedCare");
        });
      }

      await advanceClock(1);
      expect(sent.mock.calls).toEqual(
        action === "End now" ? [[end, null]] : [],
      );
      expect(request).toHaveBeenCalledOnce();
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(retry);

      reread.resolve(Response.json({ reviews: [review] }));
      await advanceClock(0);
      await refresh;
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(screen.getByText(REASON)).toBeTruthy();
    },
  );

  it("keeps Retry available and focused during the next routine poll after a failed review poll", async () => {
    await showReviewsWithAccess(3_600_000);
    const { retry, request, reread } = await failReviewPoll();

    await advanceClock(60_001);

    expect(request).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Retry" })).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).not.toBe("true");
    expect(document.activeElement).toBe(retry);

    reread.resolve(Response.json({ reviews: [review] }));
    await advanceClock(0);
    expect(screen.getByText(REASON)).toBeTruthy();
  });

  it.each(["initial load", "instant refresh"])(
    "keeps waiting reviews readable and case-link focus intact during a routine 60-second poll after %s",
    async (after) => {
      vi.useFakeTimers();
      answer(read, { reviews: [takenOver] });
      show(<EmergencyReviews />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      if (after === "instant refresh") {
        await act(async () => {
          await invalidateAdminSurfaceQuery(getQueryClient(), "sealedCare");
        });
      }

      const link = screen.getByRole("link", { name: "Loss" });
      link.focus();

      let polls = 0;
      const poll = Promise.withResolvers<Response>();
      answers.set(read, () => {
        polls += 1;

        return poll.promise;
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_001);
      });

      expect(polls).toBe(1);
      expect(screen.queryByText("Checking for updated reviews…")).toBeNull();
      expect(screen.getByText(REASON)).toBeTruthy();
      expect(screen.getByText(/They also took over this case/)).toBeTruthy();
      expect(screen.getByRole("link", { name: "Loss" })).toBe(link);
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Review access by Ode Outsider",
        }).disabled,
      ).toBe(false);
      expect(document.activeElement).toBe(link);

      poll.resolve(Response.json({ reviews: [takenOver] }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(document.activeElement).toBe(link);
    },
  );

  async function returnDuringPoll(
    event: "focus" | "reconnect" | "reconnect and focus",
  ) {
    vi.useFakeTimers();
    answer(read, { reviews: [takenOver] });
    show(<EmergencyReviews />);
    await advanceClock(1);

    press("Review access by Ode Outsider");
    const dialog = screen.getByRole("dialog");
    write("What did you find or do?", "I spoke with Ode.");

    const submit = within(dialog).getByRole<HTMLButtonElement>("button", {
      name: "Mark as reviewed",
    });

    const poll = Promise.withResolvers<Response>();
    const pending = vi.fn(() => poll.promise);
    answers.set(read, pending);
    await advanceClock(60_001);
    expect(pending).toHaveBeenCalledOnce();
    expect(dialog.textContent).toContain(
      "Review emergency access by Ode Outsider",
    );
    expect(dialog.textContent).toContain("They also took over this case");
    expect(screen.getByText(REASON)).toBeTruthy();
    expect(submit.disabled).toBe(false);

    const refreshed = Promise.withResolvers<Response>();
    const request = vi.fn(() => refreshed.promise);
    answers.set(read, request);

    if (event === "focus") {
      comeBack();
    } else {
      fireEvent(window, new Event("offline"));
      fireEvent(window, new Event("online"));

      if (event === "reconnect and focus") {
        comeBack();
      }
    }

    await advanceClock(1);
    expect(dialog.textContent).toContain("Checking for updated reviews…");
    expect(submit.disabled).toBe(true);

    poll.resolve(Response.json({ reviews: [takenOver] }));
    await advanceClock(1);
    expect.soft(request).toHaveBeenCalledOnce();
    expect.soft(dialog.textContent).toContain("Checking for updated reviews…");
    expect.soft(screen.queryByText(REASON)).toBeNull();
    expect.soft(submit.disabled).toBe(true);

    return { refreshed, dialog, submit };
  }

  it("keeps an open review dialog readable and submittable during a routine poll, then blocks if the reviewer returns to the tab", async () => {
    const { refreshed, dialog, submit } = await returnDuringPoll("focus");
    refreshed.resolve(Response.json({ reviews: [takenOver] }));
    await advanceClock(1);
    expect(getQueryClient().isFetching()).toBe(0);
    expect(dialog.textContent).not.toContain("Checking for updated reviews…");
    expect(screen.getByDisplayValue("I spoke with Ode.")).toBeTruthy();
    expect(submit.disabled).toBe(false);
  });

  it.each(["reconnect", "reconnect and focus"] as const)(
    "requires one fresh read on %s before dismissing a withdrawn review",
    async (event) => {
      const { refreshed } = await returnDuringPoll(event);
      refreshed.resolve(Response.json({ reviews: [] }));
      await advanceClock(1);
      expect(getQueryClient().isFetching()).toBe(0);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByText(REASON)).toBeNull();
    },
  );

  it("keeps the dialog Retry alert mounted and focused during a routine poll, then switches to checking when Retry is clicked", async () => {
    vi.useFakeTimers();
    answer(read, { reviews: [takenOver] });
    show(<EmergencyReviews />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    press("Review access by Ode Outsider");
    const dialog = screen.getByRole("dialog");

    answer(read, { error: "x" }, 500);
    comeBack();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    const retry = within(dialog).getByRole<HTMLButtonElement>("button", {
      name: "Retry",
    });

    retry.focus();

    let polls = 0;
    const poll = Promise.withResolvers<Response>();
    answers.set(read, () => {
      polls += 1;

      return poll.promise;
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_001);
    });

    expect(polls).toBe(1);
    expect(
      within(dialog).queryByText("Checking for updated reviews…"),
    ).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Retry" })).toBe(retry);
    expect(retry.getAttribute("aria-disabled")).not.toBe("true");
    expect(document.activeElement).toBe(retry);

    fireEvent.click(retry);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(
      within(dialog).getByText("Checking for updated reviews…"),
    ).toBeTruthy();

    poll.resolve(Response.json({ reviews: [takenOver] }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(
      within(dialog).queryByText("Checking for updated reviews…"),
    ).toBeNull();
    expect(dialog.textContent).toContain("They also took over this case");
  });
});
