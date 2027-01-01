export function observeAnnouncements() {
  const messages: string[] = [];

  const selector =
    '[aria-live="polite"], [aria-live="assertive"], [role="status"], [role="alert"], [role="alertdialog"], [role="log"], [data-sonner-toast]';

  const observer = new MutationObserver((records) => {
    const changed = new Set<Element>();

    for (const record of records) {
      const target =
        record.target instanceof Element
          ? record.target
          : record.target.parentElement;

      const region = target?.closest(selector);

      if (
        region &&
        (record.type === "characterData" ||
          [...record.addedNodes].some((node) => node.textContent?.trim()))
      ) {
        changed.add(region);
      }

      for (const node of record.addedNodes) {
        if (node instanceof Element) {
          if (node.matches(selector)) {
            changed.add(node);
          }

          for (const added of node.querySelectorAll(selector)) {
            changed.add(added);
          }
        }
      }
    }

    for (const speaker of changed) {
      if (
        !speaker.isConnected ||
        speaker.closest(
          '[inert], [aria-hidden="true"], [hidden], dialog:not([open])',
        ) ||
        speaker.querySelector(selector)
      ) {
        continue;
      }

      const message = speaker.textContent?.trim();

      if (message) {
        messages.push(message);
      }
    }
  });

  observer.observe(document.body, {
    characterData: true,
    childList: true,
    subtree: true,
  });

  return { messages, disconnect: () => observer.disconnect() };
}
