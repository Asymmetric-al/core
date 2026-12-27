"use client";

import { useLibraryEntry } from "./resource-library-data";
import { useStartingGuideEntry } from "./starting-guide-data";

interface Entry {
  readonly data: { readonly state: "offered" | "not_offered" } | undefined;
  readonly isError: boolean;
}

const mayOffer = ({ data, isError }: Entry) =>
  data ? data.state === "offered" : isError;

export function useResourcesOffered({ enabled }: { enabled: boolean }) {
  const guide = useStartingGuideEntry({ enabled });

  const library = useLibraryEntry({
    enabled: enabled && guide.data?.state === "not_offered",
  });

  return mayOffer(guide) || mayOffer(library);
}
