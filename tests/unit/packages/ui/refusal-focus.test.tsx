// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";

import { useRefusalFocus } from "@asym/ui/hooks";

import { dropFocusLikeABrowser } from "../../apps/admin/drop-focus-like-a-browser";

function Form({ busy, refusal }: { busy: boolean; refusal: string | null }) {
  const alert = useRefusalFocus<HTMLParagraphElement>(refusal, busy);

  return (
    <form>
      <input aria-label="Reason" />
      <button type="button" disabled={busy}>
        Send
      </button>
      {refusal === null ? null : (
        <p ref={alert} role="alert" tabIndex={-1}>
          {refusal}
        </p>
      )}
    </form>
  );
}

let stopDropping: () => void;

beforeEach(() => {
  stopDropping = dropFocusLikeABrowser();
});

afterEach(() => {
  stopDropping();
  cleanup();
});

async function expectFocusDropped() {
  await waitFor(() => expect(document.activeElement).toBe(document.body));
}

async function send() {
  const { rerender } = render(<Form busy={false} refusal={null} />);
  screen.getByRole("button", { name: "Send" }).focus();
  rerender(<Form busy refusal={null} />);
  await expectFocusDropped();

  return rerender;
}

test("puts focus on the reason once the refused request has ended", async () => {
  const rerender = await send();
  rerender(<Form busy={false} refusal="Too large" />);
  expect(document.activeElement).toBe(screen.getByRole("alert"));
});

test("leaves an old reason alone while a retry runs in a browser that does not focus a clicked button, and goes to it when the retry is refused in the same words", async () => {
  const rerender = await send();
  rerender(<Form busy={false} refusal="Too large" />);
  screen.getByRole("alert").blur();

  rerender(<Form busy refusal="Too large" />);
  expect(document.activeElement).toBe(document.body);

  rerender(<Form busy={false} refusal="Too large" />);
  expect(document.activeElement).toBe(screen.getByRole("alert"));
});

test("does not take focus from someone who moved to another field", async () => {
  const rerender = await send();
  const field = screen.getByRole("textbox", { name: "Reason" });
  field.focus();
  rerender(<Form busy={false} refusal="Too large" />);
  expect(document.activeElement).toBe(field);
});
