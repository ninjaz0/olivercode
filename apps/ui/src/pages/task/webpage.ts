// HTML blocks in conversations are text only. A template is inert (no browsing
// context, scripts or resource loads) and none of its nodes leave the template.
export function webpageText(value: string) {
  const frame = document.createElement("template");
  frame.innerHTML = value;
  const body = frame.content;
  for (const node of body.querySelectorAll(
    "script,style,noscript,iframe,object,embed,svg,template,head,title",
  ))
    node.remove();
  for (const element of body.querySelectorAll("br,p,div,section,h1,h2,h3,h4,h5,h6,li,tr"))
    element.after("\n");
  return body.textContent?.trim() ?? "";
}
type Block = { type: string; value?: string; children?: Block[] };
export function pageBlocks() {
  return (tree: Block) => {
    for (const node of tree.children ?? []) {
      if (node.type !== "html" || !node.value) continue;
      const value = webpageText(node.value);
      node.type = "paragraph";
      node.children = [{ type: "text", value }];
      delete node.value;
    }
  };
}
