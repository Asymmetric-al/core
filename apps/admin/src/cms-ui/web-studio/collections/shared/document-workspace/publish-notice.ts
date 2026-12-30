import { toast } from "sonner";

export function createPublishNotice() {
  let shown: ReturnType<typeof toast.warning> | null = null;

  function hide() {
    if (shown !== null) {
      toast.dismiss(shown);
      shown = null;
    }
  }

  function show(message: string) {
    hide();
    shown = toast.warning(message, {
      duration: Infinity,
      action: { label: "Dismiss", onClick: () => undefined },
    });
  }

  return { hide, show };
}
