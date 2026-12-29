import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

const LEAST = 24;

const ASSISTANT_REQUEST =
  /\/eve\b|\/api\/(?:ai|chat|assistant)|gateway\.ai|anthropic|openai/i;

const ASSISTANT_NAME = /\b(?:Eve|AI)\b|assistant/i;

declare global {
  interface Window {
    noteName: (name: string) => void;
  }
}

export async function watchAssistant(page: Page) {
  const asked: string[] = [];
  const named = new Set<string>();

  const note = (address: string) => {
    if (ASSISTANT_REQUEST.test(address)) {
      asked.push(address);
    }
  };

  page.on("request", (request) => {
    note(request.url());
  });
  page.on("websocket", (socket) => {
    note(socket.url());
  });

  await page.exposeFunction("noteName", (name: string) => {
    named.add(name);
  });
  await page.addInitScript(() => {
    const pressed =
      "a, button, summary, h1, h2, h3, h4, h5, h6, [role=button], [role=link], [role=tab], [role=menuitem]";

    const known = new Set<string>();

    const look = () => {
      for (const element of document.querySelectorAll(
        `${pressed}, section, aside, nav, form, dialog, iframe, input, textarea, [role], [aria-label], [aria-labelledby], [title]`,
      )) {
        const labels = element.getAttribute("aria-labelledby") ?? "";

        for (const given of [
          ...labels
            .split(/\s+/)
            .map(
              (id) =>
                document.querySelector(`[id="${CSS.escape(id)}"]`)?.textContent,
            ),
          ...["aria-label", "title", "placeholder"].map((attribute) =>
            element.getAttribute(attribute),
          ),
          element.matches(pressed) ? element.textContent : null,
        ]) {
          const name = given?.trim() ?? "";

          if (name !== "" && !known.has(name)) {
            known.add(name);
            window.noteName(name);
          }
        }
      }
    };

    new MutationObserver(look).observe(document, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
  });

  return {
    asked,
    named,
    offered: () => [...named].filter((name) => ASSISTANT_NAME.test(name)),
  };
}

const smallTargets = async (page: Page) =>
  await page.evaluate((least) => {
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
            ...document.querySelectorAll(
              `label[for="${CSS.escape(control.id)}"]`,
            ),
          ].map((label) => label.getBoundingClientRect());

    const layers = `main, ${["listbox", "dialog", "alertdialog", "menu"].map((role) => `[role=${role}]`).join(",")}`;
    const shown = document.querySelectorAll(layers);

    const found = new Set(
      [...shown].flatMap((root) => [...root.querySelectorAll(controls)]),
    );

    const targets = [...found].flatMap((control) => {
      if (!isOffered(control)) {
        return [];
      }

      const box = control.getBoundingClientRect();

      return [
        {
          control,
          layer: control.closest(layers),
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
          other.layer !== target.layer ||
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

export async function smallControls(
  page: Page,
  opened?: Locator,
): Promise<string[]> {
  const given = page.viewportSize();
  const found: string[] = [];

  for (const width of [1280, 768, 320]) {
    await page.setViewportSize({ width, height: 800 });

    if (opened !== undefined) {
      await expect(opened, `open at ${width} px`).toBeVisible();
    }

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

export const controls = async (page: Page) =>
  await page.evaluate(() => {
    const found = document.querySelectorAll(
      `main :is(a[href], button, input, select, textarea, summary, [contenteditable], [role=gridcell][tabindex], ${["button", "checkbox", "combobox", "link", "menuitem", "radio", "switch", "textbox"].map((role) => `[role=${role}]`).join(",")})`,
    );

    return [...found].flatMap((control) => {
      if (
        control.closest('nav[aria-label="Steps of this import"]') !== null ||
        control.closest("[aria-hidden=true]") !== null ||
        !control.checkVisibility()
      ) {
        return [];
      }

      const label = control.getAttribute("aria-labelledby") ?? "";

      return [
        control.getAttribute("aria-label") ??
          document.querySelector(`[id="${CSS.escape(label)}"]`)?.textContent ??
          control.textContent,
      ];
    });
  });

export async function expectNoErrorOn(control: Locator, says: RegExp) {
  await expect(control).toBeVisible();
  await expect(control).not.toHaveAttribute("aria-invalid", "true");
  await expect(control).not.toHaveAccessibleDescription(says);
}

export async function expectErrorOn(control: Locator, says: RegExp) {
  await expect(control).toHaveAttribute("aria-invalid", "true");
  await expect(control).toHaveAccessibleDescription(says);
}
