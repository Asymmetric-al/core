// @vitest-environment jsdom

import { getQueryClient } from "../../../../packages/database/providers/query-client";
import { QueryClientProvider } from "../../../../packages/database/node_modules/@tanstack/react-query/build/modern/index.js";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { assert, beforeEach, afterEach, expect, test, vi } from "vitest";
import { renderWithDrafts as render } from "../../fixtures/retained-drafts";
import DonorSettingsPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/settings/page-client";

const unexpected: string[] = [];

function showSettings() {
  const client = getQueryClient();
  client.setQueryDefaults(["donor", "portal"], {
    staleTime: Infinity,
    retry: false,
  });
  client.setQueryData(["donor", "portal"], {
    profile: {
      displayName: "Fixture Donor",
      email: "fixture@example.test",
      phone: null,
      avatarUrl: null,
    },
    donor: {
      doNotEmail: false,
      newsOptOut: false,
      givingPreferences: {},
      address: {
        street: "12 Elm St",
        street2: "",
        city: "Portland",
        state: "OR",
        zip: "97201",
        country: "",
      },
    },
  });

  return render(
    <QueryClientProvider client={client}>
      <DonorSettingsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", async (path: string) => {
    if (path === "/api/auth/session?profile=1") {
      return Response.json({ user: { id: "donor", email: null } });
    }

    if (path === "/api/auth/account-closure") {
      return Response.json({ available: false });
    }

    unexpected.push(path);
    throw new Error(path);
  });
  vi.stubGlobal("innerWidth", 800);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
  getQueryClient().clear();

  if (unexpected.length > 0) {
    throw new Error(`Unexpected requests: ${unexpected.splice(0).join(", ")}`);
  }
});

/** The gap utilities on an element, so two grids can be compared. */
function gaps(element: Element) {
  return [...element.classList].filter((name) => /(^|:)gap-/.test(name));
}

// Postal changes belong to the postal record's own command, so the profile
// form does not edit the mailing address.
test("offers no mailing-address editor in the profile form", () => {
  showSettings();
  expect(screen.queryByRole("group", { name: "Mailing address" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Street address" })).toBeNull();
});

test("keeps the contact fields together and tightens only the row gap on touch phones", () => {
  showSettings();

  const firstName = screen.getByRole("textbox", { name: "First name" });
  const phone = screen.getByRole("textbox", { name: "Phone" });
  const group = firstName.closest('[data-slot="field-group"]');
  expect(group).not.toBeNull();
  const contactGrid = firstName.closest(".grid");
  assert.isNotNull(contactGrid);
  expect(contactGrid.contains(phone)).toBe(true);
  expect(gaps(contactGrid)).toEqual(["gap-4", "pointer-coarse:max-sm:gap-y-2"]);
});

test("puts the read-only sign-in email after the editable fields and never substitutes a contact", async () => {
  showSettings();

  const phone = screen.getByRole("textbox", { name: "Phone" });
  const email = screen.getByRole("group", { name: "Sign-in email" });
  expect(
    phone.compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(email.textContent).toContain("Loading…");
  await screen.findByText("Unavailable");
  expect(email.textContent).not.toContain("fixture@example.test");
});

// Each field is tied to its visible label by `for`/`id`, which assistive
// technology and static audits both read, not only through a wrapper.
test("ties every details field to its visible label explicitly", () => {
  showSettings();

  for (const name of ["First name", "Last name", "Phone"]) {
    const field = screen.getByRole("textbox", { name });
    expect(field.id, name).toMatch(/^settings-/);
    const label = document.querySelector(`label[for="${field.id}"]`);
    expect(label?.textContent, name).toBe(name);
  }
});

test.each([
  ["on", "1"],
  ["off", ""],
])(
  "offers the change of sign-in email under Security with the switch %s, and says so beside the address (AL-2671 N4 2c, ruling D3)",
  async (_mode, value) => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);

    try {
      showSettings();
      const email = screen.getByRole("group", { name: "Sign-in email" });
      expect(email.textContent).toContain("Change it under Security.");
      expect(email.textContent).not.toContain(
        "Your organization can change it.",
      );
      fireEvent.click(screen.getByRole("tab", { name: /security/i }));
      await expect(
        screen.findByRole("form", { name: "Change sign-in email" }),
      ).resolves.toBeTruthy();
      expect(
        screen.getByRole("heading", { name: "Sign-in email" }),
      ).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
