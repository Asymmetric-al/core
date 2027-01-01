import { connection } from "next/server";

import type { Metadata } from "next";

import { WebStudioNotFoundView } from "@/src/cms-ui/web-studio/flows/WebStudioNotFoundView";

export const metadata: Metadata = {
  title: "Page not found",
  robots: { index: false, follow: false },
};

const NotFound = async () => {
  await connection();

  return <WebStudioNotFoundView />;
};

export default NotFound;
