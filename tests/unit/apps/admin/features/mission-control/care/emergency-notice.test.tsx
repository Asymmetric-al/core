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

let answer: () => Response;
let asked: Headers[] = [];
let visibility: DocumentVisibilityState = "visible";

const waiting = () => Response.json({ reviews: [review] });
const none = () => Response.json({ reviews: [] });

const failed = (status: number) => () =>
  Response.json({ error: "x" }, { status });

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

    return answer();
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
    expect(screen.queryByText(WORDS)).toBeNull();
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
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Review access by Ode Outsider",
      }),
    );
    fireEvent.change(await screen.findByLabelText("What did you find or do?"), {
      target: { value: "I spoke with Ode." },
    });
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
