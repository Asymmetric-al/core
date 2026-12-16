import React from "react";
import { renderToString } from "react-dom/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import { DemoOnlyLoginCard } from "../../../../packages/ui/components/auth/DemoOnlyLoginCard";
import { FullLoginCard } from "../../../../packages/ui/components/auth/FullLoginCard";

import { useReducedMotion } from "@asym/lib/motion";

const preference = vi.hoisted(() => {
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("window", { matchMedia: () => media });

  return media;
});

afterAll(() => vi.unstubAllGlobals());

function PreferenceProbe() {
  const reduced = useReducedMotion();

  return String(reduced);
}

function html(reduce: boolean, card: React.ReactElement) {
  preference.matches = reduce;
  preference.dispatchEvent(new Event("change"));
  expect(renderToString(<PreferenceProbe />)).toBe(String(reduce));

  return renderToString(card);
}

const full = (
  <FullLoginCard
    title="Sign in"
    email=""
    password=""
    onEmailChange={() => {}}
    onPasswordChange={() => {}}
    onSubmit={() => {}}
  />
);

describe("sign-in cards hydrate the same way for every motion preference", () => {
  // The server can't know the visitor's motion preference, so the first
  // client render must match whatever the server sent.
  it("renders the full sign-in card identically with and without reduced motion", () => {
    expect(html(true, full)).toBe(html(false, full));
  });

  it("renders the demo sign-in card identically with and without reduced motion", () => {
    const demo = <DemoOnlyLoginCard title="Sign in" onDemoLogin={() => {}} />;
    expect(html(true, demo)).toBe(html(false, demo));
  });
});
