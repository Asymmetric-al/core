import { budgetLimit, safeLimit } from "@asym/lib/cms/capacity-profile";
import { formatAdminURL } from "payload/shared";
import { z } from "zod";

import { WEB_STUDIO_REFUSAL_HEADER } from "../../../../../cms/auth/web-studio-refusal";

import {
  publishResult,
  withdrawalResult,
} from "../../../../../cms/publish-result";

const question = z.strictObject({
  requestKey: z.guid(),
  withdrawal: z.boolean(),
  replacementReleaseId: z.guid().optional(),
  earlierReplacements: z.array(z.guid().nullable()).optional(),
  time: z.number(),
});

export type Question = z.infer<typeof question>;

export function recoverQuestion(scope: string) {
  if (!scope) {
    return null;
  }

  try {
    const saved = window.sessionStorage.getItem(scope);

    return saved ? question.parse(JSON.parse(saved)) : null;
  } catch {
    return null;
  }
}

export function rememberQuestion(scope: string, value: Question | null) {
  if (!scope) {
    return false;
  }

  try {
    if (value) {
      window.sessionStorage.setItem(scope, JSON.stringify(value));
    } else {
      window.sessionStorage.removeItem(scope);
    }

    return true;
  } catch {
    return false;
  }
}

const refusal = z.object({
  error: z.string().optional(),
  code: z.string().optional(),
  errors: z.array(z.object({ message: z.string().optional() })).optional(),
});

const published = z.object({
  intentId: z.guid(),
  pageReleaseId: z.guid().nullish(),
  navigationReleaseId: z.guid().nullish(),
  alreadyFulfilled: z.boolean().optional(),
});

const withdrawn = z.object({
  alreadyWithdrawn: z.boolean().optional(),
  status: z.literal("withdrawn"),
  withdrawnReleaseId: z.guid(),
});

export type ConfirmationOutcome =
  | { kind: "confirmed"; message: string }
  | {
      kind: "refused";
      message: string;
      status: number;
      code?: string | undefined;
    }
  | {
      kind: "unchecked";
      message: string | null;
      status: number;
      keepQuestion: boolean;
    }
  | { kind: "unknown" };

const unknownOutcome: ConfirmationOutcome = { kind: "unknown" };

