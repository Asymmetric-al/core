import { connection } from "next/server";
import { Suspense } from "react";

async function RequestHostMetadataMarker() {
  await connection();

  return null;
}

export function RequestHostMetadata() {
  return (
    <Suspense fallback={null}>
      <RequestHostMetadataMarker />
    </Suspense>
  );
}
