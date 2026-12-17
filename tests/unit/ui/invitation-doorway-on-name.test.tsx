// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { InvitationDoorway } from "../../../packages/ui/components/auth/InvitationDoorway";

const SELECTOR = "abcdefghijklmnopqrstuvwxyz012345";
const VERIFIER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-abcde";
const TENANT = "00000000-0000-4000-8000-0000000000a1";

const fetchSpy = vi.fn();

beforeEach(() => {
  fetchSpy.mockReset();
  vi.stubGlobal("fetch", fetchSpy);
  window.history.replaceState(null, "", `/invite/${SELECTOR}#${VERIFIER}`);
  fetchSpy.mockResolvedValueOnce(
    Response.json(
      { tenant_id: TENANT },
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  window.history.replaceState(null, "", "/");
});

async function acceptedDestination() {
  const navigate = vi.fn<(url: string) => void>();
  render(
    <InvitationDoorway
      selector={SELECTOR}
      surfaceName="Mission Control"
      onNavigate={navigate}
    />,
  );
  await waitFor(() => expect(window.location.hash).toBe(""));
  fireEvent.click(screen.getByRole("button", { name: /accept invitation/i }));
  await waitFor(() => expect(navigate).toHaveBeenCalledOnce());

  const firstCall = navigate.mock.calls[0];
  assert.isDefined(firstCall);

  return firstCall[0];
}

describe("the invitation doorway's fallback", () => {
  it("is / with the switch on, never /<tenant> (base: /<tenant>)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
    await expect(acceptedDestination()).resolves.toBe("/");
  });

  it("is /<tenant> with the switch off (guard)", async () => {
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    await expect(acceptedDestination()).resolves.toBe(`/${TENANT}`);
  });
});
