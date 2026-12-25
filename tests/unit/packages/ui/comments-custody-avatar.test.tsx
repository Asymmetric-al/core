// @vitest-environment jsdom

import {
  QueryClient,
  QueryClientProvider,
} from "../../../../packages/ui/node_modules/@tanstack/react-query/build/modern/index.js";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { EngagementTransport } from "../../../../packages/ui/components/ministry-update/engagement-transport";

const ASSET_ID = "11111111-1111-4111-8111-111111111111";
const WORKER_AVATAR = `/api/media/${ASSET_ID}`;

const DONOR_AVATAR =
  "https://proj.supabase.co/storage/v1/object/public/profiles/avatars/donor.webp";

const COMMENTS = [
  {
    id: "c-worker",
    content: "Worker reply",
    created_at: "2026-11-30T10:00:00.000Z",
    user: {
      id: "u-worker",
      first_name: "Cedar",
      last_name: "",
      avatar_url: WORKER_AVATAR,
    },
  },
  {
    id: "c-donor",
    content: "Donor reply",
    created_at: "2026-11-30T10:05:00.000Z",
    user: {
      id: "u-donor",
      first_name: "Avery",
      last_name: "Donor",
      avatar_url: DONOR_AVATAR,
    },
  },
];

const send = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    send.mockReset().mockImplementation(() => {
      throw new Error("Unexpected network request for injected comments");
    }),
  );

  class InstantImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    private readonly listeners = new Map<string, (() => void)[]>();
    private _src = "";
    addEventListener(type: string, listener: () => void) {
      const list = this.listeners.get(type) ?? [];
      list.push(listener);
      this.listeners.set(type, list);
    }
    removeEventListener(type: string, listener: () => void) {
      this.listeners.set(
        type,
        (this.listeners.get(type) ?? []).filter((fn) => fn !== listener),
      );
    }
    get src() {
      return this._src;
    }
    set src(value: string) {
      this._src = value;
      queueMicrotask(() => {
        this.onload?.();

        for (const fn of this.listeners.get("load") ?? []) {
          fn();
        }
      });
    }
  }

  vi.stubGlobal("Image", InstantImage);
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("comment custody avatars under app base paths (R11)", () => {
  it("prefixes worker custody avatar_url with CORE_APP_BASE_PATH in @asym/ui CommentsDialog while preserving donor URLs", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

    const { CommentsDialog } =
      await import("../../../../packages/ui/components/ministry-update/comments-dialog");

    const transport: EngagementTransport = {
      listComments: vi.fn().mockResolvedValue(COMMENTS),
      addComment: vi.fn(),
      setReaction: vi.fn().mockResolvedValue({ applied: true }),
    };

    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <CommentsDialog
          updateId="update-1"
          transport={transport}
          open
          onOpenChange={vi.fn<() => void>()}
          canComment={false}
        />
      </QueryClientProvider>,
    );
    await screen.findByText("Worker reply");
    await waitFor(() => {
      const srcs = [
        ...document.querySelectorAll('[data-slot="avatar-image"]'),
      ].map((img) => img.getAttribute("src"));

      expect(srcs).toEqual([`/admin/api/media/${ASSET_ID}`, DONOR_AVATAR]);
    });
  });

  it("prefixes worker custody avatar_url with CORE_APP_BASE_PATH in @asym/ui CommentsDialog reading the comments route under that path, while preserving donor URLs", async () => {
    vi.stubEnv("CORE_APP_BASE_PATH", "/missionary");
    send.mockImplementation(async (input, init) => {
      if (
        input !== "/missionary/api/posts/update-1/comments" ||
        (init?.method ?? "GET") !== "GET" ||
        init?.cache !== "no-store"
      ) {
        throw new Error("Unexpected comments request");
      }

      return Response.json({ comments: COMMENTS });
    });

    const { CommentsDialog } =
      await import("../../../../packages/ui/components/ministry-update/comments-dialog");

    const { httpEngagementTransport } =
      await import("../../../../packages/ui/components/ministry-update/engagement-transport");

    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <CommentsDialog
          updateId="update-1"
          transport={httpEngagementTransport}
          open
          onOpenChange={vi.fn<() => void>()}
          canComment={false}
        />
      </QueryClientProvider>,
    );
    await screen.findByText("Worker reply");
    await waitFor(() => {
      const srcs = [
        ...document.querySelectorAll('[data-slot="avatar-image"]'),
      ].map((img) => img.getAttribute("src"));

      expect(srcs).toEqual([`/missionary/api/media/${ASSET_ID}`, DONOR_AVATAR]);
    });
  });
});
