// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { assert, beforeEach, afterEach, expect, test, vi } from "vitest";
import { renderWithDrafts as render } from "../../fixtures/retained-drafts";
import DonorSettingsPage from "../../../../apps/donor/app/(dashboard)/donor-dashboard/settings/page-client";

vi.mock("@asym/database/hooks", () => ({
  useDonorPortalSnapshot: () => ({
    isLoading: false,
    error: null,
    data: {
      profile: {
        displayName: "Fixture Donor",
        email: "fixture@example.test",
        phone: null,
        avatarUrl: null,
      },
      donor: {
        doNotEmail: false,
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
    },
  }),
  useUpdateDonorPortal: () => ({ isPending: false, mutateAsync: vi.fn() }),
}));

beforeEach(() => {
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
});

/** The gap utilities on an element, so two grids can be compared. */
function gaps(element: Element) {
  return [...element.classList].filter((name) => /(^|:)gap-/.test(name));
}

// Postal changes belong to the postal record's own command, so the profile
// form does not edit the mailing address.
test("offers no mailing-address editor in the profile form", () => {
  render(<DonorSettingsPage />);
  expect(screen.queryByRole("group", { name: "Mailing address" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Street address" })).toBeNull();
});

test("keeps the contact fields together and tightens only the row gap on touch phones", () => {
  render(<DonorSettingsPage />);

  const firstName = screen.getByRole("textbox", { name: "First name" });
  const phone = screen.getByRole("textbox", { name: "Phone" });
  const group = firstName.closest('[data-slot="field-group"]');
  expect(group).not.toBeNull();
  const contactGrid = firstName.closest(".grid");
  assert.isNotNull(contactGrid);
  expect(contactGrid.contains(phone)).toBe(true);
  expect(gaps(contactGrid)).toEqual(["gap-4", "pointer-coarse:max-sm:gap-y-2"]);
});

test("puts the read-only sign-in email after the fields people can edit", () => {
  render(<DonorSettingsPage />);

  const phone = screen.getByRole("textbox", { name: "Phone" });
  const email = screen.getByRole("group", { name: "Sign-in email" });
  expect(
    phone.compareDocumentPosition(email) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

// Each field is tied to its visible label by `for`/`id`, which assistive
// technology and static audits both read, not only through a wrapper.
test("ties every details field to its visible label explicitly", () => {
  render(<DonorSettingsPage />);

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
  "offers the change of sign-in e-mail under Security with the switch %s, and says so beside the address (AL-2671 N4 2c, ruling D3)",
  async (_mode, value) => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", value);

    try {
      render(<DonorSettingsPage />);
      const email = screen.getByRole("group", { name: "Sign-in email" });
      expect(email.textContent).toContain(
        "Receipts go here. Change it under Security.",
      );
      expect(email.textContent).not.toContain(
        "Your organization can change it.",
      );
      fireEvent.click(screen.getByRole("tab", { name: /security/i }));
      await expect(
        screen.findByRole("form", { name: "Change sign-in e-mail" }),
      ).resolves.toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
    }
  },
);
