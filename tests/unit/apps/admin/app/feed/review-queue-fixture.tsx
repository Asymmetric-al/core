import { QueryProvider } from "../../../../../../packages/database/providers/query-provider";
import { getQueryClient } from "../../../../../../packages/database/providers/query-client";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import Moderation from "../../../../../../apps/admin/app/(app)/feed/content-moderation-page-client";
import { forgetUnconfirmedWrites } from "../../../../../../apps/admin/features/mission-control/use-reread-after-unknown";
import { normalizesToNothing } from "../../../../../../packages/api/src/admin/workers/safety-text";

const fixtureIdentity = vi.hoisted(() => ({
  tenant: { id: "tenant-a" },
  user: { id: "user-a" },
  role: "admin",
  capabilities: [] as string[],
  hasCapability(capability: string) {
    return this.capabilities.includes(capability);
  },
}));

export const identity = fixtureIdentity;

vi.mock("@asym/lib/mission-control/context", () => ({
  useMC: () => fixtureIdentity,
}));

vi.mock("@asym/lib/hooks/use-locale-format", () => ({
  useLocaleFormat: () => ({ formatDateTime: () => "Formatted post date" }),
}));

export const WORKER = "6f7a1c2e-0000-4000-8000-000000000001";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const WAITING = {
  id: "waiting",
  title: "Clinic opens" as string | null,
  content: "<p>Waiting update</p>",
  status: "published",
  review_state: "submitted",
  review_reason: null,
  post_type: "Update",
  visibility: "public",
  ministry_assignment_id: WORKER,
  content_version: 2,
  worker_withheld: false,
  created_at: "2026-11-10T12:00:00Z",
  author: { first_name: "Lee", last_name: null, avatar_url: null },
};

const LIVE = {
  ...WAITING,
  id: "live",
  title: "Term two begins",
  content: "<p>Live update</p>",
  review_state: "approved",
  content_version: 5,
};

const HELD = {
  ...WAITING,
  id: "held",
  title: "Field news",
  content: "<p>Held update</p>",
  review_state: "approved",
  worker_withheld: true,
};

type Sent = { url: string; method: string; body: unknown };

type Fault =
  | "fail"
  | "lost"
  | "dropped"
  | "forbidden"
  | {
      wait: Promise<void>;
      outcome?: "fail" | "lost" | "dropped" | "forbidden";
    };

export const NOTHING_CHANGED = "Something went wrong. Nothing was changed.";

export const unconfirmed = (name: string) =>
  `Couldn’t confirm whether your decision on “${name}” went through. Check the update before you try again.`;

