// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  AppRouterContext,
  LayoutRouterContext,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import { Activity, Suspense, use } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { z } from "zod";

import { WebStudioShownPage } from "../../../../apps/admin/src/cms-ui/web-studio/shell/web-studio-shown-page";

import type { ComponentProps } from "react";

afterEach(cleanup);

const router = {
  back: vi.fn<() => void>(),
  forward: vi.fn<() => void>(),
  push: vi.fn<() => void>(),
  replace: vi.fn<() => void>(),
  prefetch: vi.fn<() => void>(),
  refresh: vi.fn<() => void>(),
  bfcacheId: "",
};

const layoutOf = (visit: number) =>
  z.custom<ComponentProps<typeof LayoutRouterContext>["value"]>().parse({
    parentRenderTree: { data: { bfcacheId: visit } },
  });

function View({ content }: { content: Promise<string> }) {
  return <input aria-label={use(content)} />;
}

function KeptPage({
  content,
  hidden = false,
  visit = 1,
}: {
  content: Promise<string>;
  hidden?: boolean;
  visit?: number;
}) {
  return (
    <AppRouterContext value={router}>
      <Activity mode={hidden ? "hidden" : "visible"}>
        <LayoutRouterContext value={layoutOf(visit)}>
          <Suspense fallback={<p>Loading</p>}>
            <WebStudioShownPage>
              <View content={content} />
            </WebStudioShownPage>
          </Suspense>
        </LayoutRouterContext>
      </Activity>
    </AppRouterContext>
  );
}

async function openPage(content: Promise<string>) {
  const page = await act(async () => render(<KeptPage content={content} />));

  return {
    show: async (next: Parameters<typeof KeptPage>[0]) => {
      await act(async () => page.rerender(<KeptPage {...next} />));
    },
    words: () => page.container.innerHTML,
  };
}

test("shows a page after Back while its content is still on the way", async () => {
  const before = Promise.resolve("Title");
  const after = Promise.withResolvers<string>();
  const page = await openPage(before);

  await page.show({ content: before, hidden: true });
  await page.show({ content: after.promise });
  expect(screen.getByText("Loading")).toBeTruthy();

  await act(async () => after.resolve("Newer title"));
  expect(screen.queryByText("Loading")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Newer title" })).toBeTruthy();
});

test("keeps nothing of a page that is out of sight and starts it afresh", async () => {
  const content = Promise.resolve("Title");
  const page = await openPage(content);
  const typed = screen.getByRole("textbox", { name: "Title" });
  fireEvent.change(typed, { target: { value: "Typed" } });

  await page.show({ content, hidden: true });
  expect(page.words()).toBe("");

  await page.show({ content });
  expect(screen.getByRole("textbox", { name: "Title" })).not.toBe(typed);
  expect(screen.getByRole("textbox", { name: "Title" })).toHaveProperty(
    "value",
    "",
  );
});

test("starts afresh on another visit of the same address", async () => {
  const content = Promise.resolve("Title");
  const page = await openPage(content);
  const typed = screen.getByRole("textbox", { name: "Title" });

  await page.show({ content });
  expect(screen.getByRole("textbox", { name: "Title" })).toBe(typed);

  await page.show({ content, visit: 2 });
  expect(screen.getByRole("textbox", { name: "Title" })).not.toBe(typed);
});
