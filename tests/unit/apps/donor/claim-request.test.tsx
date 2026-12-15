// @vitest-environment jsdom
import { ownApiFetch } from "@asym/database/own-api";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ClaimRequest } from "../../../../apps/donor/app/auth/claim/claim-request";

vi.mock("@asym/database/own-api", () => ({ ownApiFetch: vi.fn() }));

afterEach(cleanup);

test("announces a pending claim, blocks a second press and announces receipt", async () => {
  const request = Promise.withResolvers<Response>();
  vi.mocked(ownApiFetch).mockReturnValueOnce(request.promise);
  render(<ClaimRequest />);
  const button = screen.getByRole("button", { name: "Email me a link" });

  const status = screen.getByRole("status");
  expect(status.textContent).toBe("");
  fireEvent.click(button);
  expect(status.textContent).toContain("Sending your request");
  expect(button).toHaveProperty("disabled", true);
  fireEvent.click(button);
  expect(ownApiFetch).toHaveBeenCalledOnce();

  await act(async () => request.resolve(new Response(null, { status: 200 })));
  expect(status.textContent).toContain("Request received.");
  expect(button).toHaveProperty("disabled", true);
});
