/** @vitest-environment jsdom */
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import SolidPublicLayout from "../../../../apps/donor/app/(public)/(solid)/layout";

it("the (solid) layout renders one focusable main around its page, and its skip link names that main in the same render", () => {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    <SolidPublicLayout>
      <p data-testid="route-child">Route content</p>
    </SolidPublicLayout>,
  );

  const mains = container.querySelectorAll("main");
  expect(mains).toHaveLength(1);
  const main = mains[0]!;
  expect(main.id).toBe("main-content");
  expect(main.getAttribute("tabindex")).toBe("-1");
  expect(main.querySelector('[data-testid="route-child"]')).not.toBeNull();

  const skipLinks = [...container.querySelectorAll("a")].filter(
    (link) => link.textContent === "Skip to main content",
  );
  expect(skipLinks).toHaveLength(1);
  const href = skipLinks[0]!.getAttribute("href") ?? "";
  expect(href.startsWith("#")).toBe(true);
  expect(container.querySelectorAll(`[id="${href.slice(1)}"]`)).toHaveLength(1);
  expect(container.querySelector(`[id="${href.slice(1)}"]`)).toBe(main);
});
