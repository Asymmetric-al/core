/** @vitest-environment jsdom */

import { execFileSync } from "node:child_process";

import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

import { MotionProvider } from "../../../../packages/lib/motion-provider";
import { MotionPreset } from "../../../../packages/ui/components/primitives/motion-preset";

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const ANSWER = "Every gift is received and receipted.";

let root: Root | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("hydrates server-rendered motion markup under reduced motion with no recoverable error and no hydration warning", async () => {
  const container = document.createElement("div");
  container.innerHTML = execFileSync(
    "bun",
    [
      "-e",
      `
    import React from "react";
    import { renderToString } from "react-dom/server";
    import { MotionProvider } from "./packages/lib/motion-provider.tsx";
    import { MotionPreset } from "./packages/ui/components/primitives/motion-preset.tsx";
    console.log(renderToString(React.createElement(MotionProvider, null, React.createElement(MotionPreset, { className: "answer", fade: true, slide: { direction: "up", offset: 8 }, inView: false }, ${JSON.stringify(ANSWER)}))));
  `,
    ],
    { cwd: process.cwd(), encoding: "utf-8" },
  ).trim();
  const serverAnswer = container.querySelector(".answer");
  expect(serverAnswer?.textContent).toBe(ANSWER);
  expect(serverAnswer?.getAttribute("style")).toMatch(/opacity:\s*0/);
  expect(serverAnswer?.getAttribute("style")).toMatch(/transform/);

  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion)",
    media: query,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
  );
  const errors: unknown[] = [];
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => {
    root = hydrateRoot(
      container,
      <MotionProvider>
        <MotionPreset
          className="answer"
          fade
          slide={{ direction: "up", offset: 8 }}
          inView={false}
        >
          {ANSWER}
        </MotionPreset>
      </MotionProvider>,
      {
        onRecoverableError: (error) => {
          errors.push(error);
        },
      },
    );
  });
  expect(errors).toEqual([]);
  expect(
    consoleError.mock.calls
      .map((args) => args.join(" "))
      .filter((message) =>
        /hydrated|hydration|server rendered|didn't match/i.test(message),
      ),
  ).toEqual([]);
  expect(container.querySelector(".answer")).toBe(serverAnswer);
});
