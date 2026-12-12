"use client";

import {
  createCollection,
  localOnlyCollectionOptions,
} from "@tanstack/react-db";
import { useState } from "react";

function createStage<Row extends { id: string }>(fingerprint: string) {
  return {
    fingerprint,
    collection: createCollection(
      localOnlyCollectionOptions<Row, string>({
        getKey: (row) => row.id,
        initialData: [],
      }),
    ),
  };
}

export function useGridStaging<Row extends { id: string }>(
  fingerprint: string,
) {
  const [stage, setStage] = useState(() => createStage<Row>(fingerprint));

  if (stage.fingerprint === fingerprint) {
    return stage.collection;
  }

  const next = createStage<Row>(fingerprint);

  setStage(next);

  return next.collection;
}
