import { toast } from "sonner";

let shown: ReturnType<typeof toast.warning> | null = null;

export function hidePublishNotice(): void {
  if (shown !== null) {
    toast.dismiss(shown);
    shown = null;
  }
}

export function showPublishNotice(message: string): void {
  hidePublishNotice();
  shown = toast.warning(message, {
    duration: Infinity,
    action: { label: "Dismiss", onClick: () => undefined },
  });
}
