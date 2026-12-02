/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Footer } from "../../../../packages/ui/components/public/footer";

afterEach(cleanup);

describe("public footer", () => {
  it("links only to pages that exist, once each", () => {
    render(<Footer />);
    const hrefs = screen
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(hrefs).not.toContain("/about#contact");
    // A bare /checkout has no recipient; giving starts from the directory.
    expect(hrefs).not.toContain("/checkout");
    expect(screen.getAllByRole("link", { name: /donor portal/i })).toHaveLength(
      1,
    );
  });
});
