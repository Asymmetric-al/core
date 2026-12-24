// @vitest-environment jsdom
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { SealedCareCase } from "@asym/database/sealed-care";

import {
  EmergencyReviews,
  WorkerEmergencyBanner,
} from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/emergency-access";
import { MoreCareActions } from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/more-care-actions";
import { timeLeft } from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/sealed-care-words";
import { SealedCaseView } from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/sealed-case-view";
import { SealedCasesSection } from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/sealed-cases-section";

const CASE = "00000000-0000-4000-8000-0000000000c1";
const WORKER = "00000000-0000-4000-8000-0000000000d1";
const LEAD = "00000000-0000-4000-8000-0000000000e1";
const OTHER = "00000000-0000-4000-8000-0000000000e2";
const USE = "00000000-0000-4000-8000-0000000000f1";
const AT = "2026-12-24T10:00:00.000Z";
const NOTE = "Lantern-word: first conversation.";
const REASON = "She called in tears and nobody on the team can be reached.";
const API = "/api/admin/member-care";

const sealed: SealedCareCase = {
  id: CASE,
  personnel_id: WORKER,
  purpose: "Support after a loss",
  created_at: AT,
  closed_at: null,
  standing: "lead",
  can_take_over: false,
  awaits_review: false,
  emergency: null,
  people: [
    {
      user_id: LEAD,
      name: "Lee Lead",
      care_role: "lead",
      joined_at: AT,
      has_access: true,
      is_you: true,
    },
    {
      user_id: OTHER,
      name: "Cam Counselor",
      care_role: "counselor",
      joined_at: AT,
      has_access: false,
      is_you: false,
    },
  ],
  emergency_people: [],
  entries: [
    {
      id: "00000000-0000-4000-8000-0000000000a2",
      entry_no: 2,
      corrects_no: 1,
      author_name: "Cam Counselor",
      content: "It was Tuesday.",
      created_at: AT,
    },
    {
      id: "00000000-0000-4000-8000-0000000000a1",
      entry_no: 1,
      corrects_no: null,
      author_name: "Lee Lead",
      content: NOTE,
      created_at: AT,
    },
  ],
  next_before_no: null,
};

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

const answers = new Map<string, () => Response>();
const sent = vi.fn<(call: string, body: unknown) => void>();
const push = vi.fn<(href: string) => void>();

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  push,
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  bfcacheId: "admin",
};

function answer(call: string, body: unknown, status = 200) {
  answers.set(call, () => Response.json(body, { status }));
}

function show(ui: React.ReactNode) {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <AppRouterContext.Provider value={router}>{ui}</AppRouterContext.Provider>
    </QueryClientProvider>,
  );
}