export function stubServer(
  answers: {
    review?: () => Response;
    profiles?: () => Response;
    profileDecision?: () => Response;
    policy?: () => Response;
    policies?: () => Response;
  } = {},
) {
  const sent: Sent[] = [];

  const queue = {
    waiting: { ...WAITING },
    live: { ...LIVE },
    held: { ...HELD },
  };

  const faults: Fault[] = [];
  const reads = { fail: false };

  const nextFault = async () => {
    const fault = faults.shift();

    if (typeof fault !== "object") {
      return fault;
    }

    await fault.wait;

    return fault.outcome;
  };

  const policies = new Map([
    [
      `${WORKER}:update`,
      {
        ministry_assignment_id: WORKER,
        path: "update",
        mode: "automatic",
        reason: "Trusted writer",
      },
    ],
  ]);

  const stored = () => [queue.waiting, queue.live, queue.held];

  const refuse = (status: number, error: string) =>
    Response.json({ error }, { status });

  const decide = (url: string, body: unknown): Response | "commit" => {
    const { decision, version, reason } = (body ?? {}) as {
      decision?: string;
      version?: unknown;
      reason?: unknown;
    };

    if (
      (decision !== "approve" &&
        decision !== "reject" &&
        decision !== "withdraw") ||
      (reason !== undefined &&
        (typeof reason !== "string" || reason.length > 500)) ||
      (version !== undefined &&
        (typeof version !== "number" ||
          !Number.isInteger(version) ||
          version < 1))
    ) {
      return refuse(400, "Invalid review");
    }

    if (
      decision !== "approve" &&
      (reason === undefined || normalizesToNothing(reason))
    ) {
      return refuse(400, "Give a reason.");
    }

    if (decision !== "withdraw" && version === undefined) {
      return refuse(400, "Reload the update before you review it.");
    }

    const post = stored().find((item) => url.includes(`/${item.id}/review`));

    if (!post) {
      return refuse(403, "You can’t review this update.");
    }

    if (decision === "approve" && post.review_state !== "submitted") {
      return refuse(409, "Only a submitted update can be approved");
    }

    if (decision === "reject" && post.review_state !== "submitted") {
      return refuse(409, "Only a submitted update can be rejected");
    }

    if (decision === "withdraw" && post.review_state === "withdrawn") {
      return refuse(409, "The update is already withdrawn");
    }

    if (decision !== "withdraw" && version !== post.content_version) {
      return refuse(409, "The update changed since it was read");
    }

    const states = {
      approve: "approved",
      reject: "rejected",
      withdraw: "withdrawn",
    };

    Object.assign(post, {
      review_state: states[decision],
      review_reason: decision === "approve" ? null : reason,
    });

    return "commit";
  };

  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";

    if (method !== "GET") {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      sent.push({ url, method, body });

      if (url.includes("/profile-revisions")) {
        return answers.profileDecision?.() ?? refuse(404, "Revision not found");
      }

      if (url.includes("/review")) {
        if (answers.review) {
          return answers.review();
        }

        const fault = await nextFault();

        if (fault === "fail") {
          return refuse(500, NOTHING_CHANGED);
        }

        if (fault === "forbidden") {
          return refuse(403, "You can’t review this update.");
        }

        if (fault === "dropped") {
          throw new TypeError("Failed to fetch");
        }

        const answer = decide(url, body);

        if (answer !== "commit") {
          return answer;
        }

        if (fault === "lost") {
          throw new TypeError("Failed to fetch");
        }

        return Response.json({ success: true });
      }

      if (answers.policy) {
        return answers.policy();
      }

      if (!identity.capabilities.includes("safety.restrict_publication")) {
        return refuse(403, "Forbidden: requires safety.restrict_publication");
      }

      const { ministryAssignmentId, path, mode, reason } = (body ?? {}) as {
        ministryAssignmentId?: unknown;
        path?: unknown;
        mode?: unknown;
        reason?: unknown;
      };

      if (
        typeof ministryAssignmentId !== "string" ||
        !UUID.test(ministryAssignmentId) ||
        (path !== "update" && path !== "profile") ||
        (mode !== "review" && mode !== "automatic") ||
        typeof reason !== "string" ||
        reason.length > 500
      ) {
        return refuse(400, "Invalid policy");
      }

      if (normalizesToNothing(reason)) {
        return refuse(400, "Give a reason.");
      }

      if (
        !stored().some(
          (post) => post.ministry_assignment_id === ministryAssignmentId,
        )
      ) {
        return refuse(
          403,
          "You can’t change this missionary’s publication policy.",
        );
      }

      const fault = await nextFault();

      if (fault === "fail") {
        return refuse(500, NOTHING_CHANGED);
      }

      if (fault === "dropped") {
        throw new TypeError("Failed to fetch");
      }

      policies.set(`${ministryAssignmentId}:${path}`, {
        ministry_assignment_id: ministryAssignmentId,
        path,
        mode,
        reason,
      });

      if (fault === "lost") {
        throw new TypeError("Failed to fetch");
      }

      return Response.json({ success: true });
    }

    if (reads.fail) {
      return refuse(500, "Could not load moderation data.");
    }

    if (url.includes("/profile-revisions")) {
      return (
        answers.profiles?.() ?? Response.json({ revisions: [], hasMore: false })
      );
    }

    if (url.includes("comments")) {
      return Response.json({ comments: [], total: 0 });
    }

    if (url.includes("publication-policies") && answers.policies) {
      return answers.policies();
    }

    if (url.includes("publication-policies")) {
      return Response.json({ policies: [...policies.values()] });
    }

    const waiting = stored().filter(
      (post) =>
        post.status === "published" && post.review_state === "submitted",
    );

    if (url.includes("reviewState=submitted")) {
      return Response.json({
        posts: waiting,
        total: waiting.length,
        stats: { total: 3, flagged: 0, hidden: 0, waiting: waiting.length },
      });
    }

    return Response.json({
      posts: stored(),
      total: 3,
      stats: { total: 3, flagged: 0, hidden: 0, waiting: waiting.length },
    });
  });

  vi.stubGlobal("fetch", fetcher);

  return { fetcher, sent, queue, faults, reads };
}

export function mount() {
  return render(
    <QueryProvider>
      <Moderation />
    </QueryProvider>,
  );
}

beforeEach(() => {
  identity.capabilities = ["updates.review"];
});

afterEach(() => {
  cleanup();
  getQueryClient().clear();
  forgetUnconfirmedWrites();
  vi.unstubAllGlobals();
});
