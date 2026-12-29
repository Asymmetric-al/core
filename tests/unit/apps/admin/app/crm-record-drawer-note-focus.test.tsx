// @vitest-environment jsdom
// @vitest-environment-options {"url": "http://localhost/crm"}

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { z } from "zod";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  onTestFinished,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { CrmRecord } from "../../../../../apps/admin/app/(app)/crm/types";
import type { ComponentType } from "react";

/**
 * Save note in the CRM record drawer keeps keyboard focus: a natively
 * disabled submit button drops focus to the page, so focus waits on the busy
 * note form, then returns to Save after a failure or to the emptied note box
 * after a save.
 */

type DrawerProps = {
  contact: CrmRecord;
  onClose: () => void;
  onOpenGift: (donationId: string) => void;
};

const contact: CrmRecord = {
  id: "donor-theodore",
  recordType: "person" as const,
  orgType: null,
  detailsWithheld: false,
  displayName: "Theodore Lindqvist",
  title: null,
  primaryOrganization: null,
  primaryContactLine: null,
  location: null,
  lifecycleStatus: "active",
  lastGiftAt: null,
  lifetimeGiving: 0,
  fundsGivenToSummary: null,
  lastTouchAt: null,
  nextTaskSummary: null,
  portalAccessLabel: "linked",
  linkedAuthUserId: null,
  tags: [],
  assignedMissionaryName: null,
  avatarUrl: null,
  email: null,
  phone: null,
  notesPreview: null,
  createdAt: "2017-10-29T14:20:00.000Z",
  updatedAt: "2026-10-31T16:07:00.000Z",
  activities: [],
};

let DetailDrawer: ComponentType<DrawerProps>;

function expectFocusKept() {
  const active = document.activeElement;
  expect(active).not.toBe(document.body);
  expect(active?.matches(":disabled")).toBe(false);
}

async function startSave() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  const request = Promise.withResolvers<Response>();
  const loading = Promise.withResolvers<undefined>();

  const reads = new Set([
    "/api/admin/crm/records/donor-theodore",
    "/api/admin/crm/table-preferences?tableId=crm.giftHistory",
    "/api/admin/crm/table-preferences/views?tableId=crm.giftHistory",
  ]);

  const notes: unknown[] = [];
  const unexpected: string[] = [];
  let resetPending: (() => void) | undefined;

  const unsubscribe = client.getMutationCache().subscribe((event) => {
    if (event.type === "observerAdded") {
      resetPending = () => event.observer.reset();
    }
  });

  vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
    if ((init.method ?? "GET") === "GET" && reads.delete(path)) {
      return loading.promise.then(() =>
        Response.json({ error: "Record unavailable" }, { status: 404 }),
      );
    }

    if (
      path === "/api/admin/crm/notes" &&
      init.method === "POST" &&
      notes.length === 0
    ) {
      const note: unknown = JSON.parse(z.string().parse(init.body));
      notes.push(note);

      return request.promise;
    }

    unexpected.push(path);
    throw new Error(`Unexpected CRM request ${path}`);
  });
  onTestFinished(() => {
    unsubscribe();
    client.clear();
    vi.unstubAllGlobals();
    expect(unexpected, unexpected.join(",")).toEqual([]);
  });
  const onClose = vi.fn<() => void>();
  const onOpenGift = vi.fn<() => void>();

  render(
    <QueryClientProvider client={client}>
      <DetailDrawer
        contact={contact}
        onClose={onClose}
        onOpenGift={onOpenGift}
      />
    </QueryClientProvider>,
  );
  const dialog = screen.getByRole("dialog", { name: "Theodore Lindqvist" });
  // Let the sheet place its initial focus before the press.
  await waitFor(() =>
    expect(dialog.contains(document.activeElement)).toBe(true),
  );

  const field =
    within(dialog).getByLabelText<HTMLTextAreaElement>("Add a note");

  fireEvent.change(field, { target: { value: "Called to thank him." } });
  const save = within(dialog).getByRole("button", { name: "Save note" });
  const form = save.closest("form");

  if (!form) {
    throw new Error("note form not found");
  }

  save.focus();
  fireEvent.click(save);
  await waitFor(() =>
    expect(notes).toEqual([
      expect.objectContaining({
        body: "Called to thank him.",
        linkedRecordId: contact.id,
        linkedRecordType: "donor_profile",
      }),
    ]),
  );
  await waitFor(() => expect(form.getAttribute("aria-busy")).toBe("true"));

  function reset() {
    if (!resetPending) {
      throw new Error("Missing pending note");
    }

    resetPending();
  }

  function resolve() {
    request.resolve(Response.json({ note: { id: "note-1" } }, { status: 201 }));
    loading.resolve(undefined);
  }

  return { field, form, request, save, reset, resolve };
}

describe("CRM record drawer note focus", () => {
  beforeAll(async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-anon-key";
    ({ DetailDrawer } =
      await import("../../../../../apps/admin/app/(app)/crm/detail-drawer"));
  }, 120_000);

  beforeEach(() => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((media: string) => ({
        matches: false,
        media,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    if (!("getAnimations" in Element.prototype)) {
      Object.defineProperty(Element.prototype, "getAnimations", {
        configurable: true,
        writable: true,
        value: () => [],
      });
    }
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("parks focus on the busy note form while the note saves", async () => {
    const { form, save } = await startSave();

    expect(save.hasAttribute("disabled")).toBe(true);
    expect(document.activeElement).toBe(form);
    expect(form.getAttribute("aria-busy")).toBe("true");
    expectFocusKept();
  });

  it("returns focus to Save note when the save fails", async () => {
    const { form, request, save } = await startSave();
    expect(document.activeElement).toBe(form);

    await act(async () => {
      request.reject(new Error("Network down"));
    });
    await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
    expect(document.activeElement).toBe(save);
    expect(form.getAttribute("aria-busy")).not.toBe("true");
  });

  it("moves focus to the emptied note box after a save", async () => {
    const { field, form, resolve } = await startSave();
    expect(document.activeElement).toBe(form);

    await act(async () => {
      resolve();
    });
    expect(field.value).toBe("");

    expect(document.activeElement).toBe(field);
  });

  it("moves focus to the note box when the save settles before the box clears", async () => {
    const { field, form, resolve, save, reset } = await startSave();
    expect(document.activeElement).toBe(form);

    act(reset);
    await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
    expect(document.activeElement).toBe(save);
    expect(field.value).toBe("Called to thank him.");
    await act(async () => {
      resolve();
    });

    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
  });
});
