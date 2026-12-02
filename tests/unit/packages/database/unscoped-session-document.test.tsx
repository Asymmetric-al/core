// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const reload = vi.hoisted(() => vi.fn());
vi.mock("../../../../packages/database/document-reload", async (original) => ({
  ...(await original<object>()),
  reloadDocument: reload,
}));
const baseline = "original-session-signal";
beforeEach(() => {
  vi.resetModules();
  reload.mockReset();
  document.cookie = "asym-session=" + baseline + "; path=/";
});
afterEach(() => {
  cleanup();
  document.cookie = "asym-session=; max-age=0; path=/";
});
it("retires a document with no tenant on sign-out and refuses subsequent own-API sends", async () => {
  const { SessionDocument, readDocumentScopeForSend } =
    await import("../../../../packages/database/document-scope");
  render(
    <SessionDocument signal={baseline}>
      <p>Private chooser</p>
    </SessionDocument>,
  );
  expect(readDocumentScopeForSend().kind).toBe("unscoped");
  document.cookie = "asym-session=; max-age=0; path=/";
  act(() => window.dispatchEvent(new Event("focus")));
  expect(screen.queryByText("Private chooser")).toBeNull();
  expect(readDocumentScopeForSend().kind).toBe("retired");
  expect(reload).toHaveBeenCalledTimes(1);
});
it("rejects the server's stale session before showing the enrolment screen", async () => {
  document.cookie = "asym-session=another; path=/";
  const { SessionDocument, readDocumentScopeForSend } =
    await import("../../../../packages/database/document-scope");
  render(
    <SessionDocument signal={baseline}>
      <p>Authenticator setup</p>
    </SessionDocument>,
  );
  expect(screen.queryByText("Authenticator setup")).toBeNull();
  expect(readDocumentScopeForSend().kind).toBe("retired");
});

it("a signed-in person's static page also disappears after a session switch", async () => {
  const { ScopeReloadNotices } =
    await import("../../../../packages/ui/components/scope-reload-notices");
  render(
    <ScopeReloadNotices>
      <p>Switch account</p>
    </ScopeReloadNotices>,
  );
  expect(screen.getByText("Switch account")).toBeTruthy();
  document.cookie = "asym-session=another; path=/";
  act(() => window.dispatchEvent(new Event("focus")));
  expect(screen.queryByText("Switch account")).toBeNull();
});
