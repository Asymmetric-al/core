import "./react-server-layer";
import { createRequire } from "node:module";
import { text } from "node:stream/consumers";

import type { ReactNode } from "react";

interface FlightServer {
  readonly renderToReadableStream: (
    model: ReactNode,
    clientModules: Readonly<Record<string, never>>,
    options: { readonly onError: (error: unknown) => void },
  ) => ReadableStream<Uint8Array>;
}

function isFlightServer(value: unknown): value is FlightServer {
  return (
    typeof value === "object" &&
    value !== null &&
    "renderToReadableStream" in value &&
    typeof value.renderToReadableStream === "function"
  );
}

const flight: unknown = createRequire(import.meta.url)(
  "next/dist/compiled/react-server-dom-webpack/server.node",
);

export async function renderOnServer(model: ReactNode): Promise<string> {
  if (!isFlightServer(flight)) {
    throw new TypeError("Expected React's server renderer");
  }

  const failures: unknown[] = [];

  const rendered = await text(
    flight.renderToReadableStream(
      model,
      {},
      {
        onError(error) {
          failures.push(error);
        },
      },
    ),
  );

  if (failures.length > 0) {
    throw new AggregateError(failures, "The server render failed");
  }

  return rendered;
}
