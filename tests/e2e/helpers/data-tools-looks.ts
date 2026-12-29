import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

const LEAST = 24;

const ASSISTANT_REQUEST =
  /\/eve\b|\/api\/(?:ai|chat|assistant)|gateway\.ai|anthropic|openai/i;

const ASSISTANT_NAME = /\bEve\b|assistant/i;

export function watchAssistant(page: Page) {
  const asked: string[] = [];

  page.on("request", (request) => {
    if (ASSISTANT_REQUEST.test(request.url())) {
      asked.push(request.url());
    }
  });

  return {
    asked,
    offered: page
      .getByRole("button", { name: ASSISTANT_NAME })
      .or(page.getByRole("link", { name: ASSISTANT_NAME }))
      .or(page.getByRole("complementary", { name: ASSISTANT_NAME }))
      .or(page.getByRole("dialog", { name: ASSISTANT_NAME })),
  };
}

const smallTargets = async (page: Page) =>
  await page.locator("main").evaluate((main, least) => {
    const controls = [
      "a[href]",
      "button",
      "summary",
      "input:not([type=hidden])",
      "select",
      "textarea",
      ...[
        "button",
        "checkbox",
        "combobox",
        "gridcell",
        "link",
        "menuitem",
        "option",
        "radio",
        "switch",
        "tab",
      ].map((role) => `[role=${role}]`),
    ].join(",");

    const isOffered = (control: Element) =>
      control.checkVisibility({
        opacityProperty: true,
        visibilityProperty: true,
      }) &&
      !control.matches(":disabled") &&
      control.closest("[aria-hidden=true], [inert]") === null &&
      (control.getAttribute("role") !== "gridcell" ||
        control.hasAttribute("tabindex"));

    const isLarge = ({ width, height }: DOMRect) =>
      width >= least && height >= least;

    const isInSentence = (control: Element) =>
      getComputedStyle(control).display === "inline" &&
      [...(control.parentElement?.childNodes ?? [])].some(
        (node) =>
          node.nodeType === Node.TEXT_NODE && node.textContent?.trim() !== "",
      );

    const labelsOf = (control: Element) =>
      control.id === ""
        ? []
        : [
            ...main.querySelectorAll(`label[for="${CSS.escape(control.id)}"]`),
          ].map((label) => label.getBoundingClientRect());

    const targets = [...main.querySelectorAll(controls)].flatMap((control) => {
      if (!isOffered(control)) {
        return [];
      }

      const box = control.getBoundingClientRect();

      return [
        {
          control,
          box,
          large: [box, ...labelsOf(control)].some((each) => isLarge(each)),
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
        },
      ];
    });

    const isCrowded = (target: (typeof targets)[number]) =>
      targets.some((other) => {
        if (
          other === target ||
          other.control.contains(target.control) ||
          target.control.contains(other.control)
        ) {
          return false;
        }

        const { box } = other;

        const toBox = Math.hypot(
          Math.max(box.left - target.x, 0, target.x - box.right),
          Math.max(box.top - target.y, 0, target.y - box.bottom),
        );

        return (
          toBox < least / 2 ||
          (!isLarge(box) &&
            Math.hypot(other.x - target.x, other.y - target.y) < least)
        );
      });

    return {
      measured: targets.length,
      small: targets.flatMap((target) => {
        const { control, box, large } = target;

        if (large || isInSentence(control) || !isCrowded(target)) {
          return [];
        }

        const name =
          control.getAttribute("aria-label") ?? control.textContent?.trim();

        return [
          `${control.tagName.toLowerCase()} "${name}" ${Math.round(box.width)} by ${Math.round(box.height)}`,
        ];
      }),
    };
  }, LEAST);

export async function smallControls(page: Page): Promise<string[]> {
  const given = page.viewportSize();
  const found: string[] = [];

  for (const width of [1280, 768, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const { measured, small } = await smallTargets(page);

    if (measured === 0) {
      throw new Error(`No control was found at ${width} px.`);
    }

    found.push(...small.map((control) => `${width} px: ${control}`));
  }

  if (given !== null) {
    await page.setViewportSize(given);
  }

  return found;
}

export async function expectErrorOn(control: Locator, says: RegExp) {
  await expect(control).toHaveAttribute("aria-invalid", "true");
  await expect(control).toHaveAccessibleDescription(says);
}
