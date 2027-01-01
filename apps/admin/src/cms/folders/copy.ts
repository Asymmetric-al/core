export const FOLDER_HELPER_TEXT =
  "For staff organization only. Your website won’t change.";

export const FOLDERS_CHANGED =
  "Folders changed while the dialog was open. Review the updated summary before removing this folder.";

const NOTHING_IS_LOST =
  "Nothing will be deleted, unpublished or moved on the website.";

export function formatRemovalSummary({
  destinationName,
  itemCount,
  childFolderCount,
}: {
  destinationName: string | null;
  itemCount: number;
  childFolderCount: number;
}): string {
  const items = itemCount === 1 ? "1 item" : `${itemCount} items`;

  const folders =
    childFolderCount === 1 ? "1 folder" : `${childFolderCount} folders`;

  if (itemCount === 0 && childFolderCount === 0) {
    return `This folder is empty. ${NOTHING_IS_LOST}`;
  }

  if (destinationName !== null) {
    if (itemCount > 0 && childFolderCount > 0) {
      return `${items} will stay in “${destinationName}”, and ${folders} will move up one level. ${NOTHING_IS_LOST}`;
    }

    return itemCount > 0
      ? `${items} will stay in “${destinationName}”. ${NOTHING_IS_LOST}`
      : `${folders} will move up one level into “${destinationName}”. ${NOTHING_IS_LOST}`;
  }

  if (itemCount > 0 && childFolderCount > 0) {
    return `${items} will become Unfiled, and ${folders} will move to the top level. ${NOTHING_IS_LOST}`;
  }

  return itemCount > 0
    ? `${items} will become Unfiled. ${NOTHING_IS_LOST}`
    : `${folders} will move to the top level. ${NOTHING_IS_LOST}`;
}

export function formatRemovalCollision({
  childName,
  existingName,
  destinationName,
}: {
  childName: string;
  existingName: string;
  destinationName: string | null;
}): string {
  const place =
    destinationName === null ? "the top level" : `“${destinationName}”`;

  return `“${childName}” conflicts with “${existingName}” in ${place}. Rename one of them or move it elsewhere first.`;
}
