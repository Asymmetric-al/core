import { expect, test } from "@playwright/test";
import type { Page, TestInfo } from "@playwright/test";

type BoneyardRouteExpectation = {
  path: string;
  skeletonName: string;
  /** Prefer role=heading when the page has a stable title */
  heading?: string;
  /**
   * Missionary capture keeps the heading in the DOM for accessibility while
   * boneyard-js hides the wrapped content during measurement.
   */
  allowHiddenHeading?: boolean;
};

/**
 * Resolve which capture surface we are testing. Prefer `project.name` from
 * `playwright.admin.config.ts` / `playwright.missionary.config.ts`, then
 * `PLAYWRIGHT_BONEYARD_TARGET=admin|missionary`, then baseURL port as a last resort.
 */
function resolveTarget(
  projectName: string | undefined,
  envTarget: string | undefined,
): "admin" | "missionary" | null {
  if (
    projectName === "admin-boneyard" ||
    projectName === "development-admin" ||
    envTarget === "admin"
  ) {
    return "admin";
  }

  if (
    projectName === "missionary-boneyard" ||
    projectName === "development-missionary" ||
    envTarget === "missionary"
  ) {
    return "missionary";
  }

  return null;
}

function getExpectation(
  projectName: string | undefined,
  baseURL: string | undefined,
): BoneyardRouteExpectation | null {
  const target = resolveTarget(
    projectName,
    process.env.PLAYWRIGHT_BONEYARD_TARGET,
  );

  if (target === "admin") {
    return {
      heading: "Contributions",
      path: "/boneyard/contributions",
      skeletonName: "admin-contributions-content",
    };
  }

  if (target === "missionary") {
    return {
      allowHiddenHeading: true,
      heading: "Tasks",
      path: "/boneyard/tasks",
      skeletonName: "missionary-tasks-list",
    };
  }

  // Fallback when running with a generic project name, by the base URL port (3030 admin, 4000 missionary).
  try {
    const url = new URL(baseURL ?? "");
    const port = url.port ? Number(url.port) : Number.NaN;

    if (port === 3030) {
      return {
        heading: "Contributions",
        path: "/boneyard/contributions",
        skeletonName: "admin-contributions-content",
      };
    }

    if (port === 4000) {
      return {
        heading: "Tasks",
        path: "/boneyard/tasks",
        skeletonName: "missionary-tasks-list",
      };
    }
  } catch {
    /* ignore */
  }

  return null;
}

function requireExpectation(testInfo: TestInfo): BoneyardRouteExpectation {
  const expectation = getExpectation(
    testInfo.project.name,
    testInfo.project.use.baseURL,
  );

  test.skip(
    !expectation,
    "Run with playwright.admin/missionary.config.ts, set PLAYWRIGHT_BONEYARD_TARGET, or use baseURL port 3030/4000.",
  );

  if (!expectation) {
    throw new Error("Missing boneyard expectation");
  }

  return expectation;
}

async function expectBoneyardHeading(
  page: Page,
  expectation: BoneyardRouteExpectation,
) {
  if (!expectation.heading) {
    return;
  }

  const heading = page.getByRole("heading", {
    name: expectation.heading,
    includeHidden: expectation.allowHiddenHeading === true,
  });

  if (expectation.allowHiddenHeading) {
    await expect(heading).toHaveCount(1);

    return;
  }

  await expect(heading).toBeVisible({ timeout: 15_000 });
}

test("boneyard capture routes render generated bone overlays", async ({
  page,
}, testInfo) => {
  const expectation = requireExpectation(testInfo);

  await page.goto(expectation.path);
  await page.waitForLoadState("domcontentloaded");
  await expectBoneyardHeading(page, expectation);

  await expect(page.getByText("This page could not be found.")).toHaveCount(0);
  // Wrapper may be `visibility:hidden` while the overlay measures (boneyard-js 1.7+);
  // assert DOM presence, then wait for painted bone layers below.
  await expect(
    page.locator(`[data-boneyard="${expectation.skeletonName}"]`),
  ).toBeAttached();

  // boneyard-js 1.7+ puts `position: relative` on the `[data-boneyard]` root;
  // `querySelector` does not match the element itself, so also check the root
  // `style` and stable overlay markers (`data-boneyard-overlay` / bone nodes).
  await page.waitForFunction(
    ({ skeletonName }) => {
      const readStyle = (element: Element) => element.getAttribute("style");
      const root = document.querySelector(`[data-boneyard="${skeletonName}"]`);

      if (!root) {
        return false;
      }

      const rootStyle = readStyle(root) ?? "";

      if (rootStyle.includes("position")) {
        return true;
      }

      if (root.querySelector("[data-boneyard-overlay]")) {
        return true;
      }

      if (root.querySelector("[data-boneyard-bone]")) {
        return true;
      }

      return root.querySelector("[style*='position']") !== null;
    },
    { skeletonName: expectation.skeletonName },
  );
});
