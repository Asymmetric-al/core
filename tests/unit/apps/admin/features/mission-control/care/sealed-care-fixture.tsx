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
} from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { SealedCareCase } from "@asym/database/sealed-care";

export const CASE = "00000000-0000-4000-8000-0000000000c1";
export const WORKER = "00000000-0000-4000-8000-0000000000d1";
const LEAD = "00000000-0000-4000-8000-0000000000e1";
export const OTHER = "00000000-0000-4000-8000-0000000000e2";
export const USE = "00000000-0000-4000-8000-0000000000f1";
export const AT = "2026-12-24T10:00:00.000Z";
export const NOTE = "Lantern-word: first conversation.";

export const REASON =
  "She called in tears and nobody on the team can be reached.";

export const API = "/api/admin/member-care";

export const sealed: SealedCareCase = {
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

export const answers = new Map<
  string,
  (request: Request) => Response | Promise<Response>
>();

export const sent = vi.fn<(call: string, body: unknown) => void>();
export const push = vi.fn<(href: string) => void>();

export const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  push,
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  bfcacheId: "admin",
};

export function answer(call: string, body: unknown, status = 200) {
  answers.set(call, () => Response.json(body, { status }));
}

export function show(ui: React.ReactNode) {
  render(
    <QueryProvider>
      <AppRouterContext.Provider value={router}>{ui}</AppRouterContext.Provider>
    </QueryProvider>,
  );
}

export const comeBack = () =>
  act(() => {
    window.dispatchEvent(new Event("visibilitychange"));
  });

export const kept = () =>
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

export function write(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

export const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

export async function retryTwiceOnRefusal(read: string, retry: HTMLElement) {
  answers.set(read, () => {
    answer(read, { error: "x" }, 500);

    return Response.json({ error: "Forbidden" }, { status: 403 });
  });
  act(() => {
    retry.click();
    retry.click();
  });
  await waitFor(() => expect(getQueryClient().isFetching()).toBe(0));
}

export const read = `GET ${API}/emergency-access/reviews`;
export const send = `POST ${API}/emergency-access/reviews/${USE}`;

export const review = {
  id: USE,
  person_name: "Ode Outsider",
  reason: REASON,
  started_at: AT,
  ends_at: AT,
  case_id: null,
  case_purpose: null,
  taken_over: null,
};

export const participant = {
  ...review,
  case_id: CASE,
  case_purpose: "Loss",
  taken_over: false,
};

export const takenOver = { ...participant, taken_over: true };

export function setupSealedCare() {
  configure({ asyncUtilTimeout: 10_000 });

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

      return await found(request);
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
}
