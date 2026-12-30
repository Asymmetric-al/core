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

type AskBeforeLeaving = (leave: () => void, drawer?: HTMLElement) => void;

const PAYLOAD_LEAVE_QUESTIONS = [
  "leave-without-saving",
  "leave-without-saving-doc-drawer",
];

const FOCUS_RETURN_MS = 50;

const LeaveQuestionContext = createContext<AskBeforeLeaving>((leave) =>
  leave(),
);

export const useAskBeforeLeaving = () => useContext(LeaveQuestionContext);

function PayloadQuestionCloser({ onClosed }: { onClosed: () => void }): null {
  const { closeModal, isModalOpen } = useModal();
  const question = PAYLOAD_LEAVE_QUESTIONS.find((slug) => isModalOpen(slug));
  const [hadQuestion] = useState(question !== undefined);

  useLayoutEffect(() => {
    if (question) {
      closeModal(question);

      return () => undefined;
    }

    if (!hadQuestion) {
      onClosed();

      return () => undefined;
    }

    const focusReturned = setTimeout(onClosed, FOCUS_RETURN_MS);

    return () => clearTimeout(focusReturned);
  }, [closeModal, hadQuestion, onClosed, question]);

  return null;
}

export function WebStudioLeaveQuestion({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const [container, setContainer] = useState<HTMLElement>();
  const [isAlone, setIsAlone] = useState(false);
  const isAsking = leave !== null;

  const ask = useCallback<AskBeforeLeaving>((onLeave, drawer) => {
    if (hasUnsavedForm()) {
      setContainer(drawer);
      setLeave(() => onLeave);
    } else {
      onLeave();
    }
  }, []);

  const askAlone = useCallback(() => setIsAlone(true), []);

  const endQuestion = () => {
    setLeave(null);
    setIsAlone(false);
  };

  useBackGuard(hasUnsavedForm, ask, letRouterLoad);

  return (
    <LeaveQuestionContext.Provider value={ask}>
      {children}
      {isAsking ? <PayloadQuestionCloser onClosed={askAlone} /> : null}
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
