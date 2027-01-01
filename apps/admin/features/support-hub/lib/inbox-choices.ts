import type { SupportCover } from "@asym/api/admin/support-hub/answers";

export interface InboxChoice {
  id: string;
  name: string;
  isCovered: boolean;
}

export type InboxNames = ReadonlyMap<string, string>;

export function inboxLabel({
  name,
  inboundAddress,
}: {
  name: string;
  inboundAddress: string | null;
}) {
  return inboundAddress ? `${name} (${inboundAddress})` : name;
}

export function inboxChoices(
  cover: { data: SupportCover | undefined; isError: boolean },
  userId: string | undefined,
): InboxChoice[] | undefined {
  if (!cover.data) {
    return cover.isError ? [] : undefined;
  }

  return cover.data.inboxes.map(({ id, name, people }) => ({
    id,
    name,
    isCovered: people.some((person) => person.id === userId),
  }));
}
