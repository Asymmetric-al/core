type AnswerBack = (event: PopStateEvent) => void;

let listening = false;
let answer: AnswerBack | null = null;

export function listenForBack() {
  if (listening) {
    return;
  }

  listening = true;
  window.addEventListener("popstate", (event) => answer?.(event), true);
}

export function answerBack(next: AnswerBack): () => void {
  answer = next;

  return () => {
    if (answer === next) {
      answer = null;
    }
  };
}
