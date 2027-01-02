"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { useModal, useTranslation } from "@payloadcms/ui";
import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
} from "react";

import { useBackGuard } from "../../../../components/studio/use-back-guard";
import {
  hasUnsavedForm,
  letRouterLoad,
} from "../../../cms/web-studio-document-load";

import type { ReactNode } from "react";

type AskBeforeLeaving = (leave: () => void) => void;

const PAYLOAD_LEAVE_QUESTIONS = [
  "leave-without-saving",
  "leave-without-saving-doc-drawer",
];

const FOCUS_RETURN_MS = 50;

const LeaveQuestionContext = createContext<AskBeforeLeaving>((leave) =>
  leave(),
);

export const useAskBeforeLeaving = () => useContext(LeaveQuestionContext);

type OpenedWindow = {
  readonly isOpen: boolean;
  readonly openedOn?: number;
  readonly slug: string;
};

export function topModalSlug(
  modalState: Readonly<Record<string, OpenedWindow>> = {},
) {
  return Object.values(modalState)
    .filter((modal) => modal.isOpen)
    .sort((a, b) => (b.openedOn ?? 0) - (a.openedOn ?? 0))[0]?.slug;
}

export function useTopDrawer(): HTMLElement | undefined {
  const slug = topModalSlug(useModal().modalState);

  return slug
    ? (document.querySelector<HTMLElement>(`.drawer[id="${slug}"]`) ??
        undefined)
    : undefined;
}

function PayloadQuestionCloser({
  onClosed,
}: {
  onClosed: (slug?: string) => void;
}): null {
  const { closeModal, isModalOpen, modalState } = useModal();
  const top = topModalSlug(modalState);
  const question = PAYLOAD_LEAVE_QUESTIONS.find((slug) => isModalOpen(slug));
  const [hadQuestion] = useState(question !== undefined);

  useLayoutEffect(() => {
    if (question) {
      closeModal(question);

      return () => undefined;
    }

    if (!hadQuestion) {
      onClosed(top);

      return () => undefined;
    }

    const focusReturned = setTimeout(() => onClosed(top), FOCUS_RETURN_MS);

    return () => clearTimeout(focusReturned);
  }, [closeModal, hadQuestion, onClosed, question, top]);

  return null;
}

export function WebStudioLeaveQuestion({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const [container, setContainer] = useState<HTMLElement>();
  const [isAlone, setIsAlone] = useState(false);
  const isAsking = leave !== null;

  const ask = useCallback<AskBeforeLeaving>((onLeave) => {
    if (hasUnsavedForm()) {
      setLeave(() => onLeave);
    } else {
      onLeave();
    }
  }, []);

  const askAlone = useCallback((slug?: string) => {
    const modal = slug
      ? document.querySelector<HTMLElement>(`[id="${slug}"]`)
      : null;

    setContainer(modal ?? undefined);
    setIsAlone(true);
  }, []);

  const endQuestion = useCallback(() => {
    setLeave(null);
    setIsAlone(false);
  }, []);

  useLayoutEffect(() => {
    if (!isAsking) {
      return () => undefined;
    }

    const stay = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }

      event.stopImmediatePropagation();

      if (!event.isComposing) {
        event.preventDefault();
        endQuestion();
      }
    };

    window.addEventListener("keydown", stay, true);

    return () => window.removeEventListener("keydown", stay, true);
  }, [endQuestion, isAsking]);

  useBackGuard(hasUnsavedForm, ask, letRouterLoad);

  return (
    <LeaveQuestionContext.Provider value={ask}>
      {children}
      {isAsking && !isAlone ? (
        <PayloadQuestionCloser onClosed={askAlone} />
      ) : null}
      <AlertDialog
        open={isAsking && isAlone}
        onOpenChange={(open) => {
          if (!open) {
            endQuestion();
          }
        }}
      >
        <AlertDialogContent portalProps={{ container }}>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("general:leaveWithoutSaving")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("general:changesNotSaved")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("general:stayOnThisPage")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                endQuestion();
                leave?.();
              }}
            >
              {t("general:leaveAnyway")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </LeaveQuestionContext.Provider>
  );
}