async function post(
  apiRoute: string,
  path: string,
  body: string,
  signal: AbortSignal,
  onSlow?: () => void,
) {
  const timeout = new AbortController();

  const end = setTimeout(
    () => timeout.abort(),
    safeLimit("publish.confirmationRequestTime"),
  );

  const progress = onSlow && setTimeout(onSlow, 4000);

  try {
    const response = await fetch(
      formatAdminURL({ apiRoute, path: `/web-studio/${path}` }),
      {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        signal: AbortSignal.any([signal, timeout.signal]),
        body,
      },
    );

    if (response.status >= 500 && response.status !== 503) {
      return null;
    }

    let data: unknown;

    try {
      data = await response.json();
    } catch (error) {
      if (response.ok && !(error instanceof SyntaxError)) {
        return null;
      }
    }

    return {
      ok: response.ok,
      status: response.status,
      explained: response.headers.has(WEB_STUDIO_REFUSAL_HEADER),
      data,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(end);
    clearTimeout(progress);
  }
}

type Target = {
  apiRoute: string;
  siteId: string;
  docKind: "page" | "navigation";
};

function accessRefusal(
  withdrawal: boolean,
  { status, explained }: { status: number; explained: boolean },
): ConfirmationOutcome | null {
  if (status !== 401 && status !== 403 && !explained) {
    return null;
  }

  const action = withdrawal ? "withdrawn" : "published";

  return {
    kind: "unchecked",
    status,
    keepQuestion: true,
    message: explained
      ? null
      : `We couldn't check whether this was ${action}, because your sign-in, your access or the organization changed. Go back to that organization or sign in again, then reload the page.`,
  };
}

export function withinConfirmationWindow(saved: Question) {
  return Date.now() - saved.time < budgetLimit("publish.confirmationTime");
}

export async function checkConfirmation(
  target: Target,
  saved: Question,
  signal: AbortSignal,
): Promise<ConfirmationOutcome> {
  if (signal.aborted) {
    return unknownOutcome;
  }

  const wanted = saved.replacementReleaseId ?? null;
  const replacements = new Set([wanted, ...(saved.earlierReplacements ?? [])]);
  let checked = wanted;
  let result: Awaited<ReturnType<typeof post>> = null;

  for (const replacement of replacements) {
    checked = replacement;
    result = await post(
      target.apiRoute,
      "publish-result",
      JSON.stringify({
        siteId: target.siteId,
        requestKey: saved.requestKey,
        withdrawal: saved.withdrawal,
        replacementReleaseId: replacement ?? undefined,
      }),
      signal,
    );

    if (result?.status !== 409 || result.explained) {
      break;
    }
  }

  if (!result || result.status === 404 || result.status === 503) {
    return unknownOutcome;
  }

  if (!result.ok) {
    return (
      accessRefusal(saved.withdrawal, result) ?? {
        kind: "unchecked",
        status: result.status,
        keepQuestion: false,
        message:
          result.status === 409
            ? "We couldn't match this confirmation. Reload the page and review the published version."
            : "We couldn't check this confirmation. Reload the page and review the published version.",
      }
    );
  }

  if (saved.withdrawal) {
    const read = withdrawalResult.safeParse(result.data);

    if (!read.success) {
      return unknownOutcome;
    }

    if (read.data.status === "not_withdrawn") {
      if (withinConfirmationWindow(saved)) {
        return unknownOutcome;
      }

      return {
        kind: "refused",
        message:
          "We found no withdrawal for this version. Review the published version before trying again.",
        status: 200,
      };
    }

    if (read.data.withdrawnReleaseId !== saved.requestKey) {
      return unknownOutcome;
    }

    if (read.data.replaced) {
      return {
        kind: "confirmed",
        message: "Withdrawn. A newer version was published afterwards.",
      };
    }

    return {
      kind: "confirmed",
      message:
        checked === wanted
          ? "Withdrawn"
          : "Withdrawn. Your earlier request was the one that worked, so your last choice for visitors wasn't used.",
    };
  }

  const read = publishResult.safeParse(result.data);

  if (
    !read.success ||
    read.data.status === "pending" ||
    (read.data.status === "not_published" && withinConfirmationWindow(saved))
  ) {
    return unknownOutcome;
  }

  if (read.data.status !== "published") {
    return {
      kind: "refused",
      message:
        "We found no completed publication. Review the latest save and confirm again.",
      status: 200,
    };
  }

  const { pageState, navigationState, publishedAt } = read.data;

  const time = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(publishedAt));

  const primary = target.docKind === "page" ? pageState : navigationState;

  if (!primary) {
    return unknownOutcome;
  }

  let message = "Published";

  if (primary === "replaced") {
    message = `Your version was published at ${time}. After that, somebody else published a newer one.`;
  } else if (primary === "withdrawn") {
    message = `Your version was published at ${time} and withdrawn afterwards.`;
  }

  if (pageState && navigationState && navigationState !== "current") {
    if (primary === "current") {
      message += ".";
    }

    message +=
      navigationState === "withdrawn"
        ? " The menu was withdrawn afterwards."
        : " A newer menu was published afterwards.";
  }

  return { kind: "confirmed", message };
}

function explainRefusal(
  withdrawal: boolean,
  response: { status: number; data: unknown },
): ConfirmationOutcome {
  const parsed = refusal.safeParse(response.data);
  const detail = parsed.success ? parsed.data : null;

  const fallback = withdrawal
    ? "Could not withdraw this document."
    : "Could not publish this document.";

  if (detail?.code === "live_release_changed") {
    return {
      kind: "refused",
      status: response.status,
      code: detail.code,
      message: withdrawal
        ? "The published version changed. Check which version is published before withdrawing it."
        : "The published version changed while you were deciding. Look at what is live now, then publish again if you still want to.",
    };
  }

  return {
    kind: "refused",
    status: response.status,
    code: detail?.code,
    message:
      detail?.error?.trim() || detail?.errors?.[0]?.message?.trim() || fallback,
  };
}

