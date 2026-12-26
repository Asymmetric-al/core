// @vitest-environment jsdom

import { requiredItem } from "../../../../helpers/required-item";
import {
  RetainedDraftProvider,
  SessionRetainedDraftProvider,
} from "@asym/ui/hooks";
import {
  act,
  cleanup,
  renderHook as renderPlainHook,
  waitFor,
} from "@testing-library/react";
import * as React from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { getQueryClient } from "../../../../../../packages/database/providers/query-client";
import { QueryProvider } from "../../../../../../packages/database/providers/query-provider";
import { renderDraftHook as renderHook } from "../../../../fixtures/retained-drafts";

// Loaded by path: tests may not import app modules statically.
const { useProfilePageView } =
  await import("../../../../../../apps/missionary/app/profile/use-profile-page-view");

type ProfileData = ReturnType<typeof useProfilePageView>["profile"];

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

function patchInits(): RequestInit[] {
  return fetchMock.mock.calls.flatMap((call) => {
    const init = call[1];

    if (init?.method === "PATCH") {
      return [init];
    }

    return [];
  });
}

function patchBodies(): unknown[] {
  return patchInits().map((init) => {
    const body: unknown = JSON.parse(z.string().parse(init.body));

    return body;
  });
}

const apiProfile = {
  profile: {
    first_name: "Ada",
    last_name: "Lovelace",
    email: "ada@example.org",
    avatar_url: "",
    missionary: {
      phone: "",
      location: "London",
      tagline: "Analytical engines",
      bio: "",
      cover_url: "",
      social_links: {},
    },
  },
};

function notSetUpResponse(): Response {
  return jsonResponse(409, {
    error: "Not set up",
    code: "WORKER_RECORD_NOT_SET_UP",
  });
}

async function focusWindow() {
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
}

// The app mounts the shared QueryProvider (a singleton client), so the test
// does too and clears it between cases.
function createWrapper() {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryProvider>{children}</QueryProvider>;
  };
}

const toastId: unknown = expect.any(Number);
let beforeProfile: number;

function profileToasts(type: "error" | "info" | "success") {
  return toast
    .getHistory()
    .slice(beforeProfile)
    .filter((item) => "type" in item && item.type === type);
}

