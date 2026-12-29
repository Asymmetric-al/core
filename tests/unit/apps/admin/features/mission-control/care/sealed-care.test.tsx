// @vitest-environment jsdom
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  act,
  cleanup,
  configure,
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

configure({ asyncUtilTimeout: 10_000 });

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

const log = {
  items: [
    {
      id: USE,
      action: "case_started",
      actor_name: "Lee Lead",
      person_name: null,
      care_role: null,
      file_name: null,
      logged_at: AT,
    },
  ],
  has_more: false,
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
  render(
    <QueryProvider>
      <AppRouterContext.Provider value={router}>{ui}</AppRouterContext.Provider>
    </QueryProvider>,
  );
}

const comeBack = () =>
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });

const kept = () =>
  JSON.stringify([
    getQueryClient()
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data ?? null),
    getQueryClient()
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
  ]);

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
  getQueryClient().clear();
  answers.clear();
  sent.mockReset();
  push.mockReset();
  answer(`GET ${API}/sealed-cases/${CASE}`, sealed);
  answer(`GET ${API}/sealed-cases/${CASE}/people`, {
    people: [{ user_id: USE, name: "Sol Second" }],
  });
  answer(`GET ${API}/sealed-cases/${CASE}/intakes`, { items: [] });
  answer(`GET ${API}/sealed-cases/${CASE}/files`, {
    items: [],
    has_more: false,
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
    await waitFor(() => expect(kept()).not.toContain("It was Monday"));
  });

  it("keeps no written text of its own after a save that failed", async () => {
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText(NOTE);
    write("New note", "My own words.");
    answer(`POST ${API}/sealed-cases/${CASE}/entries`, { error: "x" }, 500);
    press("Save note");
    await screen.findByRole("alert");
    await waitFor(() => expect(kept()).not.toContain("My own words."));
    expect(screen.getByLabelText<HTMLTextAreaElement>("New note").value).toBe(
      "My own words.",
    );
  });

  it.each([
    { text: "stays", dismissed: false, ids: 1 },
    { text: "is dismissed and written again", dismissed: true, ids: 2 },
  ])(
    "sends a note whose answer was lost as the same request when the form comes back and the text $text",
    async ({ dismissed, ids }) => {
      show(<SealedCaseView caseId={CASE} />);
      await screen.findByText(NOTE);
      write("New note", "My own words.");
      answer(`POST ${API}/sealed-cases/${CASE}/entries`, { error: "x" }, 500);
      press("Save note");
      await screen.findByRole("alert");
      answer(`GET ${API}/sealed-cases/${CASE}`, { error: "Not found" }, 404);
      comeBack();
      await screen.findByLabelText("Your unsaved text");

      if (dismissed) {
        press("Dismiss my text");
      }

      answer(`GET ${API}/sealed-cases/${CASE}`, sealed);
      answer(`POST ${API}/sealed-cases/${CASE}/entries`, { entry_no: 3 }, 201);
      comeBack();
      await screen.findByLabelText("New note");

      if (dismissed) {
        write("New note", "My own words.");
      }

      press("Save note");
      await waitFor(() => expect(sent).toHaveBeenCalledTimes(2));
      expect(new Set(requestIds()).size).toBe(ids);
    },
  );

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

  it.each([401, 403, 404])(
    "asks again when somebody comes back, and a refusal (%s) takes the case, its people and its log away",
    async (status) => {
      answer(`GET ${API}/sealed-cases/${CASE}/log`, log);
      show(<SealedCaseView caseId={CASE} />);
      await screen.findByText(NOTE);
      press("Show the log");
      await screen.findByText("Lee Lead started this case");
      await waitFor(() => expect(kept()).toContain("Sol Second"));

      for (const part of ["", "/people", "/log"]) {
        answer(
          `GET ${API}/sealed-cases/${CASE}${part}`,
          { error: "x" },
          status,
        );
      }

      comeBack();
      await waitFor(() => expect(screen.queryByText(NOTE)).toBeNull());
      expect(screen.queryByText("Lee Lead started this case")).toBeNull();
      await waitFor(() =>
        expect(kept()).not.toMatch(/Lantern-word|Lee Lead|Sol Second/),
      );
    },
  );

  it("asks for the log again after a refresh failed", async () => {
    answer(`GET ${API}/sealed-cases/${CASE}/log`, log);
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText(NOTE);
    press("Show the log");
    const line = await screen.findByText("Lee Lead started this case");
    answer(`GET ${API}/sealed-cases/${CASE}/log`, { error: "x" }, 500);
    comeBack();
    await screen.findByText("Couldn’t load the log. Try again.");
    answer(`GET ${API}/sealed-cases/${CASE}/log`, { ...log, items: [] });
    press("Try again");
    await waitFor(() => expect(line.isConnected).toBe(false));
    expect(screen.queryByText("Couldn’t load the log. Try again.")).toBeNull();
  });

  it.each([
    { left: "the case too", status: 404, standing: "lead", shown: 0 },
    { left: "only the lead", status: 200, standing: "counselor", shown: 1 },
  ])(
    "takes the log away when it is refused, and asks for the case again ($left)",
    async ({ status, standing, shown }) => {
      answer(`GET ${API}/sealed-cases/${CASE}/log`, { ...log, has_more: true });
      show(<SealedCaseView caseId={CASE} />);
      await screen.findByText(NOTE);
      press("Show the log");
      await screen.findByText("Lee Lead started this case");
      answer(
        `GET ${API}/sealed-cases/${CASE}`,
        { ...sealed, standing },
        status,
      );
      answer(
        `GET ${API}/sealed-cases/${CASE}/log?${new URLSearchParams({ before: AT, id: USE })}`,
        { error: "Not found" },
        404,
      );
      press("Load more");
      await waitFor(() =>
        expect(screen.queryByText("Lee Lead started this case")).toBeNull(),
      );
      await waitFor(() =>
        expect(screen.queryByRole("region", { name: "Log" })).toBeNull(),
      );
      expect(screen.queryAllByText(NOTE)).toHaveLength(shown);
      expect(kept()).not.toContain("case_started");
    },
  );

  it.each([
    {
      now: "closed",
      status: 200,
      body: { ...sealed, standing: "counselor", closed_at: AT },
      reason: "This case is closed, so your text can’t be saved here.",
    },
    {
      now: "gone",
      status: 404,
      body: { error: "Not found" },
      reason:
        "You can’t write in this case now, so your text can’t be saved here.",
    },
    {
      now: "forbidden",
      status: 403,
      body: { error: "Forbidden" },
      reason:
        "You can’t write in this case now, so your text can’t be saved here.",
    },
  ])(
    "keeps what somebody wrote until they dismiss it when the case is $now",
    async ({ status, body, reason }) => {
      show(<SealedCaseView caseId={CASE} />);
      await screen.findByText(NOTE);
      write("New note", "My own words.");
      answer(`GET ${API}/sealed-cases/${CASE}`, body, status);
      answer(
        `POST ${API}/sealed-cases/${CASE}/entries`,
        { error: "x" },
        status === 200 ? 409 : status,
      );
      press("Save note");

      const own =
        await screen.findByLabelText<HTMLTextAreaElement>("Your unsaved text");

      expect(own.value).toBe("My own words.");
      expect(own.readOnly).toBe(true);
      await screen.findByText(reason);
      expect(screen.queryByRole("button", { name: "Save note" })).toBeNull();
      press("Dismiss my text");
      expect(screen.queryByLabelText("Your unsaved text")).toBeNull();
    },
  );

  it("sends a note once when the button is pressed twice at the same moment", async () => {
    answer(`POST ${API}/sealed-cases/${CASE}/entries`, { entry_no: 3 }, 201);
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText(NOTE);
    write("New note", "Called again.");
    const button = screen.getByRole("button", { name: "Save note" });
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLTextAreaElement>("New note").value).toBe(
        "",
      ),
    );
    expect(sent).toHaveBeenCalledOnce();
  });

  it("names every correction of a note, in order", async () => {
    answer(`GET ${API}/sealed-cases/${CASE}`, {
      ...sealed,
      entries: [
        { ...sealed.entries[0], id: USE, entry_no: 3 },
        ...sealed.entries,
      ],
    });
    show(<SealedCaseView caseId={CASE} />);
    const words = await screen.findByText("Corrected by notes 2, 3");
    expect(words.textContent).toBe("Corrected by notes 2, 3");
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
    expect(document.body.textContent).toContain(
      "somebody else reviews your access",
    );
    answers.delete(`GET ${API}/sealed-cases/${CASE}`);
    act(() => {
      vi.advanceTimersByTime(3_600_000);
    });
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(kept()).not.toContain("Lantern-word");
  });

  it("does not show a case whose emergency access is over by the clock of this device", async () => {
    answer(`GET ${API}/sealed-cases/${CASE}`, {
      ...sealed,
      standing: "emergency",
      emergency: { id: USE, expires_at: AT },
    });
    vi.setSystemTime(new Date(Date.parse(AT) + 1000));
    show(<SealedCaseView caseId={CASE} />);
    await screen.findByText("This case is not available");
    expect(kept()).not.toContain("Lantern-word");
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
    await waitFor(() => expect(kept()).not.toContain("Support after a loss"));
  });

  it("starts one case when Enter is pressed twice at the same moment", async () => {
    answer(cases, { cases: [], emergency: null });
    answer(`POST ${API}/directory/${WORKER}/sealed-cases`, { id: CASE }, 201);
    show(<SealedCasesSection personnelId={WORKER} />);
    await screen.findByText("You are not on a sealed case for this person.");
    press("Start a sealed case");
    write("What is this case for?", "Support after a loss");
    const button = screen.getByRole("button", { name: "Start case" });
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() =>
      expect(push).toHaveBeenCalledWith(`/care/cases/${CASE}`),
    );
    expect(sent).toHaveBeenCalledOnce();
  });

  it.each([401, 403, 404])(
    "asks again when somebody comes back, and a refusal (%s) takes the list and the banner away",
    async (status) => {
      answer(cases, {
        cases: [
          {
            id: CASE,
            purpose: "Support after a loss",
            created_at: AT,
            closed_at: null,
            standing: "emergency",
          },
        ],
        emergency: { id: USE, expires_at: inAnHour(), opened: 1 },
      });
      show(
        <>
          <WorkerEmergencyBanner personnelId={WORKER} />
          <SealedCasesSection personnelId={WORKER} />
        </>,
      );
      await screen.findByText("Support after a loss");
      expect(screen.getByText("Emergency access is on")).toBeTruthy();
      answer(cases, { error: "x" }, status);
      comeBack();
      await waitFor(() =>
        expect(screen.queryByText("Support after a loss")).toBeNull(),
      );
      expect(screen.queryByText("Emergency access is on")).toBeNull();
      expect(kept()).not.toContain("Support after a loss");
    },
  );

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
    expect(screen.getByRole("dialog").textContent).toContain(
      "Colleagues who can review this see a notice on their Mission Control pages, except in Web Studio, usually within a minute if they are using it. In Member Care they see your name, the time and your reason, and one of them has to review it. If nobody else with Member Care access can review it, nobody is told and the review waits.",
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
    await waitFor(() => expect(kept()).not.toContain(REASON));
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

  const CHANGED = {
    error: "This changed. Read it again.",
    code: "SEALED_CARE_REVIEW_CHANGED",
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
    await waitFor(() => expect(kept()).not.toContain("I spoke with Ode."));
  });

  it("keeps the note and shows the take-over when the use changed since a participant read it", async () => {
    const mine = { ...review, case_id: CASE, case_purpose: "Loss" };
    const send = `POST ${API}/emergency-access/reviews/${USE}`;
    answer(`GET ${API}/emergency-access/reviews`, {
      reviews: [{ ...mine, taken_over: false }],
    });
    show(<EmergencyReviews />);
    await screen.findByText(REASON);
    press("Review access by Ode Outsider");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).not.toContain("took over this case");
    write("What did you find or do?", "I spoke with Ode.");
    answer(send, CHANGED, 409);
    answer(`GET ${API}/emergency-access/reviews`, {
      reviews: [{ ...mine, taken_over: true }],
    });
    press("Mark as reviewed");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This changed. Read it again.",
    );
    expect(dialog.textContent).toContain("They also took over this case");
    expect(
      screen.getByLabelText<HTMLTextAreaElement>("What did you find or do?")
        .value,
    ).toBe("I spoke with Ode.");
    answer(send, { changed: true });
    press("Mark as reviewed");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent.mock.calls.map(([, body]) => body)).toEqual([
      { note: "I spoke with Ode.", sawTakeOver: false },
      { note: "I spoke with Ode.", sawTakeOver: true },
    ]);
  });

  it("confirms what the dialog showed, not what came while the review was open", async () => {
    const mine = { ...review, case_id: CASE, case_purpose: "Loss" };
    const send = `POST ${API}/emergency-access/reviews/${USE}`;
    answer(`GET ${API}/emergency-access/reviews`, {
      reviews: [{ ...mine, taken_over: false }],
    });
    show(<EmergencyReviews />);
    await screen.findByText(REASON);
    press("Review access by Ode Outsider");
    const dialog = await screen.findByRole("dialog");
    write("What did you find or do?", "I spoke with Ode.");
    answer(`GET ${API}/emergency-access/reviews`, {
      reviews: [{ ...mine, taken_over: true }],
    });
    comeBack();
    await screen.findByText(/took over this case/u);
    answer(send, { error: "x" }, 500);
    press("Mark as reviewed");
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Your review may not be saved. Your note is kept; try again.",
    );
    expect(dialog.textContent).not.toContain("took over this case");
    answer(send, CHANGED, 409);
    press("Mark as reviewed");
    await screen.findByText("This changed. Read it again.");
    expect(dialog.textContent).toContain("They also took over this case");
    answer(send, { changed: true });
    press("Mark as reviewed");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent.mock.calls.map(([, body]) => body)).toEqual([
      { note: "I spoke with Ode.", sawTakeOver: false },
      { note: "I spoke with Ode.", sawTakeOver: false },
      { note: "I spoke with Ode.", sawTakeOver: true },
    ]);
  });

  it("asks a participant to read again when the change arrives only after the refusal", async () => {
    const mine = { ...review, case_id: CASE, case_purpose: "Loss" };
    const send = `POST ${API}/emergency-access/reviews/${USE}`;
    answer(`GET ${API}/emergency-access/reviews`, {
      reviews: [{ ...mine, taken_over: false }],
    });
    show(<EmergencyReviews />);
    await screen.findByText(REASON);
    press("Review access by Ode Outsider");
    const dialog = await screen.findByRole("dialog");
    write("What did you find or do?", "I spoke with Ode.");
    answer(send, CHANGED, 409);
    answer(`GET ${API}/emergency-access/reviews`, { error: "x" }, 500);
    press("Mark as reviewed");
    await screen.findByText("This changed. Read it again.");
    answer(`GET ${API}/emergency-access/reviews`, {
      reviews: [{ ...mine, taken_over: true }],
    });
    comeBack();
    await screen.findByText(/took over this case/u);
    expect(dialog.textContent).not.toContain("took over this case");
    press("Mark as reviewed");
    await waitFor(() =>
      expect(dialog.textContent).toContain("They also took over this case"),
    );
    expect(screen.getByRole("alert").textContent).toBe(
      "This changed. Read it again.",
    );
    answer(send, { changed: true });
    press("Mark as reviewed");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent.mock.calls.map(([, body]) => body)).toEqual([
      { note: "I spoke with Ode.", sawTakeOver: false },
      { note: "I spoke with Ode.", sawTakeOver: false },
      { note: "I spoke with Ode.", sawTakeOver: true },
    ]);
  });

  it("shows a new use when somebody comes back, and takes the list away on a refusal", async () => {
    show(<EmergencyReviews />);
    await waitFor(() => expect(kept()).toContain('"reviews":[]'));
    answer(`GET ${API}/emergency-access/reviews`, { reviews: [review] });
    comeBack();
    await screen.findByText(REASON);
    answer(`GET ${API}/emergency-access/reviews`, { error: "x" }, 403);
    comeBack();
    await screen.findByText("Couldn’t load the reviews");
    expect(kept()).not.toContain(REASON);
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
