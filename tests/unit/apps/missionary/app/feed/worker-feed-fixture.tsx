import { serveWorkspace } from "../../layout-shell";
import { DraftTestProvider } from "../../../../fixtures/retained-drafts";
import { useWorkerFeedPageView } from "../../../../../../apps/missionary/app/feed/use-worker-feed-page-view";
import { WorkerFeedPageView } from "../../../../../../apps/missionary/app/feed/worker-feed-page-client";

type Feed = ReturnType<typeof useWorkerFeedPageView>;

export function serveFeed() {
  serveWorkspace("feed-worker", (path, init) => {
    if ((init.method ?? "GET") === "GET") {
      if (path === "/api/follower-requests?status=pending") {
        return Response.json({ requests: [] });
      }

      if (
        path === "/api/posts?status=draft&scope=own&limit=100&offset=0" ||
        path === "/api/posts?status=published&scope=own&limit=100&offset=0"
      ) {
        return Response.json({ posts: [] });
      }
    }

    throw new Error(`Unexpected feed request ${path}`);
  });
}

function ConnectedFeed({ project }: { project: (feed: Feed) => Feed }) {
  const feed = useWorkerFeedPageView();

  return <WorkerFeedPageView vm={project(feed)} />;
}

export function FeedView({ project }: { project: (feed: Feed) => Feed }) {
  return (
    <DraftTestProvider>
      <ConnectedFeed project={project} />
    </DraftTestProvider>
  );
}
