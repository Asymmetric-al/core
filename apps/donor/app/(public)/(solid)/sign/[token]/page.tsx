import { connection } from "next/server";
import { Suspense } from "react";

import PageClient from "./page-client";

import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Document signing preview",
  description: "Preview a sample document and signature.",
};

/**
 * The sample is independent of the URL token. Keep its static body in the
 * prerendered shell.
 */
export default function Page() {
  return (
    <>
      {/*
       * `[dynamic]` fix from
       * https://nextjs.org/docs/messages/blocking-prerender-metadata-runtime.
       * This is a fallback route (a `[token]` with no `generateStaticParams`),
       * so its metadata resolves per request. This marker renders nothing and
       * declares that, which keeps the metadata out of the prerender while the
       * page body above still prerenders into the shell.
       */}
      <Suspense fallback={null}>
        <RequestTimeMetadataMarker />
      </Suspense>
      <PageClient />
    </>
  );
}

async function RequestTimeMetadataMarker() {
  await connection();
  return null;
}
