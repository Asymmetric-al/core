import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { sendDraft, sendOffer, standingElsewhere } from "../library-api";
import type { OfferCommand, SaveCommand } from "../library-api";
import { EMPTY_RESOURCE, sameResource } from "../resource-draft";

import {
  RefusedWriteError,
  isUnknownOutcome,
} from "@/features/mission-control/route-answer";

import type {
  ResourceChanged,
  ResourceDraft,
  ResourceSaved,
  ResourceStanding,
  StaffResourceAnswer,
} from "@asym/api/resource-library/answer";

export type ResourceRequest = {
  readonly kind: "save" | "publish" | "withdraw";
};

interface Identified<Command> {
  readonly command: Command;
  readonly id: string;
}

const EARLIER_CHANGE =
  "Your earlier change went through. The resource’s present state is shown above.";

const APPLIED: Record<OfferCommand["action"], string> = {
  publish: "Published. Missionaries can find it now.",
  withdraw: "Withdrawn. Missionaries no longer see it.",
};

const refusedTheSession = ({ status }: RefusedWriteError) =>
  status === 401 || status === 403;

export function useResourceCommands(
  resourceId: string,
  answer: StaffResourceAnswer,
) {
  const [standing, setStanding] = useState(answer.standing);
  const [saved, setSaved] = useState(answer.draft ?? EMPTY_RESOURCE);
  const [content, setContent] = useState(saved);
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const [said, setSaid] = useState("");

  const [unconfirmedSave, setUnconfirmedSave] =
    useState<Identified<SaveCommand> | null>(null);

  const lastOffer = useRef<Identified<string> | null>(null);

  const showWithoutRevision = (current: ResourceStanding) => {
    setStanding(({ revision }) => ({ ...current, revision }));
    setChangedElsewhere(true);
  };

  const deliverSave = async (save: Identified<SaveCommand>) => {
    let changed: ResourceSaved;

    try {
      changed = await sendDraft(resourceId, save.command, save.id);
    } catch (error) {
      if (isUnknownOutcome(error)) {
        setUnconfirmedSave(save);
      } else if (!(
        error instanceof RefusedWriteError && refusedTheSession(error)
      )) {
        setUnconfirmedSave(null);
      }

      throw error;
    }

    const typed = save.command.draft.link;
    const kept = changed.draft;
    setStanding(changed.standing);
    setSaved(kept);
    setContent((now) =>
      now.link === typed ? { ...now, link: kept.link } : now,
    );
    setChangedElsewhere(false);
    setUnconfirmedSave(null);

    return changed;
  };

  const save = async (draft: ResourceDraft) => {
    let expectedRevision = standing.revision;
    let kept: ResourceDraft | null = null;

    if (unconfirmedSave) {
      const earlier = await deliverSave(unconfirmedSave);
      expectedRevision = earlier.standing.revision;
      kept = unconfirmedSave.command.draft;
    }

    if (!kept || !sameResource(kept, draft)) {
      await deliverSave({
        command: { draft, expectedRevision },
        id: crypto.randomUUID(),
      });
    }

    return "Draft saved.";
  };

  const changeOffer = async (command: OfferCommand) => {
    const request = JSON.stringify(command);

    if (lastOffer.current?.command !== request) {
      lastOffer.current = { command: request, id: crypto.randomUUID() };
    }

    let changed: ResourceChanged;

    try {
      changed = await sendOffer(resourceId, command, lastOffer.current.id);
    } catch (error) {
      if (
        !isUnknownOutcome(error) &&
        !(error instanceof RefusedWriteError && refusedTheSession(error))
      ) {
        lastOffer.current = null;
      }

      throw error;
    }

    lastOffer.current = null;

    if (changed.standing.revision === standing.revision + 1) {
      setStanding(changed.standing);
      setUnconfirmedSave(null);
    } else {
      showWithoutRevision(changed.standing);
    }

    return changed.outcome === "applied"
      ? APPLIED[command.action]
      : EARLIER_CHANGE;
  };

  const mutation = useMutation({
    mutationFn: async ({ kind }: ResourceRequest) => {
      if (kind === "save") {
        return await save(content);
      }

      return await changeOffer(
        kind === "publish"
          ? {
              action: "publish",
              expectedRevision: standing.revision,
              accessibleConfirmed: true,
              sharingConfirmed: true,
            }
          : { action: "withdraw" },
      );
    },
    onSuccess: setSaid,
    onError: (error) => {
      const current = standingElsewhere(error);

      if (current) {
        showWithoutRevision(current);
      }
    },
  });

  return {
    standing,
    saved,
    content,
    setContent,
    said,
    changedElsewhere,
    saveUnconfirmed: unconfirmedSave !== null,
    failed: mutation.error
      ? { error: mutation.error, kind: mutation.variables.kind }
      : null,
    pending: mutation.isPending ? mutation.variables.kind : null,
    send: (kind: ResourceRequest["kind"]) => {
      if (!mutation.isPending) {
        setSaid("");
        mutation.mutate({ kind });
      }
    },
  };
}
