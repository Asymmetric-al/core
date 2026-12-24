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

const PAYLOAD_LEAVE_QUESTION = "leave-without-saving";

const LeaveQuestionContext = createContext<AskBeforeLeaving>((leave) =>
  leave(),
);

export const useAskBeforeLeaving = () => useContext(LeaveQuestionContext);

export function WebStudioLeaveQuestion({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const { closeModal, modalState } = useModal();
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const isAsking = leave !== null;

  const [payloadQuestion] = Object.values(modalState).flatMap(
    ({ isOpen, slug }) =>
      isOpen && slug.startsWith(PAYLOAD_LEAVE_QUESTION) ? [slug] : [],
  );

  const ask = useCallback<AskBeforeLeaving>((onLeave) => {
    if (hasUnsavedForm()) {
      setLeave(() => onLeave);
    } else {
      onLeave();
    }
  }, []);

  useBackGuard(hasUnsavedForm, ask, letRouterLoad);

  useLayoutEffect(() => {
    if (isAsking && payloadQuestion) {
      closeModal(payloadQuestion);
    }
  }, [closeModal, isAsking, payloadQuestion]);

  return (
    <LeaveQuestionContext.Provider value={ask}>
      {children}
      <AlertDialog
        open={isAsking}
        onOpenChange={(open) => {
          if (!open) {
            setLeave(null);
          }
        }}
      >
        <AlertDialogContent>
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
                setLeave(null);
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