function write(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

const requestIds = () =>
  sent.mock.calls.map(
    ([, body]) => z.object({ requestId: z.guid() }).parse(body).requestId,
  );

const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  answers.clear();
  sent.mockReset();
  push.mockReset();
  answer(`GET ${API}/sealed-cases/${CASE}`, sealed);
  answer(`GET ${API}/sealed-cases/${CASE}/people`, {
    people: [{ user_id: USE, name: "Sol Second" }],
  });
  answer(`GET ${API}/emergency-access/reviews`, { reviews: [] });
  answer(`GET ${API}/directory/${WORKER}`, { error: "Not found" }, 404);
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const request = new Request(new URL(url, "http://localhost"), init);
    const call = `${request.method} ${url}`;
    const found = answers.get(call);

    if (!found) {
      throw new Error(`Unexpected request ${call}`);
    }

    if (request.method !== "GET") {
      const text = await request.text();
      sent(call, text === "" ? null : JSON.parse(text));
    }

    return found();
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a sealed case page (AL-2899)", () => {
  it("shows its people, its notes and what corrects what, and gives a lead the controls", async () => {
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText(NOTE);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
      "Sealed case",
    );
    const people = screen.getByRole("region", { name: "Who can see this" });
    expect(within(people).getByText(/Lee Lead/).textContent).toContain("(you)");
    expect(people.textContent).toContain(
      "Can’t see it now: no Member Care access",
    );
    expect(screen.getByText("Corrects note 1")).toBeTruthy();
    expect(screen.getByText("Corrected by note 2")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close case" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show the log" })).toBeTruthy();
    await screen.findByLabelText("Add somebody");
  });

  it("gives a counselor the notes but no lead controls", async () => {
    answer(`GET ${API}/sealed-cases/${CASE}`, {
      ...sealed,
      standing: "counselor",
    });
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText(NOTE);
    expect(screen.getByLabelText("New note")).toBeTruthy();

    for (const name of ["Close case", "Show the log", /^Remove/]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("saves a correction, and keeps the text when saving fails", async () => {
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText(NOTE);
    press("Correct note 1");
    expect(document.activeElement).toBe(
      screen.getByLabelText("Correction of note 1"),
    );
    press("Save note");
    expect(screen.getByRole("alert").textContent).toBe("Write a note first.");
    write("Correction of note 1", "It was Monday.");
    answer(`POST ${API}/sealed-cases/${CASE}/entries`, { error: "x" }, 500);
    press("Save note");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Your text is kept",
    );
    press("Save note");
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
    expect(requestIds()).toEqual([requestIds()[0], requestIds()[0]]);
    await screen.findByRole("alert");
    write("Correction of note 1", "It was Monday!");
    answer(`POST ${API}/sealed-cases/${CASE}/entries`, { entry_no: 3 }, 201);
    press("Save note");
    const empty = await screen.findByLabelText<HTMLTextAreaElement>("New note");
    expect(empty.value).toBe("");
    expect(sent).toHaveBeenLastCalledWith(
      `POST ${API}/sealed-cases/${CASE}/entries`,
      {
        content: "It was Monday!",
        correctsNo: 1,
        requestId: requestIds().at(-1),
      },
    );
    expect(requestIds()[2]).not.toBe(requestIds()[0]);
  });

  it("sends the same words as a new note after the first one is saved", async () => {
    answer(`POST ${API}/sealed-cases/${CASE}/entries`, { entry_no: 3 }, 201);
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText(NOTE);

    for (const times of [1, 2]) {
      write("New note", "Called again.");
      press("Save note");
      await waitFor(() => {
        expect(sent).toHaveBeenCalledTimes(times);
        expect(
          screen.getByLabelText<HTMLTextAreaElement>("New note").value,
        ).toBe("");
      });
    }

    expect(new Set(requestIds()).size).toBe(2);
  });

  it.each([
    { closed_at: null, offered: [] },
    { closed_at: AT, offered: ["Reopen case"] },
  ])(
    "says that a review comes first instead of offering a change (closed: $closed_at)",
    async ({ closed_at, offered }) => {
      answer(`GET ${API}/sealed-cases/${CASE}`, {
        ...sealed,
        closed_at,
        awaits_review: true,
      });
      show(<SealedCaseView caseId={CASE} />);
      await screen.findByText(NOTE);
      expect(
        screen.getByText(
          "You can change who is on this case, or close it, after somebody has reviewed your emergency access.",
        ),
      ).toBeTruthy();
      expect(screen.queryByLabelText("Add somebody")).toBeNull();
      expect(
        screen
          .queryAllByRole("button", { name: /^(Remove|Close|Reopen)/ })
          .map((button) => button.textContent),
      ).toEqual(offered);
    },
  );

  it("asks before it removes a person", async () => {
    answer(`PUT ${API}/sealed-cases/${CASE}/people`, { changed: true });
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText(NOTE);
    press("Remove Cam Counselor");
    const dialog = await screen.findByRole("alertdialog");
    expect(sent).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(sent).toHaveBeenCalledWith(
        `PUT ${API}/sealed-cases/${CASE}/people`,
        { userId: OTHER, careRole: null },
      ),
    );
  });

  it("takes the text off the screen when access has ended, and says nothing about the case", async () => {
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText(NOTE);
    answer(`GET ${API}/sealed-cases/${CASE}`, { error: "Not found" }, 404);
    answer(`PATCH ${API}/sealed-cases/${CASE}`, { error: "Not found" }, 404);
    press("Close case");
    await screen.findByText("This case is not available");
    expect(document.body.textContent).not.toContain("Lantern-word");
    expect(document.body.textContent).not.toContain("Support after a loss");
  });

  it.each([403, 401])("takes the text off the screen on %s", async (status) => {
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText(NOTE);
    answer(`GET ${API}/sealed-cases/${CASE}`, { error: "x" }, status);
    answer(`PATCH ${API}/sealed-cases/${CASE}`, { error: "x" }, status);
    press("Close case");
    await waitFor(() => expect(screen.queryByText(NOTE)).toBeNull());
  });

  it("offers another try when the case can’t be loaded", async () => {
    answer(`GET ${API}/sealed-cases/${CASE}`, { error: "x" }, 422);
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText("Couldn’t load this case", undefined, {
      timeout: 5000,
    });
    answer(`GET ${API}/sealed-cases/${CASE}`, sealed);
    press("Try again");
    expect((await screen.findByText(NOTE)).textContent).toBe(NOTE);
  }, 10_000);

  it("is read only with emergency access, and closes by itself when the time is over", async () => {
    answer(`GET ${API}/sealed-cases/${CASE}`, {
      ...sealed,
      standing: "emergency",
      can_take_over: true,
      emergency: { id: USE, expires_at: inAnHour() },
      emergency_people: [
        { name: "Ode Outsider", expires_at: inAnHour(), is_you: true },
      ],
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText(NOTE);
    expect(screen.getByText("Emergency access is on")).toBeTruthy();
    expect(screen.getByText("1 h left")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Take over this case" }),
    ).toBeTruthy();
    expect(screen.queryByLabelText("New note")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Correct/ })).toBeNull();
    answers.delete(`GET ${API}/sealed-cases/${CASE}`);
    act(() => {
      vi.advanceTimersByTime(3_600_000);
    });
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(screen.getByText("This case is not available")).toBeTruthy();
  });
});

