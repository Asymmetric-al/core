export type EditorStallSnapshot = {
  url: string;
  marker: string;
  hydrated: boolean;
  disabled: boolean;
  loadingVisible: boolean;
  lockNoticeVisible: boolean;
  failedRequests: string[];
  consoleErrors: string[];
  networkLog?: string[];
  consoleLog?: string[];
};

const SCRIPT_NETWORK_CHANGE =
  /\[script\] \([^)]*net::ERR_NETWORK_CHANGED[^)]*\)/;

export function classifyEditorStall({
  url,
  marker,
  hydrated,
  disabled,
  loadingVisible,
  lockNoticeVisible,
  failedRequests,
  consoleErrors,
  networkLog,
  consoleLog,
}: EditorStallSnapshot) {
  const scriptNetworkChanged = failedRequests.some((entry) =>
    SCRIPT_NETWORK_CHANGE.test(entry),
  );

  if (!hydrated && disabled && scriptNetworkChanged) {
    return {
      action: "reload",
      diagnostic: [
        `Reloading unhydrated ${marker} editor at ${url} because a page script failed with net::ERR_NETWORK_CHANGED.`,
        `loading=${loadingVisible}`,
        `lockNotice=${lockNoticeVisible}`,
        `failedRequests=${JSON.stringify(failedRequests)}`,
        `consoleErrors=${JSON.stringify(consoleErrors)}`,
        `network=${JSON.stringify(networkLog ?? [])}`,
        `console=${JSON.stringify(consoleLog ?? [])}`,
      ].join(" | "),
    };
  }

  throw new Error(
    `Editor stayed unusable at ${url} (hydrated=${hydrated}, disabled=${disabled}, scriptNetworkChanged=${scriptNetworkChanged}, loading=${loadingVisible}, lockNotice=${lockNoticeVisible}, failedRequests=${JSON.stringify(failedRequests)}, consoleErrors=${JSON.stringify(consoleErrors)})`,
  );
}
