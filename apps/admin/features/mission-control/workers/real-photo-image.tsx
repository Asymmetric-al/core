"use client";

import { custodyImageSource } from "@asym/database/media-address";
import Image from "next/image";
import { useState } from "react";

export function RealPhoto({
  assetId,
  workerName,
}: {
  assetId: string;
  workerName: string;
}) {
  const [failed, setFailed] = useState(false);
  const source = custodyImageSource(`/api/media/${assetId}`);

  if (failed || source === null) {
    return (
      <p role="alert" className="text-sm">
        The real photo could not be opened.
      </p>
    );
  }

  return (
    <div onErrorCapture={() => setFailed(true)}>
      <Image
        src={source}
        alt={`Likeness of ${workerName}`}
        width={960}
        height={960}
        unoptimized
        className="h-auto max-h-80 w-full rounded-md object-contain"
      />
    </div>
  );
}
