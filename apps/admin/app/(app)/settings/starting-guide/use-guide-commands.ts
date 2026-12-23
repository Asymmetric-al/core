import { useMutation } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { sendGuideCommand, staleStanding } from "./guide-api";
import type { GuideCommand } from "./guide-api";
import { EMPTY_GUIDE, sameContent } from "./guide-draft";

import {
  RefusedWriteError,
  isUnknownOutcome,
} from "@/features/mission-control/route-answer";

import type {
  GuideChanged,
  GuideContent,
  GuideStanding,
  StaffGuideAnswer,
} from "@asym/api/starting-guide/answer";

type SaveCommand = Extract<GuideCommand, { kind: "save" }>;

type OfferCommand = Exclude<GuideCommand, SaveCommand>;

export type GuideRequest =
  | { readonly kind: "save"; readonly draft: GuideContent }
  | { readonly kind: "publish" }
  | { readonly kind: "disable"; readonly releaseNumber: number };

interface Identified<Command> {
  readonly command: Command;
  readonly id: string;
}

const EARLIER_CHANGE =
  "Your earlier change went through. The guide’s present state is shown above.";

const APPLIED: Record<OfferCommand["kind"], string> = {
  publish: "Published. Missionaries can read it now.",
  disable: "Disabled. Missionaries no longer see it.",
};

const refusedTheSession = ({ status }: RefusedWriteError) =>
  status === 401 || status === 403;

export function useGuideCommands(answer: StaffGuideAnswer) {
  const [standing, setStanding] = useState(answer.standing);
  const [saved, setSaved] = useState(answer.draft ?? EMPTY_GUIDE);
  const [changedElsewhere, setChangedElsewhere] = useState(false);
  const [said, setSaid] = useState("");

  const [unconfirmedSave, setUnconfirmedSave] =
    useState<Identified<SaveCommand> | null>(null);

  const lastOffer = useRef<Identified<string> | null>(null);

  const showWithoutRevision = (current: GuideStanding) => {
    setStanding(({ revision }) => ({ ...current, revision }));
    setChangedElsewhere(true);
  };

  const deliverSave = async (save: Identified<SaveCommand>) => {
    let changed: GuideChanged;

    try {
      changed = await sendGuideCommand(save.command, save.id);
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

    setStanding(changed.standing);
    setSaved(save.command.draft);
    setChangedElsewhere(false);
    setUnconfirmedSave(null);

    return changed.standing.revision;
  };

  const save = async (draft: GuideContent) => {
    let expectedRevision = standing.revision;

    if (unconfirmedSave) {
      expectedRevision = await deliverSave(unconfirmedSave);
    }

    if (
      !unconfirmedSave ||
      !sameContent(unconfirmedSave.command.draft, draft)
    ) {
      await deliverSave({
        command: { kind: "save", draft, expectedRevision },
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

    let changed: GuideChanged;

    try {
      changed = await sendGuideCommand(command, lastOffer.current.id);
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
      ? APPLIED[command.kind]
      : EARLIER_CHANGE;
  };

  const mutation = useMutation({
    mutationFn: async (request: GuideRequest) => {
      if (request.kind === "save") {
        return await save(request.draft);
      }

      return await changeOffer(
        request.kind === "publish"
          ? { kind: "publish", expectedRevision: standing.revision }
          : request,
      );
    },
    onSuccess: setSaid,
    onError: (error) => {
      const current = staleStanding(error);

      if (current) {
        showWithoutRevision(current);
      }
    },
  });

  return {
    standing,
    saved,
    said,
    changedElsewhere,
    saveUnconfirmed: unconfirmedSave !== null,
    failed: mutation.error
      ? { error: mutation.error, kind: mutation.variables.kind }
      : null,
    pending: mutation.isPending ? mutation.variables.kind : null,
    send: (request: GuideRequest) => {
      if (!mutation.isPending) {
        setSaid("");
        mutation.mutate(request);
      }
    },
  };
}
