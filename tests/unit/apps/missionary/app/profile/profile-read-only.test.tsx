// @vitest-environment jsdom

import { adaptForAppRouterInstance } from "next/dist/shared/lib/router/adapters";
import pagesRouter from "next/router";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import React from "react";
import { assert, afterEach, beforeEach, expect, test, vi } from "vitest";

import { DraftTestProvider } from "../../../../fixtures/retained-drafts";

// The real uploader renders its trigger; only its storage client is stubbed.

// The live preview's give button reads the router.
const { ProfilePageClient } =
  await import("../../../../../../apps/missionary/app/profile/profile-page-client");

const { getQueryClient } =
  await import("../../../../../../packages/database/providers/query-client");

const { QueryProvider } =
  await import("../../../../../../packages/database/providers/query-provider");

const fetchMock = vi.fn<typeof fetch>();

const apiProfile = {
  profile: {
    first_name: "Ada",
    last_name: "Lovelace",
    email: "ada@example.org",
    avatar_url: "",
    public_revision: {
      id: "50000000-0000-4000-8000-000000000001",
      state: "submitted",
    },
    missionary: {
      phone: "",
      location: "London",
      tagline: "Analytical engines",
      bio: "",
      cover_url: "",
      social_links: {},
    },
  },
};

function json(status: number, body: unknown) {
  return Response.json(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  getQueryClient().clear();
  fetchMock.mockImplementation(async (_input, init) =>
    init?.method === "PATCH"
      ? json(403, { error: "Access removed" })
      : json(200, apiProfile),
  );
  vi.stubGlobal("fetch", fetchMock);
  // The refused save is logged; that is expected here.
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function describedBy(element: HTMLElement) {
  return (element.getAttribute("aria-describedby") ?? "").split(/\s+/);
}

async function loseWriteAccess() {
  render(
    <DraftTestProvider>
      <AppRouterContext value={adaptForAppRouterInstance(pagesRouter)}>
        <QueryProvider>
          <ProfilePageClient />
        </QueryProvider>
      </AppRouterContext>
    </DraftTestProvider>,
  );

  const phone = await screen.findByRole<HTMLInputElement>("textbox", {
    name: "Phone",
  });

  const form = phone.form;
  assert.isNotNull(form);
  expect(phone.readOnly).toBe(false);
  expect(
    screen
      .getByRole("button", { name: "Upload photo" })
      .getAttribute("aria-disabled"),
  ).toBeNull();

  fireEvent.change(phone, { target: { value: "+1 555 0100" } });
  const save = screen.getAllByRole("button", { name: "Save changes" }).at(-1);
  assert.isDefined(save);
  fireEvent.click(save);
  const notice = await screen.findByText(/Your giving page is read-only/);
  expect(notice.id).not.toBe("");

  return { form, notice };
}

test("makes every text field read-only once write access is revoked", async () => {
  const { form } = await loseWriteAccess();

  const fields = within(form).getAllByRole<
    HTMLInputElement | HTMLTextAreaElement
  >("textbox");

  expect(fields).toHaveLength(12);

  for (const field of fields) {
    expect(field.readOnly).toBe(true);
  }

  // The kept draft is still shown.
  expect(
    within(form).getByRole<HTMLInputElement>("textbox", { name: "Phone" })
      .value,
  ).toBe("+1 555 0100");
});

test("keeps the photo uploads focusable but unusable, and says why", async () => {
  const { notice } = await loseWriteAccess();
  const openPicker = vi.spyOn(HTMLInputElement.prototype, "click");

  const avatar = screen.getByRole<HTMLButtonElement>("button", {
    name: "Upload photo",
  });

  expect(avatar.getAttribute("aria-disabled")).toBe("true");
  expect(avatar.disabled).toBe(false);
  expect(describedBy(avatar)).toContain(notice.id);
  avatar.focus();
  expect(document.activeElement).toBe(avatar);
  fireEvent.click(avatar);

  expect(screen.queryByRole("button", { name: /Cover photo/ })).toBeNull();

  const withdraw = screen.getByRole<HTMLButtonElement>("button", {
    name: "Withdraw revision",
  });

  expect(withdraw.getAttribute("aria-disabled")).toBe("true");
  expect(withdraw.disabled).toBe(false);
  expect(describedBy(withdraw)).toContain(notice.id);

  await waitFor(() => expect(openPicker).not.toHaveBeenCalled());
});

test("keeps the giving page header and preview to what the public page shows", async () => {
  render(
    <DraftTestProvider>
      <AppRouterContext value={adaptForAppRouterInstance(pagesRouter)}>
        <QueryProvider>
          <ProfilePageClient />
        </QueryProvider>
      </AppRouterContext>
    </DraftTestProvider>,
  );

  await screen.findByRole("textbox", { name: "Phone" });
  expect(
    screen.getByText("Edit what supporters can see on your giving page."),
  ).toBeTruthy();
  expect(screen.queryAllByText(/isn’t live|isn't live|not live/i)).toHaveLength(
    0,
  );

  const preview = document.querySelector<HTMLElement>(
    "[data-giving-page-preview]",
  );

  assert.isNotNull(preview);
  expect(within(preview).getByRole("heading", { level: 2 }).textContent).toBe(
    "Support this work",
  );
  expect(preview.textContent).not.toMatch(/Ada|Lovelace|AL|London/);
  expect(within(preview).getByText("Analytical engines")).toBeTruthy();
});
