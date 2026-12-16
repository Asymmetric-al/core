import React from "react";
import { renderToString } from "react-dom/server";
import { afterAll, expect, test, vi } from "vitest";
import { PageShell } from "../../../../packages/ui/components/primitives/page-shell";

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

function html(reduce: boolean) {
  preference.matches = reduce;
  preference.dispatchEvent(new Event("change"));
  expect(renderToString(<PreferenceProbe />)).toBe(String(reduce));

  return renderToString(
    <PageShell
      title="Welcome back"
      actions={<button type="button">Act</button>}
    >
      <p>Body</p>
    </PageShell>,
  );
}

// The server can't know the visitor's motion preference, so the first client
// render must match whatever the server sent.
test("renders the page header identically with and without reduced motion", () => {
  expect(html(true)).toBe(html(false));
});