export type Confirmation = {
  saved: Question;
  body: string;
  page: boolean;
  menu: boolean;
};

export async function submitConfirmation(
  target: Target,
  command: Confirmation,
  signal: AbortSignal,
  options: { onSlow?: () => void; retry?: boolean } = {},
): Promise<ConfirmationOutcome> {
  const { saved, body } = command;
  const path = saved.withdrawal ? "withdraw" : "publish";

  const deadline =
    performance.now() + safeLimit("publish.confirmationRetryTime");

  let busy: ConfirmationOutcome | undefined;
  let unanswered = options.retry ?? false;

  for (const delay of [0, 500, 1500, 3000]) {
    if (performance.now() + delay > deadline) {
      break;
    }

    if (delay) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, delay);
      });
    }

    if (signal.aborted) {
      return unknownOutcome;
    }

    if (performance.now() > deadline) {
      break;
    }

    const response = await post(
      target.apiRoute,
      path,
      body,
      signal,
      delay ? undefined : options.onSlow,
    );

    if (!response) {
      unanswered = true;
      continue;
    }

    const detail = response.ok
      ? undefined
      : refusal.safeParse(response.data).data;

    if (
      response.status === 503 ||
      (response.status === 409 && detail?.code === "busy")
    ) {
      if (detail?.code === "busy") {
        busy = explainRefusal(saved.withdrawal, response);
      } else {
        unanswered = true;
      }

      continue;
    }

    busy = undefined;

    if (!response.ok) {
      const gate = unanswered
        ? accessRefusal(saved.withdrawal, response)
        : null;

      return gate ?? explainRefusal(saved.withdrawal, response);
    }

    if (saved.withdrawal) {
      const result = withdrawn.safeParse(response.data);

      if (
        result.success &&
        result.data.withdrawnReleaseId === saved.requestKey &&
        !result.data.alreadyWithdrawn &&
        !delay
      ) {
        return { kind: "confirmed", message: "Withdrawn" };
      }
    } else {
      const result = published.safeParse(response.data);

      if (
        result.success &&
        Boolean(result.data.pageReleaseId) === command.page &&
        Boolean(result.data.navigationReleaseId) === command.menu &&
        !result.data.alreadyFulfilled &&
        !delay
      ) {
        return { kind: "confirmed", message: "Published" };
      }
    }

    break;
  }

  if (busy && !unanswered) {
    return busy;
  }

  return await checkConfirmation(target, saved, signal);
}

export async function checkMovedRelease(
  apiRoute: string,
  siteId: string,
  releaseId: string,
  signal: AbortSignal,
) {
  const response = await post(
    apiRoute,
    "publish-result",
    JSON.stringify({ siteId, requestKey: releaseId, withdrawal: true }),
    signal,
  );

  const receipt = response?.ok
    ? withdrawalResult.safeParse(response.data).data
    : undefined;

  if (!receipt) {
    return receipt;
  }

  return receipt.status === "not_withdrawn"
    ? (receipt.movedToReleaseId ?? null)
    : null;
}

const menuHead = z.object({
  canPublish: z.literal(true),
  head: z.union([
    z.null(),
    z.object({ status: z.literal("withdrawn") }),
    z.object({ status: z.literal("live"), releaseId: z.guid() }),
  ]),
});

export async function readMenuRelease(
  target: Target,
  docId: string,
  locale: string,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({
    docKind: "navigation",
    docId,
    siteId: target.siteId,
    locale,
  });

  let release: string | null | undefined;

  try {
    const response = await fetch(
      formatAdminURL({
        apiRoute: target.apiRoute,
        path: `/web-studio/heads?${params}`,
      }),
      {
        cache: "no-store",
        credentials: "same-origin",
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(budgetLimit("publish.liveReadTime")),
        ]),
      },
    );

    if (response.ok) {
      const { head } = menuHead.parse(await response.json());
      release = head?.status === "live" ? head.releaseId : null;
    }
  } catch {
    release = undefined;
  }

  return release;
}
