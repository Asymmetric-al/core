export function dropFocusLikeABrowser() {
  const observer = new MutationObserver(() => {
    const focused = document.activeElement;

    if (focused instanceof HTMLElement && focused.matches(":disabled")) {
      document.body.tabIndex = -1;
      document.body.focus();
      document.body.removeAttribute("tabindex");
    }
  });

  observer.observe(document.body, {
    subtree: true,
    attributes: true,
    attributeFilter: ["disabled"],
  });

  return () => observer.disconnect();
}
