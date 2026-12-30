const REVEALED =
  /<div hidden id="S:([\da-f]+)">((?:(?!<\/div><script>)[\s\S])*)<\/div><script>(?:\$RB=\[\];\$RV=(?:(?!<\/script>)[\s\S])*?)?\$RC\("B:\1","S:\1"\)<\/script>/g;

const TIMER =
  "<script>requestAnimationFrame(function(){$RT=performance.now()});</script>";

export function lateInPlace(html: string) {
  let page = html.replace(TIMER, "");

  for (const [part, id, content = ""] of html.matchAll(REVEALED)) {
    const place = `<!--$?--><template id="B:${id}"></template><!--/$-->`;

    if (page.includes(place)) {
      page = page
        .replace(part, "")
        .replace(place, () => `<!--$-->${content}<!--/$-->`);
    }
  }

  return page;
}
