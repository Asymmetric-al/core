export interface LegacyRedirect {
  source: string;
  destination: string;
  permanent: boolean;
}

export const legacyRedirects: LegacyRedirect[] = [
  { source: "/mc", destination: "/", permanent: false },
  { source: "/mc/", destination: "/", permanent: false },
  { source: "/mc/:path*", destination: "/:path*", permanent: false },
];
