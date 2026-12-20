// @vitest-environment jsdom

import { servePartners } from "./layout-shell";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import React, { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";

import { QueryClientProvider } from "../../../../apps/missionary/node_modules/@tanstack/react-query/build/modern/index.js";
import { DonorsPageDetail } from "../../../../apps/missionary/app/donors/donors-page-detail";
import {
  DonorsPageViewProvider,
  useDonorsPageViewFields,
} from "../../../../apps/missionary/app/donors/use-donors-page-view";

import type { Donor } from "../../../../apps/missionary/app/donors/donor-types";

const { ProfileHeaderActions, SocialIcon, UnsavedChangesBar } =
  await import("../../../../apps/missionary/app/profile/profile-primitives");

const { ErrorState } =
  await import("../../../../apps/missionary/app/donors/donors-page-states");

const { DonorTasks } =
  await import("../../../../apps/missionary/app/donors/donor-tasks");

const OPERABLE = "a[href], button, input, select, textarea, summary, [role]";

function inertStops() {
  return [
    ...document.body.querySelectorAll<HTMLElement>('[tabindex="0"]'),
  ].filter((element) => !element.matches(OPERABLE));
}

function stopName(element: HTMLElement) {
  const labelledBy = element.getAttribute("aria-labelledby");
  const label = labelledBy ? document.querySelector(`#${labelledBy}`) : element;

  return `${element.tagName} ${label?.textContent?.trim()}`;
}

function tabOrder() {
  return [
    ...document.body.querySelectorAll<HTMLElement>(
      'button, a[href], input, [tabindex="0"]',
    ),
  ].flatMap((element) =>
    element.tabIndex >= 0 && !element.matches(":disabled")
      ? [stopName(element)]
      : [],
  );
}

if (!Reflect.has(Element.prototype, "scrollIntoView")) {
  Element.prototype.scrollIntoView = () => {};
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("giving page Save", () => {
  function Page({
    hasChanges,
    isSaving = false,
  }: {
    hasChanges: boolean;
    isSaving?: boolean;
  }) {
    const header = useRef<HTMLDivElement>(null);

    return (
      <>
        <div ref={header} tabIndex={-1}>
          <ProfileHeaderActions
            hasChanges={hasChanges}
            isSaving={isSaving}
            saveSuccess={false}
            onDiscard={() => {}}
            form="profile-form"
          />
        </div>
        <form id="profile-form" tabIndex={-1} />
        {hasChanges ? (
          <UnsavedChangesBar returnFocusTo={header}>
            <ProfileHeaderActions
              hasChanges={hasChanges}
              isSaving={isSaving}
              saveSuccess={false}
              onDiscard={() => {}}
              form="profile-form"
            />
          </UnsavedChangesBar>
        ) : null}
      </>
    );
  }

  it("adds no stop while Save is disabled", () => {
    render(<Page hasChanges={false} />);
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      true,
    );
    expect(inertStops()).toEqual([]);
    expect(tabOrder()).toEqual([]);
  });

  it("goes straight from Discard to Save in both copies", () => {
    render(<Page hasChanges />);
    expect(inertStops()).toEqual([]);
    expect(tabOrder()).toEqual([
      "BUTTON Discard",
      "BUTTON Save changes",
      "BUTTON Discard",
      "BUTTON Save changes",
    ]);
  });

  it("keeps a pending Save in place without a wrapper stop", () => {
    const view = render(
      <ProfileHeaderActions
        hasChanges
        isSaving
        saveSuccess={false}
        onDiscard={() => {}}
        onSave={() => {}}
      />,
    );

    const pending = screen.getByRole("button", { name: "Saving…" });
    expect(pending.getAttribute("aria-disabled")).toBe("true");
    pending.focus();
    expect(document.activeElement).toBe(pending);
    expect(inertStops()).toEqual([]);
    view.unmount();
  });

  it("saves once per activation through the real button", () => {
    const onSave = vi.fn();
    render(
      <ProfileHeaderActions
        hasChanges
        isSaving={false}
        saveSuccess={false}
        onDiscard={() => {}}
        onSave={onSave}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(onSave).toHaveBeenCalledOnce();
  });
});

test("a giving page social icon is not a Tab stop", () => {
  render(<SocialIcon platform="instagram" url="https://example.test/sam" />);
  expect(inertStops()).toEqual([]);
});

test("the partner list error adds no stop before Try again", () => {
  render(<ErrorState message="Fixture failure" onRetry={() => {}} />);
  expect(inertStops()).toEqual([]);
  expect(tabOrder()).toEqual(["BUTTON Try again"]);
});

describe("partner tasks", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", async (path: string) => {
      if (path === "/api/auth/session?profile=1") {
        return Response.json({
          user: { id: "user-fixture", email: null },
          profile: {
            id: "missionary-fixture",
            user_id: "user-fixture",
            email: null,
            first_name: null,
            last_name: null,
            display_name: null,
            avatar_url: null,
          },
        });
      }

      if (path === "/api/missionary/tasks?donorId=donor-anna") {
        return Response.json({
          tasks: [
            { id: "task-anna", title: "Call Anna", status: "not_started" },
            {
              id: "task-cara",
              title: "Thank Cara",
              status: "completed",
              completed_at: "2026-10-03T00:00:00.000Z",
            },
          ].map((task, index) => ({
            ...task,
            task_type: "call",
            donor_id: "donor-anna",
            priority: "none",
            sort_key: index,
            is_auto_generated: false,
            created_at: "2026-10-01T00:00:00.000Z",
            updated_at: "2026-10-01T00:00:00.000Z",
          })),
        });
      }

      throw new Error(`Unexpected request ${path}`);
    });
  });

  it("completion checkboxes add no wrapper stop", async () => {
    render(<DonorTasks donorId="donor-anna" donorName="Anna" />);
    await screen.findByRole("checkbox", { name: "Mark Call Anna complete" });
    await screen.findByRole("checkbox", { name: "Mark Thank Cara complete" });
    expect(inertStops()).toEqual([]);
  });
});

