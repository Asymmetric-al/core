// @vitest-environment jsdom
import { getQueryClient, QueryProvider } from "@asym/database/providers";
import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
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
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MCShell } from "../../../../../../../apps/admin/app/mc-shell";
import { useStudioFullscreen } from "../../../../../../../apps/admin/components/studio/shell-navigation-guard";
import { EmergencyReviews } from "../../../../../../../apps/admin/features/mission-control/care/components/sealed-care/emergency-access";
import { STAFF_PERSONAS } from "../../../../../../fixtures/staff-personas";

import type { StaffPersonaName } from "../../../../../../fixtures/staff-personas";

configure({ asyncUtilTimeout: 10_000 });

const REVIEWS = "/api/admin/member-care/emergency-access/reviews";
const USE = "00000000-0000-4000-8000-0000000000f1";
const CASE = "00000000-0000-4000-8000-0000000000c1";
const AT = "2026-12-24T10:00:00.000Z";

const WORDS =
  "Emergency access was used in Member Care. Read why and review it.";

const review = {
  id: USE,
  person_name: "Ode Outsider",
  reason: "She called in tears and nobody on the team can be reached.",
  started_at: AT,
  ends_at: AT,
  case_id: CASE,
  case_purpose: "Support after a loss",
  taken_over: true,
};

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  bfcacheId: "admin",
};

type Answer = (signal?: AbortSignal | null) => Promise<Response> | Response;

let answer: Answer;
let asked: Headers[] = [];
let visibility: DocumentVisibilityState = "visible";

const waiting = () => Response.json({ reviews: [review] });
const none = () => Response.json({ reviews: [] });

const failed = (status: number) => () =>
  Response.json({ error: "x" }, { status });

const hangs: Answer = (signal) =>
  new Promise((_resolve, reject) => {
    signal?.addEventListener("abort", () => {
      reject(new DOMException("Aborted", "AbortError"));
    });
  });

const bodyHangs =
  (status = 200): Answer =>
  (signal) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"reviews":['));
          signal?.addEventListener("abort", () => {
            controller.error(new DOMException("Aborted", "AbortError"));
          });
        },
      }),
      { status },
    );

const NOTE = "I spoke with Ode.";

const reviewButton = { name: "Review access by Ode Outsider" };

const noteField = () =>
  screen.getByLabelText<HTMLTextAreaElement>("What did you find or do?");

function Shell({
  persona,
  pathname,
  children,
}: {
  persona: StaffPersonaName;
  pathname: string;
  children: React.ReactNode;
}) {
  const { role, capabilities, tenantId } = STAFF_PERSONAS[persona];

  return (
    <QueryProvider>
      <AppRouterContext value={router}>
        <PathnameContext value={pathname}>
          <MCShell
            initialState={createMCBootstrapState({
              role,
              capabilities,
              userId: "staff",
              tenantId,
              tenant: { id: tenantId, name: "Give Hope", slug: "give-hope" },
            })}
          >
            {children}
          </MCShell>
        </PathnameContext>
      </AppRouterContext>
    </QueryProvider>
  );
}

function open(
  persona: StaffPersonaName,
  pathname = "/crm",
  children: React.ReactNode = <h1>Content</h1>,
) {
  return render(
    <Shell persona={persona} pathname={pathname}>
      {children}
    </Shell>,
  );
}

function FullscreenEditor({ active }: { active: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  useStudioFullscreen(active, root);

  return <div ref={root} data-testid="editor" />;
}

async function pass(milliseconds: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });
}

const kept = () =>
  JSON.stringify(
    getQueryClient()
      .getQueryCache()
      .getAll()
      .map(({ queryKey, state }) => [queryKey, state]),
  );

