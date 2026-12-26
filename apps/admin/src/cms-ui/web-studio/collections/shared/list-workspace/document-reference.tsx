"use client";

import { useEffect, useState } from "react";

import { runDetached } from "../../../../../../lib/detached";
import { fetchStudioFundName } from "../../../flows/studio-funds";
import { ReferenceId } from "./reference-id";
import { documentReferenceOf, useReferenceLabels } from "./reference-labels";

import type { JsonBodyObject } from "../../../../../../lib/value-guards";

const NO_ACCESSORS: readonly string[] = [];

function FundReference({ id, label }: { id: string; label: string }) {
  const [name, setName] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();

    runDetached(
      (async () => {
        const resolved = await fetchStudioFundName(id, controller.signal).catch(
          () => undefined,
        );

        if (!controller.signal.aborted) {
          setName(resolved);
        }
      })(),
    );

    return () => controller.abort();
  }, [id]);

  return <ReferenceId value={id} label={label} name={name} />;
}

/**
 * The record a document is for, by name ("for Grace Okafor"), as the lists
 * show it: the stored ID stays one copy away, and stands in (shortened)
 * when the viewer's list does not name it. Renders nothing for documents
 * without a reference.
 */
export function DocumentReference({
  data,
}: {
  data: JsonBodyObject | null | undefined;
}) {
  const reference = documentReferenceOf(data);

  const { labels } = useReferenceLabels(
    reference?.accessor === "missionaryId"
      ? [reference.accessor]
      : NO_ACCESSORS,
  );

  if (!reference) {
    return null;
  }

  const name = labels[reference.accessor]?.find(
    (option) => option.value === reference.id,
  )?.label;

  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span>for</span>
      {reference.accessor === "fundId" ? (
        <FundReference
          key={reference.id}
          id={reference.id}
          label={reference.idLabel}
        />
      ) : (
        <ReferenceId
          value={reference.id}
          label={reference.idLabel}
          name={name}
        />
      )}
    </span>
  );
}