describe("partner detail", () => {
  const partner: Donor = {
    id: "donor-1",
    name: "Partner One",
    initials: "PO",
    type: "Individual",
    status: "Active",
    total_given: 100,
    last_gift_date: null,
    last_gift_amount: null,
    frequency: "One-time",
    email: "partner@example.test",
    phone: "555-0100",
    preferred_contact: "email",
    location: "Test City",
    website: "example.test",
    address: { street: "1 Main St", city: "Test City" },
    joined_date: "2026-01-01T00:00:00.000Z",
    tags: [],
    score: 0,
    activities: [],
    recurring_donations: [],
    has_active_pledge: false,
    is_anonymous: false,
  };

  function Select() {
    const view = useDonorsPageViewFields();

    return (
      <button type="button" onClick={() => view.donors.selectById("donor-1")}>
        Select partner
      </button>
    );
  }

  beforeEach(() => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
  });

  it("actions, Post and contact links add no wrapper stop", async () => {
    await act(async () => {
      render(
        <QueryClientProvider
          client={servePartners("missionary-1", [partner], () =>
            Response.json({ tasks: [], support: [] }),
          )}
        >
          <DonorsPageViewProvider>
            <Select />
            <DonorsPageDetail />
          </DonorsPageViewProvider>
        </QueryClientProvider>,
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Select partner" }));

    expect(
      screen.getByRole("link", { name: "Call", exact: true }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Email", exact: true }),
    ).toBeTruthy();
    await expect(
      screen.findByRole("button", { name: /Post/ }),
    ).resolves.toBeTruthy();
    expect(inertStops()).toEqual([]);

    fireEvent.click(screen.getByRole("tab", { name: "Contact" }));
    await screen.findByRole("link", { name: "Open partner website" });
    expect(
      screen.getByRole("link", { name: "Open partner address in maps" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Edit/ })).toBeTruthy();
    expect(inertStops()).toEqual([]);
  });
});