beforeEach(() => {
  getQueryClient().clear();
  answer = waiting;
  asked = [];
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(
    () => visibility,
  );
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url === `${REVIEWS}/${USE}`) {
      return Response.json({ changed: true });
    }

    if (url !== REVIEWS) {
      return Response.json({ user: null });
    }

    asked.push(new Headers(init?.headers));

    return await answer(init?.signal);
  });
  vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
    const deadline = new AbortController();
    setTimeout(() => {
      deadline.abort(new DOMException("Too late", "TimeoutError"));
    }, milliseconds);

    return deadline.signal;
  });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the notice of emergency access on Mission Control pages (AL-2671)", () => {
  it("tells a person with Member Care access on another page, above the page itself", async () => {
    open("member_care");

    const text = await screen.findByText(WORDS);
    const status = screen.getByRole("status");
    expect(status.contains(text)).toBe(true);
    expect(
      within(status)
        .getByRole("link", { name: "Open Member Care" })
        .getAttribute("href"),
    ).toBe("/care");
    expect(within(status).queryByRole("button")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      status.compareDocumentPosition(screen.getByRole("main")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each<StaffPersonaName>(["tenant_admin", "development", "finance"])(
    "neither asks nor tells for %s, who has no Member Care access",
    async (persona) => {
      vi.useFakeTimers();
      open(persona);
      await pass(180_000);
      expect(asked).toHaveLength(0);
      expect(screen.queryByText(WORDS)).toBeNull();
      expect(screen.queryByRole("status")).toBeNull();
    },
  );

  it("neither asks nor tells on the Member Care home page, where the list is", async () => {
    vi.useFakeTimers();
    open("member_care", "/care");
    await pass(180_000);
    expect(asked).toHaveLength(0);
    expect(screen.queryByText(WORDS)).toBeNull();
  });

  it("tells on the other Member Care pages", async () => {
    open("member_care", "/care/directory");
    await expect(screen.findByText(WORDS)).resolves.toBeTruthy();
  });

  it("holds nothing about the use, on the page or in the query cache", async () => {
    open("member_care");
    await screen.findByText(WORDS);
    expect(screen.getByRole("status").textContent).toBe(
      `${WORDS}Open Member Care`,
    );

    for (const secret of [
      USE,
      CASE,
      AT,
      review.person_name,
      review.reason,
      review.case_purpose,
    ]) {
      expect(kept()).not.toContain(secret);
      expect(document.body.textContent).not.toContain(secret);
    }
  });

  it("tells of a new use after a minute, and only while the tab is in view", async () => {
    vi.useFakeTimers();
    answer = none;
    open("member_care");
    await pass(1000);
    expect(asked).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("");
    answer = waiting;
    await pass(60_000);
    expect(screen.getByText(WORDS)).toBeTruthy();
    expect(asked).toHaveLength(2);
    setVisibility("hidden");
    await pass(180_000);
    expect(asked).toHaveLength(2);
    setVisibility("visible");
    await pass(1000);
    expect(asked).toHaveLength(3);
  });

  it("goes away when the person reviews it", async () => {
    open("member_care", "/care/cases/one", <EmergencyReviews />);
    await screen.findByText(WORDS);
    fireEvent.click(await screen.findByRole("button", reviewButton));
    await screen.findByLabelText("What did you find or do?");
    fireEvent.change(noteField(), { target: { value: NOTE } });
    answer = none;
    fireEvent.click(screen.getByRole("button", { name: "Mark as reviewed" }));
    await waitFor(() => expect(screen.queryByText(WORDS)).toBeNull());
  });

  it("stays through a passing failure and goes away on a refusal", async () => {
    vi.useFakeTimers();
    open("member_care");
    await pass(1000);
    expect(screen.getByText(WORDS)).toBeTruthy();
    answer = failed(500);
    await pass(75_000);
    expect(asked.length).toBeGreaterThan(2);
    expect(screen.getByText(WORDS)).toBeTruthy();
    answer = failed(403);
    await pass(75_000);
    expect(screen.queryByText(WORDS)).toBeNull();
  });

  it.each([
    ["a request", hangs],
    ["the body of an answer", bodyHangs()],
  ])(
    "tells after %s that hangs, without leaving the page",
    async (_what, hanging) => {
      vi.useFakeTimers();
      answer = hanging;
      open("member_care");
      await pass(9000);
      expect(asked).toHaveLength(1);
      expect(screen.getByRole("status").textContent).toBe("");
      answer = waiting;
      await pass(3000);
      expect(asked).toHaveLength(2);
      expect(screen.getByText(WORDS)).toBeTruthy();
    },
  );

  it("asks again the next minute when every try hung", async () => {
    vi.useFakeTimers();
    answer = hangs;
    open("member_care");
    await pass(55_000);
    expect(asked).toHaveLength(3);
    answer = waiting;
    await pass(60_000);
    expect(screen.getByText(WORDS)).toBeTruthy();
  });

  it("stays through a request that hangs, and goes away with the next answer", async () => {
    vi.useFakeTimers();
    open("member_care");
    await pass(1000);
    expect(screen.getByText(WORDS)).toBeTruthy();
    answer = hangs;
    await pass(69_000);
    expect(asked).toHaveLength(2);
    expect(screen.getByText(WORDS)).toBeTruthy();
    answer = none;
    await pass(3000);
    expect(asked).toHaveLength(3);
    expect(screen.queryByText(WORDS)).toBeNull();
  });

  it("goes away on a refusal whose body hangs", async () => {
    vi.useFakeTimers();
    open("member_care");
    await pass(1000);
    expect(screen.getByText(WORDS)).toBeTruthy();
    answer = bodyHangs(403);
    await pass(72_000);
    expect(asked).toHaveLength(2);
    expect(screen.queryByText(WORDS)).toBeNull();
  });

  it("does not ask again when the person leaves the page while a request hangs", async () => {
    vi.useFakeTimers();
    answer = hangs;
    const view = open("member_care");
    await pass(1000);
    view.unmount();
    await pass(180_000);
    expect(asked).toHaveLength(1);
  });

  it("does not count as the person's own activity", async () => {
    open("member_care");
    await screen.findByText(WORDS);
    expect(asked[0]?.get("accept")).toBe("application/json");
    expect(asked.some((headers) => headers.has("x-asym-activity"))).toBe(false);
  });

  it("shares neither its answer nor the list's with the other", async () => {
    open("member_care", "/care/cases/one", <EmergencyReviews />);
    await expect(screen.findByText(WORDS)).resolves.toBeTruthy();
    await expect(screen.findByText(review.reason)).resolves.toBeTruthy();
  });

  it("shows inside an editor that fills the screen, and returns to the page after it", async () => {
    const view = open("member_care", "/email", <FullscreenEditor active />);
    await screen.findByText(WORDS);
    const editor = screen.getByTestId("editor");
    expect(editor.contains(screen.getByText(WORDS))).toBe(true);
    expect(screen.getAllByText(WORDS)).toHaveLength(1);
    view.rerender(
      <Shell persona="member_care" pathname="/email">
        <FullscreenEditor active={false} />
      </Shell>,
    );
    expect(editor.contains(screen.getByText(WORDS))).toBe(false);
  });
});

describe("the list of emergency access to review (AL-2671)", () => {
  it("shows a new use on the Member Care home page after a minute, and asks only while the tab is in view", async () => {
    vi.useFakeTimers();
    answer = none;
    open("member_care", "/care", <EmergencyReviews />);
    await pass(1000);
    expect(asked).toHaveLength(1);
    answer = waiting;
    await pass(60_000);
    expect(asked).toHaveLength(2);
    expect(screen.getByText(review.reason)).toBeTruthy();
    expect(screen.queryByText(WORDS)).toBeNull();
    setVisibility("hidden");
    await pass(180_000);
    expect(asked).toHaveLength(2);
    setVisibility("visible");
    await pass(1000);
    expect(asked).toHaveLength(3);
  });

  it("shows itself after a request that hangs", async () => {
    vi.useFakeTimers();
    answer = hangs;
    open("member_care", "/care", <EmergencyReviews />);
    await pass(9000);
    answer = waiting;
    await pass(3000);
    expect(screen.getByText(review.reason)).toBeTruthy();
  });

  it("leaves the asking to the notice inside a case", async () => {
    vi.useFakeTimers();
    open("member_care", "/care/cases/one", <EmergencyReviews caseId={CASE} />);
    await pass(1000);
    expect(screen.getByText(review.reason)).toBeTruthy();
    expect(asked).toHaveLength(2);
    await pass(60_000);
    expect(asked).toHaveLength(3);
  });

  it("goes away inside a case, with the text of an open review, when the notice is refused", async () => {
    vi.useFakeTimers();
    open("member_care", "/care/cases/one", <EmergencyReviews caseId={CASE} />);
    await pass(1000);
    fireEvent.click(screen.getByRole("button", reviewButton));
    await pass(1000);
    fireEvent.change(noteField(), { target: { value: NOTE } });
    answer = failed(403);
    await pass(60_000);
    expect(asked).toHaveLength(3);
    expect(screen.queryByText(WORDS)).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(review.reason)).toBeNull();
  });

  it.each([
    ["answers the same", waiting],
    ["fails in passing", failed(500)],
    ["hangs", hangs],
  ])(
    "keeps the text of an open review while the list asks again and %s",
    async (_what, next) => {
      vi.useFakeTimers();
      open("member_care", "/care", <EmergencyReviews />);
      await pass(1000);
      fireEvent.click(screen.getByRole("button", reviewButton));
      await pass(1000);
      fireEvent.change(noteField(), { target: { value: NOTE } });
      answer = next;
      await pass(118_000);
      expect(asked.length).toBeGreaterThan(1);
      expect(noteField().value).toBe(NOTE);
    },
  );

  it("takes an open review away on a refusal", async () => {
    vi.useFakeTimers();
    open("member_care", "/care", <EmergencyReviews />);
    await pass(1000);
    fireEvent.click(screen.getByRole("button", reviewButton));
    await pass(1000);
    answer = failed(403);
    await pass(60_000);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText(review.reason)).toBeNull();
    expect(screen.getByText("Couldn’t load the reviews")).toBeTruthy();
  });
});
