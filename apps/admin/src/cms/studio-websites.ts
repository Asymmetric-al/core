export type StudioWebsite = { id: string; label: string };

type Presentation = { id: string; createdAt: string };

type ActiveWebsite = { id: string; host: string | null };

interface StudioWebsiteReads {
  active: () => Promise<readonly ActiveWebsite[] | null>;
  presentations: () => Promise<readonly Presentation[]>;
}

function byAge(left: Presentation, right: Presentation) {
  return (
    left.createdAt.localeCompare(right.createdAt) ||
    left.id.localeCompare(right.id)
  );
}

export async function readStudioWebsites(
  reads: StudioWebsiteReads,
): Promise<StudioWebsite[] | null> {
  try {
    const [active, presentations] = await Promise.all([
      reads.active(),
      reads.presentations(),
    ]);

    if (!active) {
      return null;
    }

    const hosts = new Map(active.map(({ id, host }) => [id, host]));

    return [...presentations]
      .sort(byAge)
      .map(({ id }, index) => ({
        id,
        label: hosts.get(id) ?? `Site ${index + 1}`,
      }))
      .filter(({ id }) => hosts.has(id));
  } catch {
    return null;
  }
}

export type StudioWebsiteChoice =
  | { kind: "unavailable" }
  | { kind: "empty" }
  | { kind: "choose"; refused?: true }
  | { kind: "selected"; website: StudioWebsite; canSwitch: boolean };

export function chooseStudioWebsite(
  sites: readonly StudioWebsite[] | null,
  siteId?: string,
): StudioWebsiteChoice {
  if (!sites) {
    return { kind: "unavailable" };
  }

  if (sites.length === 0) {
    return { kind: "empty" };
  }

  if (siteId !== undefined) {
    const website = sites.find((site) => site.id === siteId);

    return website
      ? { kind: "selected", website, canSwitch: sites.length > 1 }
      : { kind: "choose", refused: true };
  }

  if (sites.length === 1 && sites[0]) {
    return { kind: "selected", website: sites[0], canSwitch: false };
  }

  return { kind: "choose" };
}
