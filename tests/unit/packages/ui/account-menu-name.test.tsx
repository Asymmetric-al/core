// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AccountMenu } from "../../../../packages/ui/components/app-shell/account-menu";

afterEach(cleanup);

function menu(props: Partial<Parameters<typeof AccountMenu>[0]> = {}) {
  render(
    <AccountMenu
      name="Jordan Hale"
      detail="jordan@example.org"
      links={[]}
      onSignOut={vi.fn<() => void>()}
      {...props}
    />,
  );

  return screen.getByTestId("account-menu");
}

describe("FR-95: the account trigger's name contains the letters it shows (WCAG 2.5.3)", () => {
  it.each([true, false])(
    "names the initials and the person, whether or not the name shows beside them (showName %s)",
    (showName) => {
      const trigger = menu({ showName });

      expect(
        screen.getByRole("button", { name: "Account menu for JH Jordan Hale" }),
      ).toBe(trigger);
      expect(trigger.hasAttribute("aria-label")).toBe(false);
    },
  );

  it("keeps the person's name for assistive technology where the name never shows", () => {
    menu({ showName: false });

    const name = screen.getByText("Jordan Hale");

    expect(name.classList).toContain("sr-only");
    expect(name.classList).not.toContain("hidden");
  });

  it("keeps the person's name for assistive technology on screens too narrow to show it", () => {
    menu();

    const name = screen.getByText("Jordan Hale");

    expect(name.className).toContain("max-lg:sr-only");
    expect(name.classList).not.toContain("hidden");
  });

  it("still opens the menu that signs the person out", async () => {
    const onSignOut = vi.fn<() => void>();

    fireEvent.click(menu({ onSignOut }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));
    expect(onSignOut).toHaveBeenCalledOnce();
  });
});
