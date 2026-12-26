type TraversalGuard = (event: Event) => void;

type EntryFinisher = (event: PopStateEvent) => void;

const TRAVERSALS = ["popstate", "hashchange"] as const;

let guard: TraversalGuard | null = null;
let finisher: EntryFinisher | null = null;

function onTraversal(event: Event) {
  if (guard) {
    guard(event);
  } else if (event instanceof PopStateEvent) {
    finisher?.(event);
  }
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

export function finishEntriesFirst(next: EntryFinisher): () => void {
  hearTraversalsFirst();
  finisher = next;

  return () => {
    if (finisher === next) {
      finisher = null;
    }
  };
}
