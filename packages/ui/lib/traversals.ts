type TraversalGuard = (event: Event) => void;

const TRAVERSALS = ["popstate", "hashchange"] as const;

let guard: TraversalGuard | null = null;

function onTraversal(event: Event) {
  guard?.(event);
}

export function hearTraversalsFirst(): void {
  if (typeof window === "undefined") {
    return;
  }

  for (const type of TRAVERSALS) {
    window.addEventListener(type, onTraversal, true);
  }
}

export function guardTraversals(next: TraversalGuard): () => void {
  hearTraversalsFirst();
  guard = next;

  return () => {
    guard = null;
  };
}
