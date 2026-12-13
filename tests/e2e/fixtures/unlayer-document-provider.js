window.unlayer = {
  createEditor({ id }) {
    let activeDesign;
    const host = document.getElementById(id);
    const canvas = document.createElement("textarea");
    canvas.setAttribute("aria-label", "Document content");
    host.append(canvas);

    return {
      addEventListener(name, callback) {
        if (name === "editor:ready") {
          queueMicrotask(callback);
        }
      },
      removeEventListener() {},
      destroy() {
        canvas.remove();
      },
      loadDesign(design) {
        activeDesign = design;
        canvas.value =
          design.body.rows[0]?.columns[0]?.contents[0]?.values.text ?? "";
      },
      exportHtml(callback) {
        callback({ design: activeDesign, html: canvas.value });
      },
    };
  },
};
