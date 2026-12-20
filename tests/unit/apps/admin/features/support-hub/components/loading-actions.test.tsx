// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { SupportFailureBanner } from "../../../../../../../apps/admin/features/support-hub/components/SupportFailureBanner";

import {
  SupportFailureRecoveryProvider,
  useSupportFailureRecovery,
} from "../../../../../../../apps/admin/features/support-hub/hooks/use-support-failure-recovery";

function FailedReply({ retry }: { retry: () => Promise<void> }) {
  const { report } = useSupportFailureRecovery();

  return (
    <button
      type="button"
      onClick={() =>
        report({
          kind: "send-reply",
          message: "Try again",
          conversationId: null,
          retry,
        })
      }
    >
      Report failure
    </button>
  );
}

afterEach(cleanup);

test("keeps the initiating retry focused and blocks repeat activation until recovery completes", async () => {
  const { promise, resolve: finish } = Promise.withResolvers<undefined>();
  const retry = vi.fn(() => promise);
  const returnFocus = vi.fn<() => void>();
  render(
    <SupportFailureRecoveryProvider>
      <FailedReply retry={retry} />
      <SupportFailureBanner returnFocus={returnFocus} />
    </SupportFailureRecoveryProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Report failure" }));
  const button = screen.getByRole("button", { name: "Retry" });
  button.focus();
  fireEvent.click(button);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.hasAttribute("disabled")).toBe(false);
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  expect(retry).toHaveBeenCalledOnce();
  await act(async () => finish(undefined));
  expect(returnFocus).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(button.hasAttribute("disabled")).toBe(false);
});
