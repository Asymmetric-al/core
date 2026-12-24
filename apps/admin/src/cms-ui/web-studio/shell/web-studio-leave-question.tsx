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
import { useTranslation } from "@payloadcms/ui";
import { createContext, useCallback, useContext, useState } from "react";

import { useBackGuard } from "../../../../components/studio/use-back-guard";
import {
  hasUnsavedForm,
  leaveThroughHistory,
} from "../../../cms/web-studio-document-load";

import type { ReactNode } from "react";

type AskBeforeLeaving = (leave: () => void) => void;

const LeaveQuestionContext = createContext<AskBeforeLeaving>((leave) =>
  leave(),
);

export const useAskBeforeLeaving = () => useContext(LeaveQuestionContext);

export function WebStudioLeaveQuestion({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [leave, setLeave] = useState<(() => void) | null>(null);

  const ask = useCallback<AskBeforeLeaving>((onLeave) => {
    if (hasUnsavedForm()) {
      setLeave(() => onLeave);
    } else {
      onLeave();
    }
  }, []);

  const askBeforeBack = useCallback<AskBeforeLeaving>(
    (goBack) => ask(() => leaveThroughHistory(goBack)),
    [ask],
  );

  useBackGuard(hasUnsavedForm, askBeforeBack);

  return (
    <LeaveQuestionContext.Provider value={ask}>
      {children}
      <AlertDialog
        open={leave !== null}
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