beforeEach(() => {
  beforeProfile = toast.getHistory().length;
  getQueryClient().clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("useProfilePageView", () => {
  it("loads the profile, tracks edits against it, and restores it on discard", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, apiProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(result.current.fetchError).toBeNull();
    expect(result.current.profile.firstName).toBe("Ada");
    expect(result.current.profile.location).toBe("London");
    expect(result.current.initials).toBe("AL");
    expect(result.current.hasChanges).toBe(false);

    act(() => {
      result.current.updateProfile("location", "Paris");
    });
    expect(result.current.profile.location).toBe("Paris");
    expect(result.current.profile.firstName).toBe("Ada");
    expect(result.current.hasChanges).toBe(true);

    act(() => {
      result.current.handleDiscard();
    });
    expect(result.current.profile.location).toBe("London");
    expect(result.current.hasChanges).toBe(false);
    expect(profileToasts("info")).toContainEqual({
      type: "info",
      title: "Changes discarded",
      id: toastId,
      dismissible: true,
    });
  });

  it("stops unload protection when edits return to the saved profile", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, apiProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => result.current.updateProfile("location", "Paris"));
    const dirtyUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirtyUnload);
    expect(dirtyUnload.defaultPrevented).toBe(true);

    act(() => result.current.updateProfile("location", "London"));
    const cleanUnload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(cleanUnload);
    expect(result.current.hasChanges).toBe(false);
    expect(cleanUnload.defaultPrevented).toBe(false);
  });

  it("commits a successful save as the new baseline", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.updateProfile("location", "Paris");
    });
    await act(async () => {
      await result.current.handleSave();
    });

    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/profile",
      expect.objectContaining({ method: "PATCH" }),
    );
    expect(result.current.isSaving).toBe(false);
    expect(result.current.profile.location).toBe("Paris");
    expect(result.current.hasChanges).toBe(false);
    expect(profileToasts("success")).toContainEqual({
      type: "success",
      title: "Profile saved",
      id: toastId,
      dismissible: true,
    });
    expect(result.current.saveSuccess).toBe(true);

    act(() => {
      result.current.updateProfile("bio", "A newer unsaved edit");
    });

    expect(result.current.hasChanges).toBe(true);
    expect(result.current.saveSuccess).toBe(false);
  });

  it("cancels the save-success timeout when the profile unmounts", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    const { result, unmount } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    vi.useFakeTimers();
    const schedule = vi.spyOn(globalThis, "setTimeout");
    const cancel = vi.spyOn(globalThis, "clearTimeout");

    act(() => result.current.updateProfile("location", "Paris"));
    await act(async () => {
      await result.current.handleSave();
    });
    expect(result.current.saveSuccess).toBe(true);

    const timeoutIndex = schedule.mock.calls.findIndex(
      ([, delay]) => delay === 2000,
    );

    expect(timeoutIndex).toBeGreaterThanOrEqual(0);
    const timeoutHandle: unknown = schedule.mock.results[timeoutIndex]?.value;

    unmount();

    expect(cancel).toHaveBeenCalledWith(timeoutHandle);
  });

  it("clears save success only after two seconds", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    vi.useFakeTimers();

    act(() => result.current.updateProfile("location", "Paris"));
    await act(async () => {
      await result.current.handleSave();
    });

    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(result.current.saveSuccess).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.saveSuccess).toBe(false);
  });

  it("does not let an earlier save timeout clear a newer success", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    vi.useFakeTimers();

    act(() => result.current.updateProfile("location", "Paris"));
    await act(async () => {
      await result.current.handleSave();
    });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    act(() => result.current.updateProfile("location", "Berlin"));
    expect(result.current.saveSuccess).toBe(false);
    await act(async () => {
      await result.current.handleSave();
    });

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.saveSuccess).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.saveSuccess).toBe(false);
  });

  it("surfaces the API error message when saving fails", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockResolvedValueOnce(jsonResponse(400, { error: "Bio is too short" }));

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.updateProfile("location", "Paris");
    });
    await act(async () => {
      await result.current.handleSave();
    });

    expect(profileToasts("error")).toContainEqual({
      type: "error",
      title: "Bio is too short",
      id: toastId,
      dismissible: true,
    });
    expect(result.current.isSaving).toBe(false);
    expect(result.current.hasChanges).toBe(true);
    consoleError.mockRestore();
  });

  it("fix round C5: a save answered not set up turns the page to the one notice with no toast, keeping what was typed (red: an error toast and the editor left open)", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockResolvedValueOnce(
        jsonResponse(409, {
          error:
            "Your sign-in isn’t connected to a worker record in this organization yet.",
          code: "WORKER_RECORD_NOT_SET_UP",
        }),
      );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.notSetUp).toBe(false);

    act(() => {
      result.current.updateProfile("location", "Paris");
    });
    await act(async () => {
      await result.current.handleSave();
    });

    expect(result.current.notSetUp).toBe(true);
    expect(profileToasts("error")).toHaveLength(0);
    expect(result.current.profile.location).toBe("Paris");
  });

  it("AL-3339: after a save refused as not set up, a focus finds the connected record and brings the editor back with what was typed", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockResolvedValueOnce(notSetUpResponse())
      .mockResolvedValueOnce(jsonResponse(200, apiProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => {
      result.current.updateProfile("location", "Paris");
    });
    await act(async () => {
      await result.current.handleSave();
    });
    expect(result.current.notSetUp).toBe(true);

    await focusWindow();

    await waitFor(() => expect(result.current.notSetUp).toBe(false));
    expect(result.current.profile.location).toBe("Paris");
    expect(result.current.hasChanges).toBe(true);
  });

  it("AL-3339: after a withdraw refused as not set up, a focus brings the editor back with what was typed", async () => {
    const submittedProfile = {
      profile: {
        ...apiProfile.profile,
        public_revision: {
          id: "50000000-0000-4000-8000-000000000001",
          state: "submitted",
        },
      },
    };

    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, submittedProfile))
      .mockResolvedValueOnce(notSetUpResponse())
      .mockResolvedValueOnce(jsonResponse(200, submittedProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    act(() => {
      result.current.updateProfile("location", "Paris");
    });
    await act(async () => {
      await result.current.handleWithdraw();
    });
    expect(result.current.notSetUp).toBe(true);

    await focusWindow();

    await waitFor(() => expect(result.current.notSetUp).toBe(false));
    expect(result.current.profile.location).toBe("Paris");
    expect(result.current.profile.reviewState).toBe("submitted");
  });

  it("AL-3339: after a first load refused as not set up, a focus finds the connected record and opens the editor", async () => {
    fetchMock
      .mockResolvedValueOnce(notSetUpResponse())
      .mockResolvedValueOnce(jsonResponse(200, apiProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.notSetUp).toBe(true));

    await focusWindow();

    await waitFor(() => expect(result.current.notSetUp).toBe(false));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.fetchError).toBeNull();
    expect(result.current.profile.location).toBe("London");
  });

  it("AL-3339: while a check after a refused first load is open or refused again, the notice stays with no skeleton and no toast", async () => {
    const secondRead = Promise.withResolvers<Response>();
    fetchMock
      .mockResolvedValueOnce(notSetUpResponse())
      .mockReturnValueOnce(secondRead.promise);

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.notSetUp).toBe(true));
    const readsBefore = fetchMock.mock.calls.length;

    await focusWindow();

    await waitFor(() => expect(result.current.isFetching).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(readsBefore + 1);
    expect(result.current.notSetUp).toBe(true);
    expect(result.current.isLoading).toBe(false);

    await act(async () => {
      secondRead.resolve(notSetUpResponse());
    });
    await waitFor(() => expect(result.current.isFetching).toBe(false));
    expect(result.current.notSetUp).toBe(true);
    expect(result.current.isLoading).toBe(false);
    expect(profileToasts("error")).toHaveLength(0);
  });

  it("AL-3339: a 30-second check answered 403 after a refused save ends read access and the checks", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockResolvedValueOnce(notSetUpResponse())
      .mockResolvedValueOnce(jsonResponse(403, { error: "Forbidden" }));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    vi.useFakeTimers();
    act(() => {
      result.current.updateProfile("location", "Paris");
    });
    await act(async () => {
      await result.current.handleSave();
    });
    expect(result.current.notSetUp).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.current.readRevoked).toBe(true);
    expect(result.current.notSetUp).toBe(false);

    await focusWindow();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("persists a custody photo that is saved in the same tick as the upload", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, apiProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const avatarUrl = "/api/media/11111111-1111-4111-8111-111111111110";
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    // The photo uploader calls updateProfile(field, url); handleSave() in one
    // event. The save must read that pending edit, not the previous render.
    await act(async () => {
      result.current.updateProfile("avatarUrl", avatarUrl);
      await result.current.handleSave();
    });

    const body = patchBodies().at(-1);
    expect(body).toMatchObject({
      avatarUrl,
      location: "London",
    });
    expect(body).not.toHaveProperty("coverUrl");
    expect(result.current.profile.avatarUrl).toBe(avatarUrl);
    expect(result.current.hasChanges).toBe(false);
    expect(profileToasts("success")).toContainEqual({
      type: "success",
      title: "Profile saved",
      id: toastId,
      dismissible: true,
    });
  });

  it("sends a schema-valid avatar-only PATCH when cover is empty", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, apiProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const avatarUrl = "/api/media/11111111-1111-4111-8111-111111111110";
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    await act(async () => {
      result.current.updateProfile("avatarUrl", avatarUrl);
      await result.current.handleSave();
    });

    const body = patchBodies().at(-1);
    expect(body).toMatchObject({ avatarUrl });
    expect(body).not.toHaveProperty("coverUrl");
    expect(result.current.profile.avatarUrl).toBe(avatarUrl);
    expect(result.current.hasChanges).toBe(false);
  });

  it("does not let an older overlapping photo save overwrite a newer one", async () => {
    const existingAvatar = "/api/media/11111111-1111-4111-8111-111111111111";
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        profile: {
          ...apiProfile.profile,
          display_name: "Former name",
          avatar_url: existingAvatar,
        },
      }),
    );

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const avatarUrl = "/api/media/11111111-1111-4111-8111-111111111110";
    const displayName = "New name";
    const patchResolvers: ((value: Response) => void)[] = [];
    fetchMock.mockImplementation((_input, init) => {
      if (init?.method === "PATCH") {
        return new Promise<Response>((resolve) => {
          patchResolvers.push(resolve);
        });
      }

      return Promise.resolve(jsonResponse(200, apiProfile));
    });

    const saves: Promise<void>[] = [];
    act(() => {
      result.current.updateProfile("avatarUrl", avatarUrl);
      saves.push(result.current.handleSave());
    });

    act(() => {
      result.current.updateProfile("displayName", displayName);
      saves.push(result.current.handleSave());
    });

    expect(patchResolvers).toHaveLength(1);
    expect(patchBodies()).toHaveLength(1);
    expect(patchBodies()[0]).toMatchObject({
      avatarUrl,
      displayName: "Former name",
    });

    await act(async () => {
      requiredItem(patchResolvers, 0)(jsonResponse(200, { ok: true }));
      await waitFor(() => expect(patchResolvers).toHaveLength(2));
    });

    expect(profileToasts("success")).toHaveLength(0);
    expect(patchBodies()[1]).toMatchObject({
      avatarUrl,
      displayName,
    });

    await act(async () => {
      requiredItem(patchResolvers, 1)(jsonResponse(200, { ok: true }));
      await Promise.all(saves);
    });

    const cached = getQueryClient().getQueryData<ProfileData>(["profile"]);
    expect(cached?.avatarUrl).toBe(avatarUrl);
    expect(cached?.displayName).toBe(displayName);
    expect(result.current.profile.avatarUrl).toBe(avatarUrl);
    expect(result.current.profile.displayName).toBe(displayName);
    expect(result.current.hasChanges).toBe(false);
    expect(patchInits()[0]?.signal?.aborted).toBe(false);
    expect(patchInits()[1]?.signal?.aborted).toBe(false);
    expect(profileToasts("success")).toEqual([
      {
        type: "success",
        title: "Profile saved",
        id: toastId,
        dismissible: true,
      },
    ]);
  });

  it("aborts an in-flight save and restores the original profile on discard", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, apiProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    let resolveSave!: (value: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveSave = resolve;
        }),
    );

    act(() => {
      result.current.updateProfile("location", "Paris");
    });

    let pendingSave!: Promise<void>;
    act(() => {
      pendingSave = result.current.handleSave();
    });

    expect(result.current.isSaving).toBe(true);

    act(() => {
      result.current.handleDiscard();
    });

    expect(patchInits()[0]?.signal?.aborted).toBe(true);
    expect(result.current.isSaving).toBe(false);
    expect(result.current.profile.location).toBe("London");
    expect(result.current.hasChanges).toBe(false);

    await act(async () => {
      resolveSave(jsonResponse(200, { ok: true }));
      await pendingSave;
    });

    expect(getQueryClient().getQueryData<ProfileData>(["profile"])).toEqual(
      result.current.profile,
    );
    expect(result.current.profile.location).toBe("London");
    expect(result.current.hasChanges).toBe(false);
    expect(profileToasts("success")).not.toContainEqual(
      expect.objectContaining({ title: "Profile saved" }),
    );
  });

  it("does not toast Profile saved when discard aborts a queued follow-up PATCH", async () => {
    const existingAvatar = "/api/media/11111111-1111-4111-8111-111111111111";
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        profile: {
          ...apiProfile.profile,
          display_name: "Former name",
          avatar_url: existingAvatar,
        },
      }),
    );

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const avatarUrl = "/api/media/11111111-1111-4111-8111-111111111110";
    const displayName = "New name";
    const patchResolvers: ((value: Response) => void)[] = [];
    fetchMock.mockImplementation((_input, init) => {
      if (init?.method === "PATCH") {
        return new Promise<Response>((resolve) => {
          patchResolvers.push(resolve);
        });
      }

      return Promise.resolve(jsonResponse(200, apiProfile));
    });

    const saves: Promise<void>[] = [];
    act(() => {
      result.current.updateProfile("avatarUrl", avatarUrl);
      saves.push(result.current.handleSave());
    });

    act(() => {
      result.current.updateProfile("displayName", displayName);
      saves.push(result.current.handleSave());
    });

    await act(async () => {
      requiredItem(patchResolvers, 0)(jsonResponse(200, { ok: true }));
      await waitFor(() => expect(patchResolvers).toHaveLength(2));
    });

    act(() => {
      result.current.handleDiscard();
    });

    expect(patchInits()[1]?.signal?.aborted).toBe(true);
    expect(result.current.profile.avatarUrl).toBe(avatarUrl);
    expect(result.current.profile.displayName).toBe("Former name");

    await act(async () => {
      requiredItem(patchResolvers, 1)(jsonResponse(200, { ok: true }));
      await Promise.all(saves);
    });

    expect(patchResolvers).toHaveLength(2);
    expect(profileToasts("success")).not.toContainEqual(
      expect.objectContaining({ title: "Profile saved" }),
    );
    expect(result.current.profile.avatarUrl).toBe(avatarUrl);
    expect(result.current.profile.displayName).toBe("Former name");
    expect(result.current.isSaving).toBe(false);
  });

  it("does not resume a discarded drain when a later save is queued during abort", async () => {
    const existingAvatar = "/api/media/11111111-1111-4111-8111-111111111111";
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        profile: {
          ...apiProfile.profile,
          display_name: "Former name",
          avatar_url: existingAvatar,
        },
      }),
    );

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const firstAvatar = "/api/media/11111111-1111-4111-8111-111111111112";
    const secondAvatar = "/api/media/11111111-1111-4111-8111-111111111113";
    const patchResolvers: ((value: Response) => void)[] = [];
    fetchMock.mockImplementation((_input, init) => {
      if (init?.method === "PATCH") {
        return new Promise<Response>((resolve) => {
          patchResolvers.push(resolve);
        });
      }

      return Promise.resolve(jsonResponse(200, apiProfile));
    });

    const saves: Promise<void>[] = [];
    act(() => {
      result.current.updateProfile("avatarUrl", firstAvatar);
      saves.push(result.current.handleSave());
    });

    act(() => {
      result.current.handleDiscard();
      result.current.updateProfile("avatarUrl", secondAvatar);
      saves.push(result.current.handleSave());
    });

    await act(async () => {
      requiredItem(patchResolvers, 0)(jsonResponse(200, { ok: true }));
      await saves[0];
      await waitFor(() =>
        expect(patchResolvers.length).toBeGreaterThanOrEqual(2),
      );
    });

    expect(patchBodies()[1]).toMatchObject({ avatarUrl: secondAvatar });
    expect(patchBodies()[1]).not.toMatchObject({ avatarUrl: firstAvatar });

    await act(async () => {
      requiredItem(patchResolvers, 1)(jsonResponse(200, { ok: true }));
      await Promise.all(saves);
      await waitFor(() => expect(result.current.isSaving).toBe(false));
    });

    expect(result.current.profile.avatarUrl).toBe(secondAvatar);
    expect(profileToasts("success")).toContainEqual({
      type: "success",
      title: "Profile saved",
      id: toastId,
      dismissible: true,
    });
  });

  it("retries a queued photo save after the in-flight PATCH fails", async () => {
    const existingAvatar = "/api/media/11111111-1111-4111-8111-111111111111";
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, {
        profile: {
          ...apiProfile.profile,
          display_name: "Former name",
          avatar_url: existingAvatar,
        },
      }),
    );

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    const avatarUrl = "/api/media/11111111-1111-4111-8111-111111111110";
    const displayName = "New name";
    const patchResolvers: ((value: Response) => void)[] = [];
    fetchMock.mockImplementation((_input, init) => {
      if (init?.method === "PATCH") {
        return new Promise<Response>((resolve) => {
          patchResolvers.push(resolve);
        });
      }

      return Promise.resolve(jsonResponse(200, apiProfile));
    });

    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const saves: Promise<void>[] = [];
    act(() => {
      result.current.updateProfile("avatarUrl", avatarUrl);
      saves.push(result.current.handleSave());
    });

    act(() => {
      result.current.updateProfile("displayName", displayName);
      saves.push(result.current.handleSave());
    });

    expect(patchResolvers).toHaveLength(1);

    await act(async () => {
      requiredItem(
        patchResolvers,
        0,
      )(jsonResponse(500, { error: "Save interrupted" }));
      await waitFor(() => expect(patchResolvers).toHaveLength(2));
    });

    expect(profileToasts("error")).toHaveLength(0);
    expect(patchBodies()[1]).toMatchObject({
      avatarUrl,
      displayName,
    });

    await act(async () => {
      requiredItem(patchResolvers, 1)(jsonResponse(200, { ok: true }));
      await Promise.all(saves);
    });

    const cached = getQueryClient().getQueryData<ProfileData>(["profile"]);
    expect(cached?.avatarUrl).toBe(avatarUrl);
    expect(cached?.displayName).toBe(displayName);
    expect(result.current.profile.displayName).toBe(displayName);
    expect(result.current.hasChanges).toBe(false);
    expect(profileToasts("success")).toContainEqual({
      type: "success",
      title: "Profile saved",
      id: toastId,
      dismissible: true,
    });
    expect(profileToasts("error")).toHaveLength(0);
    consoleError.mockRestore();
  });

  it("does not discard edits typed while a save is in flight", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, apiProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    let resolveSave!: (value: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveSave = resolve;
        }),
    );

    act(() => {
      result.current.updateProfile("location", "Paris");
    });

    let pendingSave!: Promise<void>;
    act(() => {
      pendingSave = result.current.handleSave();
    });

    act(() => {
      result.current.updateProfile("bio", "typed during save");
    });

    await act(async () => {
      resolveSave(jsonResponse(200, { ok: true }));
      await pendingSave;
    });

    expect(result.current.profile.location).toBe("Paris");
    expect(result.current.profile.bio).toBe("typed during save");
    expect(result.current.hasChanges).toBe(true);
    expect(result.current.saveSuccess).toBe(false);
    expect(profileToasts("success")).not.toContainEqual(
      expect.objectContaining({ title: "Profile saved" }),
    );
  });

  it("rejects a queued save whose latest snapshot is invalid", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, apiProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    let resolveSave!: (value: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          resolveSave = resolve;
        }),
    );

    const saves: Promise<void>[] = [];
    act(() => {
      result.current.updateProfile("location", "Paris");
      saves.push(result.current.handleSave());
    });

    // A photo upload queues a follow-up save after an invalid edit.
    act(() => {
      result.current.updateProfile("phone", "call me");
      saves.push(result.current.handleSave());
    });
    expect(result.current.rejectedSaveCount).toBe(0);

    await act(async () => {
      resolveSave(jsonResponse(200, { ok: true }));
      await Promise.all(saves);
    });

    expect(patchBodies()).toHaveLength(1);
    expect(result.current.rejectedSaveCount).toBe(1);
    expect(result.current.validationErrors.phone).toBeTruthy();
    expect(profileToasts("error")).toContainEqual({
      type: "error",
      title: "Please fix the errors before saving",
      id: toastId,
      dismissible: true,
    });
    expect(result.current.isSaving).toBe(false);
  });

  it("exposes a load failure as fetchError without a toast", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(500, { error: "Profile service unavailable" }),
    );

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() =>
      expect(result.current.fetchError).toBe("Profile service unavailable"),
    );
    expect(result.current.isLoading).toBe(false);
    // The page's inline alert is the one announcement; a toast would read the
    // same message out a second time.
    expect(profileToasts("error")).toHaveLength(0);
    expect(result.current.refreshError).toBeNull();
  });

  it("reports a refetch that fails over a loaded profile as refreshError", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockResolvedValueOnce(
        jsonResponse(502, { error: "Profile service unavailable" }),
      );

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const loaded = result.current.profile;

    await act(async () => {
      await getQueryClient().refetchQueries({ queryKey: ["profile"] });
    });

    await waitFor(() =>
      expect(result.current.refreshError).toBe("Profile service unavailable"),
    );
    // The loaded profile stays, so this is not a failed load.
    expect(result.current.fetchError).toBeNull();
    expect(result.current.profile).toEqual(loaded);
    expect(profileToasts("error")).toHaveLength(0);
  });

  it("tells read access revoked by a 401 apart from a session not yet loaded", async () => {
    // No session owns drafts while auth loads.
    const session = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      input === "/api/auth/session?profile=1"
        ? session.promise
        : fetchMock(input, init),
    );

    const signedOut = renderPlainHook(() => useProfilePageView(), {
      wrapper: ({ children }) => (
        <SessionRetainedDraftProvider>
          <RetainedDraftProvider owner={null}>
            <QueryProvider>{children}</QueryProvider>
          </RetainedDraftProvider>
        </SessionRetainedDraftProvider>
      ),
    });

    expect(signedOut.result.current.canRead).toBe(false);
    expect(signedOut.result.current.readRevoked).toBe(false);
    expect(signedOut.result.current.isLoading).toBe(true);
    signedOut.unmount();
    vi.stubGlobal("fetch", fetchMock);

    fetchMock.mockResolvedValueOnce(
      jsonResponse(401, { error: "Unauthorized" }),
    );

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    expect(result.current.readRevoked).toBe(false);
    await waitFor(() => expect(result.current.readRevoked).toBe(true));
    expect(result.current.canRead).toBe(false);
  });

  it("reports a refetch in flight over a loaded profile", async () => {
    let answer!: (response: Response) => void;
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      );

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.isFetching).toBe(false);

    let refetch!: Promise<void>;
    act(() => {
      refetch = getQueryClient().refetchQueries({ queryKey: ["profile"] });
    });
    await waitFor(() => expect(result.current.isFetching).toBe(true));
    expect(result.current.isLoading).toBe(false);

    await act(async () => {
      answer(jsonResponse(200, apiProfile));
      await refetch;
    });
    await waitFor(() => expect(result.current.isFetching).toBe(false));
  });

  it("keeps the withdraw callbacks stable while the profile query rerenders", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockResolvedValueOnce(jsonResponse(200, apiProfile));
    const effectRuns = vi.fn();

    const { result, rerender } = renderHook(
      () => {
        const view = useProfilePageView();
        const { handleWithdraw, checkWithdrawStatus } = view;
        React.useEffect(() => {
          effectRuns(handleWithdraw, checkWithdrawStatus);
        }, [handleWithdraw, checkWithdrawStatus]);

        return view;
      },
      { wrapper: createWrapper() },
    );

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    const runsWhenLoaded = effectRuns.mock.calls.length;

    rerender();
    rerender();
    await act(async () => {
      await getQueryClient().refetchQueries({ queryKey: ["profile"] });
    });
    await waitFor(() => expect(result.current.isFetching).toBe(false));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(effectRuns).toHaveBeenCalledTimes(runsWhenLoaded);
  });

  it("withdraws a submitted profile revision, clears its photo and refreshes the profile", async () => {
    const revisionId = "50000000-0000-4000-8000-000000000001";
    const avatarUrl = "/api/media/11111111-1111-4111-8111-111111111110";

    const submittedProfile = {
      profile: {
        ...apiProfile.profile,
        display_name: "Ada",
        avatar_url: avatarUrl,
        public_revision: { id: revisionId, state: "submitted" },
      },
    };

    const withdrawnProfile = {
      profile: {
        ...apiProfile.profile,
        display_name: "Ada",
        avatar_url: null,
        public_revision: { id: revisionId, state: "withdrawn" },
      },
    };

    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, submittedProfile))
      .mockResolvedValueOnce(jsonResponse(200, { success: true }))
      .mockResolvedValueOnce(jsonResponse(200, withdrawnProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.profile.reviewState).toBe("submitted");
    expect(result.current.profile.avatarUrl).toBe(avatarUrl);

    await act(async () => {
      await result.current.handleWithdraw();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/profile/withdraw",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ revisionId }),
      }),
    );
    expect(profileToasts("success")).toContainEqual({
      type: "success",
      title: "Profile revision withdrawn",
      id: toastId,
      dismissible: true,
    });
    await waitFor(() =>
      expect(result.current.profile.reviewState).toBe("withdrawn"),
    );
    expect(result.current.profile.avatarUrl).toBe("");
  });

  it("handles withdraw not-set-up and write-revoked responses without a misleading toast", async () => {
    const revisionId = "50000000-0000-4000-8000-000000000001";

    const submittedProfile = {
      profile: {
        ...apiProfile.profile,
        public_revision: { id: revisionId, state: "submitted" },
      },
    };

    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, submittedProfile))
      .mockResolvedValueOnce(
        jsonResponse(409, {
          error: "Not set up",
          code: "WORKER_RECORD_NOT_SET_UP",
        }),
      );

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.handleWithdraw();
    });
    expect(result.current.notSetUp).toBe(true);
    expect(profileToasts("error")).toHaveLength(0);
  });

  it("R8: saves personal fields and announces a restriction notice without making the page read-only", async () => {
    const notice =
      "Your personal details were saved, but your public profile can’t be changed while a publication restriction is in place.";

    const savedProfile = {
      profile: {
        ...apiProfile.profile,
        missionary: {
          ...apiProfile.profile.missionary,
          phone: "+1 555 0199",
        },
      },
      code: "PROFILE_RESTRICTED",
      public_profile_notice: notice,
    };

    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockResolvedValueOnce(jsonResponse(200, savedProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.updateProfile("phone", "+1 555 0199");
      result.current.updateProfile("bio", "Attempted update");
    });

    await act(async () => {
      await result.current.handleSave();
    });

    expect(result.current.canWrite).toBe(true);
    expect(result.current.profile.phone).toBe("+1 555 0199");
    expect(result.current.publicProfileNotice).toBe(notice);
    expect(profileToasts("success")).not.toContainEqual(
      expect.objectContaining({ title: "Profile saved" }),
    );
    expect(profileToasts("error")).toContainEqual({
      type: "error",
      title: notice,
      id: toastId,
      dismissible: true,
    });
  });

  it("A4: keeps write access and announces why the public profile was not changed when another sign-in has a waiting revision", async () => {
    const partialNotice =
      "Your personal details were saved, but your public profile can’t be changed while another sign-in’s revision is waiting for review.";

    const publicOnlyMessage =
      "Your public profile can’t be changed while another sign-in’s revision is waiting for review.";

    const savedProfile = {
      profile: {
        ...apiProfile.profile,
        missionary: {
          ...apiProfile.profile.missionary,
          phone: "+1 555 0244",
        },
      },
      code: "PROFILE_REVISION_PENDING_OTHER_AUTHOR",
      public_profile_notice: partialNotice,
    };

    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, apiProfile))
      .mockResolvedValueOnce(jsonResponse(200, savedProfile))
      .mockResolvedValueOnce(
        jsonResponse(409, {
          error: publicOnlyMessage,
          code: "PROFILE_REVISION_PENDING_OTHER_AUTHOR",
        }),
      );
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    act(() => {
      result.current.updateProfile("phone", "+1 555 0244");
      result.current.updateProfile("bio", "Second login bio");
    });
    await act(async () => {
      await result.current.handleSave();
    });

    expect(result.current.canWrite).toBe(true);
    expect(result.current.profile.phone).toBe("+1 555 0244");
    expect(result.current.publicProfileNotice).toBe(partialNotice);

    act(() => {
      result.current.updateProfile("bio", "Second login public only");
    });
    await act(async () => {
      await result.current.handleSave();
    });

    expect(result.current.canWrite).toBe(true);
    expect(result.current.publicProfileNotice).toBe(publicOnlyMessage);
    expect(profileToasts("error")).toContainEqual({
      type: "error",
      title: publicOnlyMessage,
      id: toastId,
      dismissible: true,
    });
  });

  it("R10: reports a lost withdrawal answer as unconfirmed with a check-again action, never as a failure toast", async () => {
    const revisionId = "50000000-0000-4000-8000-000000000001";

    const submittedProfile = {
      profile: {
        ...apiProfile.profile,
        public_revision: { id: revisionId, state: "submitted" },
      },
    };

    const withdrawnProfile = {
      profile: {
        ...apiProfile.profile,
        public_revision: { id: revisionId, state: "withdrawn" },
      },
    };

    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, submittedProfile))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(jsonResponse(200, withdrawnProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.handleWithdraw();
    });

    expect(profileToasts("error")).toHaveLength(0);
    expect(result.current.withdrawNotice).toMatch(/confirm/i);

    await act(async () => {
      await result.current.checkWithdrawStatus();
    });

    await waitFor(() =>
      expect(result.current.profile.reviewState).toBe("withdrawn"),
    );
    expect(result.current.withdrawNotice).toBeNull();
  });

  it("A2: Submit for review sends a PATCH with submitPublicProfile and says what happened even with no unsaved edits (withdrawn and pre-release states)", async () => {
    const withdrawnRevisionId = "50000000-0000-4000-8000-000000000011";
    const submittedRevisionId = "50000000-0000-4000-8000-000000000012";

    const withdrawnProfile = {
      profile: {
        ...apiProfile.profile,
        display_name: "Ada Field",
        public_revision: { id: withdrawnRevisionId, state: "withdrawn" },
        missionary: {
          ...apiProfile.profile.missionary,
          bio: "Withdrawn story text",
          tagline: "Serving locally",
        },
      },
    };

    const submittedProfile = {
      profile: {
        ...withdrawnProfile.profile,
        public_revision: { id: submittedRevisionId, state: "submitted" },
      },
    };

    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, withdrawnProfile))
      .mockResolvedValueOnce(jsonResponse(200, submittedProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.hasChanges).toBe(false);

    await act(async () => {
      await result.current.handleSubmitPublicProfile();
    });

    expect(patchBodies()).toEqual([
      {
        displayName: "Ada Field",
        bio: "Withdrawn story text",
        tagline: "Serving locally",
        avatarUrl: null,
        submitPublicProfile: true,
      },
    ]);
    expect(result.current.profile.reviewState).toBe("submitted");
    expect(profileToasts("success")).toContainEqual({
      type: "success",
      title: "Public profile submitted for review",
      id: toastId,
      dismissible: true,
    });
  });

  it("A2: Submit for review submits pre-release stored text with no edits and submits unsaved edits together when present", async () => {
    const preReleaseProfile = {
      profile: {
        ...apiProfile.profile,
        public_revision: null,
        missionary: {
          ...apiProfile.profile.missionary,
          bio: "Stored before this release",
          tagline: "Existing tagline",
        },
      },
    };

    const approvedProfile = {
      profile: {
        ...preReleaseProfile.profile,
        public_revision: {
          id: "50000000-0000-4000-8000-000000000013",
          state: "approved",
        },
      },
    };

    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, preReleaseProfile))
      .mockResolvedValueOnce(jsonResponse(200, approvedProfile));

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.handleSubmitPublicProfile();
    });

    expect(patchBodies()).toHaveLength(1);
    expect(patchBodies()[0]).toMatchObject({
      bio: "Stored before this release",
      tagline: "Existing tagline",
      submitPublicProfile: true,
    });
    expect(profileToasts("success")).toContainEqual({
      type: "success",
      title: "Public profile published",
      id: toastId,
      dismissible: true,
    });

    const rejectedProfile = {
      profile: {
        ...apiProfile.profile,
        public_revision: {
          id: "50000000-0000-4000-8000-000000000014",
          state: "rejected",
        },
        missionary: {
          ...apiProfile.profile.missionary,
          bio: "Needs edits",
          phone: "+1 555 0100",
        },
      },
    };

    const resubmittedProfile = {
      profile: {
        ...rejectedProfile.profile,
        public_revision: {
          id: "50000000-0000-4000-8000-000000000015",
          state: "submitted",
        },
        missionary: {
          ...rejectedProfile.profile.missionary,
          bio: "Edited story",
          phone: "+1 555 0200",
        },
      },
    };

    fetchMock.mockReset();
    getQueryClient().clear();
    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, rejectedProfile))
      .mockResolvedValueOnce(jsonResponse(200, resubmittedProfile));

    const second = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(second.result.current.isLoading).toBe(false));
    act(() => {
      second.result.current.updateProfile("phone", "+1 555 0200");
      second.result.current.updateProfile("bio", "Edited story");
    });
    await act(async () => {
      await second.result.current.handleSubmitPublicProfile();
    });

    expect(patchBodies()).toHaveLength(1);
    expect(patchBodies()[0]).toMatchObject({
      phone: "+1 555 0200",
      bio: "Edited story",
      submitPublicProfile: true,
    });
    expect(second.result.current.hasChanges).toBe(false);
    expect(second.result.current.profile.reviewState).toBe("submitted");
  });

  it("A2: a press that cannot submit says why and never leaks submitPublicProfile onto a later unrelated phone save", async () => {
    const withdrawnProfile = {
      profile: {
        ...apiProfile.profile,
        public_revision: {
          id: "50000000-0000-4000-8000-000000000021",
          state: "withdrawn",
        },
        missionary: {
          ...apiProfile.profile.missionary,
          bio: "Withdrawn story",
          phone: "+1 555 0100",
        },
      },
    };

    const phoneSavedProfile = {
      profile: {
        ...withdrawnProfile.profile,
        missionary: {
          ...withdrawnProfile.profile.missionary,
          phone: "+1 555 9999",
        },
      },
    };

    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, withdrawnProfile))
      .mockResolvedValueOnce(
        jsonResponse(409, {
          error:
            "Your public profile can’t be changed while a publication restriction is in place.",
          code: "PROFILE_RESTRICTED",
        }),
      )
      .mockResolvedValueOnce(jsonResponse(200, phoneSavedProfile));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { result } = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.handleSubmitPublicProfile();
    });

    expect(patchBodies()).toHaveLength(1);
    expect(patchBodies()[0]).toMatchObject({ submitPublicProfile: true });
    expect(result.current.canWrite).toBe(true);
    expect(result.current.publicProfileNotice).toMatch(/restriction/i);

    act(() => {
      result.current.updateProfile("phone", "+1 555 9999");
    });
    await act(async () => {
      await result.current.handleSave();
    });

    expect(patchBodies()).toHaveLength(2);
    expect(patchBodies()[1]).not.toHaveProperty("submitPublicProfile");
    expect(result.current.profile.phone).toBe("+1 555 9999");

    fetchMock.mockReset();
    getQueryClient().clear();

    const alreadySubmitted = {
      profile: {
        ...apiProfile.profile,
        public_revision: {
          id: "50000000-0000-4000-8000-000000000022",
          state: "submitted",
        },
        missionary: {
          ...apiProfile.profile.missionary,
          bio: "Already waiting",
          phone: "+1 555 0100",
        },
      },
    };

    fetchMock
      .mockResolvedValueOnce(jsonResponse(200, alreadySubmitted))
      .mockResolvedValueOnce(jsonResponse(200, alreadySubmitted));

    const waiting = renderHook(() => useProfilePageView(), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(waiting.result.current.isLoading).toBe(false));

    await act(async () => {
      await waiting.result.current.handleSubmitPublicProfile();
    });
    expect(patchBodies()).toHaveLength(0);
    expect(waiting.result.current.publicProfileNotice).toMatch(
      /already waiting for review/i,
    );

    act(() => {
      waiting.result.current.updateProfile("phone", "+1 555 8888");
    });
    await act(async () => {
      await waiting.result.current.handleSave();
    });
    expect(patchBodies()).toHaveLength(1);
    expect(patchBodies()[0]).not.toHaveProperty("submitPublicProfile");
  });
});
