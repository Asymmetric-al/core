import {
  receivingChangeAnswerSchema,
  receivingCheckAnswerSchema,
  receivingDomainAnswerSchema,
  receivingKeyAnswerSchema,
  receivingStatusSchema,
} from "@asym/api/email/receiving/answers";
import type { ReceivingImpact } from "@asym/api/email/receiving/answers";
import { ownApiFetch } from "@asym/database/own-api";
import {
  onlineManager,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { toast } from "sonner";

import {
  CHECK_PROBLEMS,
  DOMAIN_PROBLEMS,
  KEY_PROBLEMS,
  changeProblem,
  doneWords,
} from "./receiving-words";
import type { ReceivingAct } from "./receiving-words";

import { isString } from "@/lib/value-guards";
import { readRoute, writeRoute } from "@/features/mission-control/route-answer";
import {
  isUnconfirmedWrite,
  useRereadAfterUnknown,
} from "@/features/mission-control/use-reread-after-unknown";

type End = "done" | "refused" | "unknown";

const QUERY_KEY = ["admin", "email", "receiving"] as const;
const ROUTE = "/api/email/receiving";

const post =
  (
    path: string,
    body: Record<string, string | number | ReceivingImpact | undefined> = {},
  ) =>
  () =>
    ownApiFetch(`${ROUTE}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

const loadStatus = () =>
  readRoute(
    () => ownApiFetch(ROUTE),
    receivingStatusSchema,
    {
      refused: "Receiving mail couldn’t be loaded. Try again.",
      unread: "Receiving mail couldn’t be read. Try again.",
    },
    null,
  );

const CHECK_FAILED = {
  refused: "The check failed. Try again in a few minutes.",
  unread: "The check gave no answer. Try again in a few minutes.",
};

type Saved = { revision: number };

const OFFLINE = "You’re offline. Nothing was sent. Reconnect and try again.";

async function perform(act: ReceivingAct): Promise<string | Saved | null> {
  if (!onlineManager.isOnline() || !navigator.onLine) {
    return OFFLINE;
  }

  switch (act.kind) {
    case "save_key": {
      const answer = await writeRoute(
        post("/key", { revision: act.revision, key: act.key }),
        receivingKeyAnswerSchema,
        { refused: "The key couldn’t be saved." },
      );

      return answer.outcome === "saved"
        ? { revision: answer.revision }
        : KEY_PROBLEMS[answer.outcome];
    }

    case "check": {
      const { outcome } = await readRoute(
        post("/check", { revision: act.revision }),
        receivingCheckAnswerSchema,
        CHECK_FAILED,
        null,
      );

      return outcome === "checked" ? null : CHECK_PROBLEMS[outcome];
    }

    case "check_domain": {
      const { outcome } = await readRoute(
        post("/domains/check", { domain: act.domain }),
        receivingDomainAnswerSchema,
        CHECK_FAILED,
        null,
      );

      return outcome === "checked" ? null : DOMAIN_PROBLEMS[outcome];
    }

    case "change": {
      const { revision, change, domain, impact } = act;

      const { outcome } = await writeRoute(
        post("/change", { revision, change, domain, impact }),
        receivingChangeAnswerSchema,
        { refused: "The change couldn’t be made." },
      );

      return outcome === "done" || outcome === "not_needed"
        ? null
        : changeProblem(change, outcome);
    }

    default: {
      return act satisfies never;
    }
  }
}

export function useReceiving() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: loadStatus,
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
  });

  const reread = useRereadAfterUnknown(QUERY_KEY, query);

  const readAgain = () =>
    queryClient.invalidateQueries({ queryKey: QUERY_KEY });

  const mutation = useMutation({
    mutationFn: perform,
    retry: false,
    networkMode: "always",
    async onSuccess(result, act) {
      if (result === OFFLINE) {
        return;
      }

      await readAgain();

      if (!isString(result)) {
        toast.success(doneWords(act));
      }
    },
    async onError(error) {
      if (isUnconfirmedWrite(error)) {
        reread.afterWriteError(error);
      } else {
        await readAgain();
      }
    },
  });

  const lastAct = mutation.variables;

  const problem =
    reread.settledError(mutation.error)?.message ??
    (isString(mutation.data) ? mutation.data : null);

  const status =
    query.isSuccess && !reread.unavailable ? query.data : undefined;

  const lastResult =
    lastAct && mutation.isSuccess && problem === null
      ? doneWords(lastAct)
      : problem;

  return {
    status,
    lastResult,
    domainProblem:
      lastAct?.kind === "check_domain" && problem
        ? { name: lastAct.domain, problem }
        : null,
    isRefreshing: query.isFetching,
    error: query.error,
    unconfirmed: {
      write: reread.write,
      readFailed: reread.readFailed,
      onReadAgain: reread.readAgain,
    },
    readAgain,
    isBusy: mutation.isPending || reread.unavailable || query.isFetching,
    isActing: (isMine: (act: ReceivingAct) => boolean) =>
      mutation.isPending && lastAct !== undefined && isMine(lastAct),
    problemOf: (isMine: (act: ReceivingAct) => boolean) =>
      lastAct !== undefined && isMine(lastAct) ? problem : null,
    forget: mutation.reset,
    run(act: ReceivingAct, onEnd?: (end: End, saved?: Saved) => void) {
      mutation.mutate(act, {
        onSuccess: (result) => {
          if (isString(result)) {
            onEnd?.("refused");
          } else {
            const current =
              queryClient.getQueryState(QUERY_KEY)?.status === "success";

            onEnd?.("done", current && result ? result : undefined);
          }
        },
        onError: (error) =>
          onEnd?.(isUnconfirmedWrite(error) ? "unknown" : "refused"),
      });
    },
  };
}

export type Receiving = ReturnType<typeof useReceiving>;
