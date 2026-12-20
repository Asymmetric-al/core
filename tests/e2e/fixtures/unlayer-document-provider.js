window.unlayer = {
  createEditor({ id }) {
    let activeDesign;
    const host = document.querySelector(`[id="${CSS.escape(id)}"]`);
    const canvas = document.createElement("textarea");
    canvas.setAttribute("aria-label", "Document content");
    host.append(canvas);

    return {
      addEventListener(name, listener) {
        if (name === "editor:ready") {
          queueMicrotask(listener);
        }
      },
      removeEventListener: () => undefined,
      destroy() {
        canvas.remove();
      },
      loadDesign(design) {
        activeDesign = design;
        canvas.value =
          design.body.rows[0]?.columns[0]?.contents[0]?.values.text ?? "";
      },
      exportHtml(onExport) {
        onExport({ design: activeDesign, html: canvas.value });
      },
    };
  },
};
