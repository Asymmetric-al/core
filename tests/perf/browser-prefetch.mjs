export function directoryPrefetchCost(
  requests,
  target,
  linksPerView,
  readsPerRequest,
) {
  const link = new URL(target);
  const requestsPerLink = requests.filter(
    (request) =>
      request.prefetch === "1" &&
      new URL(request.url).pathname === link.pathname,
  ).length;
  return {
    link: link.pathname,
    linksPerView,
    requestsPerLink,
    readsPerRequest,
    admissionReadsPerDirectoryView:
      requestsPerLink * linksPerView * readsPerRequest,
  };
}
