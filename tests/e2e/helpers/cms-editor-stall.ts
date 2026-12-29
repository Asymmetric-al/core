export type EditorStallSnapshot = {
  url: string;
  marker: string;
  hydrated: boolean;
  disabled: boolean;
  loadingVisible: boolean;
  lockDialogVisible: boolean;
  failedRequests: string[];
  consoleErrors: string[];
  networkLog?: string[];
  consoleLog?: string[];
};

export function classifyEditorStall({
  url,
  marker,
  hydrated,
  disabled,
  loadingVisible,
  lockDialogVisible,
  failedRequests,
  consoleErrors,
  networkLog,
  consoleLog,
}: EditorStallSnapshot) {
  if (!hydrated && disabled) {
    return {
      action: "reload",
      diagnostic: [
        `Unhydrated ${marker} editor at ${url}`,
        `loading=${loadingVisible}`,
        `lockDialog=${lockDialogVisible}`,
        `failedRequests=${JSON.stringify(failedRequests)}`,
        `consoleErrors=${JSON.stringify(consoleErrors)}`,
        `network=${JSON.stringify(networkLog ?? [])}`,
        `console=${JSON.stringify(consoleLog ?? [])}`,
      ].join(" | "),
    };
  }

  throw new Error(
    `Editor stayed unusable at ${url} (hydrated=${hydrated}, disabled=${disabled}, loading=${loadingVisible}, lockDialog=${lockDialogVisible}, failedRequests=${JSON.stringify(failedRequests)}, consoleErrors=${JSON.stringify(consoleErrors)})`,
  );
}
