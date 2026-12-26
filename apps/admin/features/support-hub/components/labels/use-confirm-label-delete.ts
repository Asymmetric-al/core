"use client";

import { toast } from "sonner";

import { useConfirm } from "../workspace/confirm-provider";

import type { useDeleteSupportLabel } from "../../hooks/use-support-mutations";
import type { SupportLabel } from "../../types";

export function useConfirmLabelDelete(
  deleteLabel: ReturnType<typeof useDeleteSupportLabel>,
) {
  const confirm = useConfirm();

  return async (label: SupportLabel) => {
    await confirm({
      title: `Delete the ${label.name} label?`,
      description: "It is removed from every conversation that still has it.",
      confirmLabel: "Delete label",
      action: async () => {
        try {
          await deleteLabel.mutateAsync({ id: label.id });
          toast.success("Label deleted.");
        } catch (error) {
          toast.error(
            error instanceof Error
              ? error.message
              : "Could not delete the label.",
          );
          throw error;
        }
      },
    });
  };
}
