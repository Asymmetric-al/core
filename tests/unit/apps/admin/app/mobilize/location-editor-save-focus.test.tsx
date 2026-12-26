// @vitest-environment jsdom

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { z } from "zod";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LocationEditor } from "../../../../../../apps/admin/features/mission-control/locations/components/LocationEditor";

/**
 * Saving a location keeps keyboard focus: a natively disabled submit button
 * drops focus to the page, so focus waits on the busy form, returns to Save
 * after a failure, and the closing sheet returns it to what opened it.
 */

const upsert = vi.fn<(input: unknown) => Promise<undefined>>();
const requestDelete = vi.fn<(id: string) => void>();
let client: QueryClient;

const LOCATION = {
  id: "4f17e83b-42a8-4418-9ed2-d8a52d34b29c",
  tenant_id: "0c73f4f4-3391-4759-ba5c-0af112b75097",
  image_public_id: null,
  sort_key: null,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  title: "Amazon Medical Center",
  summary: "",
  type: "custom",
  linked_id: null,
  status: "published",
  lat: -3.1,
  lng: -60.02,
} as const;

function expectFocusKept() {
  const active = document.activeElement;
  expect(active).not.toBe(document.body);
  expect(active?.matches(":disabled")).toBe(false);
}

function EditorHost() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Edit Amazon Medical Center
      </button>
      <LocationEditor
        isOpen={open}
        location={LOCATION}
        onDelete={requestDelete}
        onOpenChange={setOpen}
      />
    </>
  );
}

async function startSave() {
  const request = Promise.withResolvers<undefined>();
  upsert.mockReturnValue(request.promise);
  render(
    <QueryClientProvider client={client}>
      <EditorHost />
    </QueryClientProvider>,
  );

  const trigger = screen.getByRole("button", {
    name: "Edit Amazon Medical Center",
  });

  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "Edit location" });
  // Let the sheet place its initial focus before the press.
  await waitFor(() =>
    expect(dialog.contains(document.activeElement)).toBe(true),
  );
  const save = screen.getByRole("button", { name: "Save changes" });
  const form = save.closest("form");

  if (!form) {
    throw new Error("location form not found");
  }

  save.focus();
  fireEvent.click(save);
  await waitFor(() =>
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        id: LOCATION.id,
        lat: LOCATION.lat,
        lng: LOCATION.lng,
      }),
    ),
  );
  await waitFor(() => expect(save.hasAttribute("disabled")).toBe(true));

  return { form, request, save, trigger };
}

describe("Location editor save focus", () => {
  beforeEach(() => {
    upsert.mockReset();
    requestDelete.mockReset();
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/api/admin/locations") {
        if ((init?.method ?? "GET") === "GET") {
          return Response.json({
            locations: [LOCATION],
            linkedEntities: { missionaries: [], projects: [] },
          });
        }

        const payload = z.string().safeParse(init?.body);

        if (init?.method === "POST" && payload.success) {
          const body: unknown = JSON.parse(payload.data);
          await upsert(body);

          return Response.json({ location: LOCATION });
        }
      }

      unexpected = new Error(`Unexpected request: ${url}`);

      throw unexpected;
    });
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  let unexpected: Error | undefined;

  afterEach(() => {
    cleanup();
    client.clear();
    vi.unstubAllGlobals();
    const failure = unexpected;
    unexpected = undefined;

    if (failure) {
      throw failure;
    }
  });

  it("parks focus on the busy form while the location saves", async () => {
    const { form } = await startSave();

    expect(document.activeElement).toBe(form);
    expect(form.getAttribute("aria-busy")).toBe("true");
    expectFocusKept();
  });

  it("disables deletion during a save and restores it on failure", async () => {
    const { request } = await startSave();
    const remove = screen.getByRole("button", { name: "Delete location" });

    expect(remove.hasAttribute("disabled")).toBe(true);
    fireEvent.click(remove);
    expect(requestDelete).not.toHaveBeenCalled();

    await act(async () => {
      request.reject(new Error("Save failed"));
    });

    await expect(screen.findByText("Save failed")).resolves.toBeTruthy();
    expect(remove.hasAttribute("disabled")).toBe(false);
    fireEvent.click(remove);
    expect(requestDelete).toHaveBeenCalledExactlyOnceWith(LOCATION.id);
  });

  it("returns focus to Save changes when the save fails", async () => {
    const { form, request, save } = await startSave();
    expect(document.activeElement).toBe(form);

    await act(async () => {
      request.reject(new Error("Save failed"));
    });

    await expect(screen.findByText("Save failed")).resolves.toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(save));
    expect(save.hasAttribute("disabled")).toBe(false);
    expect(form.getAttribute("aria-busy")).not.toBe("true");
  });

  it("returns focus to what opened the sheet after a save", async () => {
    const { form, request, trigger } = await startSave();
    expect(document.activeElement).toBe(form);

    await act(async () => {
      request.resolve(undefined);
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});