describe("the worker's page (AL-2899)", () => {
  const cases = `GET ${API}/directory/${WORKER}/sealed-cases`;

  it("shows a carer who is on no case the same words whatever there is, and starts a case", async () => {
    answer(cases, { cases: [], emergency: null });
    answer(`POST ${API}/directory/${WORKER}/sealed-cases`, { id: CASE }, 201);
    show(<SealedCasesSection personnelId={WORKER} />);
    await screen.findByText("You are not on a sealed case for this person.");
    press("Start a sealed case");
    press("Start case");
    expect(screen.getByRole("alert").textContent).toBe(
      "Say what this case is for.",
    );
    write("What is this case for?", "Support after a loss");
    press("Start case");
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith(`/care/cases/${CASE}`),
    );
  });

  it("asks for a real reason, keeps it when the start fails, and says when nothing opened", async () => {
    answer(cases, { cases: [], emergency: null });
    show(<MoreCareActions personnelId={WORKER} />);
    fireEvent.click(screen.getByRole("button", { name: "More care actions" }));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Emergency access…" }),
    );

    const field = await screen.findByLabelText<HTMLTextAreaElement>(
      "Why do you need this now?",
    );

    expect(screen.getByRole("dialog").textContent).toContain(
      "Never use it for your own record.",
    );
    fireEvent.change(field, { target: { value: "urgent" } });
    press("Start emergency access");
    expect(screen.getByRole("alert").textContent).toContain(
      "Write a full sentence",
    );
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: REASON } });
    const start = `POST ${API}/directory/${WORKER}/emergency-access`;
    answer(
      start,
      { error: "This is your own record.", code: "SEALED_CARE_OWN_RECORD" },
      403,
    );
    press("Start emergency access");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This is your own record.",
    );
    expect(field.value).toBe(REASON);
    answer(start, { id: USE, expires_at: inAnHour(), opened: 0 }, 201);
    press("Start emergency access");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent).toHaveBeenLastCalledWith(start, {
      reason: REASON,
      requestId: requestIds().at(-1),
    });
    expect(new Set(requestIds()).size).toBe(1);
  });

  it("shows the time left on the worker's page and ends the access", async () => {
    answer(cases, {
      cases: [],
      emergency: { id: USE, expires_at: inAnHour(), opened: 0 },
    });
    answer(`DELETE ${API}/emergency-access/${USE}`, { changed: true });
    show(<WorkerEmergencyBanner personnelId={WORKER} />);
    await screen.findByText(/Emergency access is on/);
    answer(cases, { cases: [], emergency: null });
    press("End now");
    await waitFor(() =>
      expect(screen.queryByText(/Emergency access is on/)).toBeNull(),
    );
  });
});

describe("emergency access to review (AL-2899)", () => {
  const review = {
    id: USE,
    person_name: "Ode Outsider",
    reason: REASON,
    started_at: AT,
    ends_at: AT,
    case_id: null,
    case_purpose: null,
    taken_over: null,
  };

  it("shows who, when and why, and goes away after a review", async () => {
    answer(`GET ${API}/emergency-access/reviews`, { reviews: [review] });
    answer(`POST ${API}/emergency-access/reviews/${USE}`, { changed: true });
    show(<EmergencyReviews />);
    await screen.findByText(REASON);
    expect(screen.queryByRole("link")).toBeNull();
    press("Review access by Ode Outsider");
    await screen.findByRole("dialog");
    write("What did you find or do?", "I spoke with Ode.");
    answer(`GET ${API}/emergency-access/reviews`, { reviews: [] });
    press("Mark as reviewed");
    await waitFor(() => expect(screen.queryByText(REASON)).toBeNull());
    expect(sent).toHaveBeenCalledWith(
      `POST ${API}/emergency-access/reviews/${USE}`,
      { note: "I spoke with Ode." },
    );
  });

  it("links a participant to the case", async () => {
    answer(`GET ${API}/emergency-access/reviews`, {
      reviews: [
        { ...review, case_id: CASE, case_purpose: "Loss", taken_over: true },
      ],
    });
    show(<EmergencyReviews />);
    const link = await screen.findByRole("link", { name: "Loss" });
    expect(link.getAttribute("href")).toBe(`/care/cases/${CASE}`);
    expect(screen.getByText(/They also took over this case/)).toBeTruthy();
  });
});

describe("the time left (AL-2899)", () => {
  it.each([
    [86_400_000, "24 h left"],
    [5_430_000, "1 h 31 min left"],
    [59_000, "1 min left"],
    [0, "Ended"],
  ])("says how much time is left (%s ms)", (left, words) => {
    expect(
      timeLeft(
        new Date(1_800_000_000_000 + left).toISOString(),
        1_800_000_000_000,
      ),
    ).toBe(words);
  });
});
