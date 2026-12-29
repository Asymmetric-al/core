// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  abortable,
  asked,
  elapse,
  loadDocument,
  SCOPE_A,
  sent,
  server,
  startBrowser,
  stopBrowser,
} from "./assignment-watch-fixture";

const REVIEWS = "/api/admin/member-care/emergency-access/reviews";
const EVERY_PAGE = { name: "/", contains: () => true };

const questions = () => sent.filter(({ path }) => path === REVIEWS);

beforeEach(() => {
  startBrowser();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
    const deadline = new AbortController();
    setTimeout(() => {
      deadline.abort(new DOMException("Too late", "TimeoutError"));
    }, milliseconds);

    return deadline.signal;
  });
});

afterEach(() => {
  cleanup();
  stopBrowser();
});

async function openWaitingReviews() {
  const { AssignmentWatch, DocumentScopeProvider } = await loadDocument();

  const { useHasEmergencyReviews } =
    await import("../../../../packages/database/hooks/sealed-care");

  const { QueryProvider } =
    await import("../../../../packages/database/providers");

  function Waiting() {
    const { failureReason } = useHasEmergencyReviews();

    return <p role="status">{failureReason?.message}</p>;
  }

  await act(async () => {
    render(
      <DocumentScopeProvider scope={SCOPE_A} segment={EVERY_PAGE}>
        <AssignmentWatch />
        <QueryProvider>
          <Waiting />
        </QueryProvider>
      </DocumentScopeProvider>,
    );
    await vi.advanceTimersByTimeAsync(0);
  });
}

test("asks for the reviews again after 10 seconds, also while the check of a slow answer hangs (AL-2671)", async () => {
  server.other = () =>
    new Promise((resolve) => {
      setTimeout(() => resolve(Response.json({ reviews: [] })), 3000);
    });
  await openWaitingReviews();
  server.assignment = (request) =>
    abortable(request, new Promise<Response>(() => {}));
  await elapse(9900);
  expect(questions()).toHaveLength(1);
  expect(asked().length).toBeGreaterThan(0);
  expect(screen.getByRole("status").textContent).toBe("");
  await elapse(200);
  expect(screen.getByRole("status").textContent).toBe(
    "The reviews took too long to load.",
  );
  await elapse(1100);
  expect(questions()).toHaveLength(2);
});
