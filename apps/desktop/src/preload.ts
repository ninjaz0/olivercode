import { ServiceError } from "@olivercode/contracts";
import { contextBridge, ipcRenderer, webUtils } from "electron";
import { channel, FilePath, type Layer, makeClient, Reply } from "./wire.ts";

if (process.isMainFrame) {
  let layer: Layer = { revision: 0, modal: false, quit: false, dirty: false };
  const client = makeClient(
    (call) => ipcRenderer.invoke(channel.call, call),
    (receive, shellReady) => {
      ipcRenderer.on(channel.event, (_sender, event: unknown) => receive(event));
      // Only the main process can turn a readiness probe into quit_requested.
      ipcRenderer.on(channel.quit, (_sender, id: unknown) => {
        if (Number.isSafeInteger(id) && shellReady()) ipcRenderer.send(channel.quit, id, layer);
      });
    },
  );
  client.shell.pathForFile = async (file) => {
    // Chromium supplies the backing path. An in-memory File has none.
    if (!(file instanceof File)) throw new ServiceError("invalid_file");
    const path = webUtils.getPathForFile(file);
    if (!FilePath.safeParse(path).success) throw new ServiceError("invalid_file");
    const reply = Reply.parse(await ipcRenderer.invoke(channel.file, path));
    if (!reply.ok) throw new ServiceError(reply.code);
    return FilePath.parse(reply.value);
  };
  contextBridge.exposeInMainWorld("olivercode", client);

  // A native WebContentsView would otherwise paint over React dialogs. Track
  // the changing subtrees only, leaving ordinary status messages alone.
  window.addEventListener("DOMContentLoaded", () => {
    const selector = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
    const dialogs = new Set<Element>();
    let draft: Element | null = document.querySelector("[data-oc-dirty]");
    function add(node: Element) {
      if (node.hasAttribute("data-oc-dirty")) draft = node;
      else if (node.childElementCount) draft = node.querySelector("[data-oc-dirty]") ?? draft;
      if (node.matches(selector)) dialogs.add(node);
      if (node.childElementCount) {
        for (const child of node.querySelectorAll(selector)) dialogs.add(child);
      }
    }
    function update() {
      let sheet = false;
      for (const node of dialogs) {
        if (!node.isConnected || !node.matches(selector)) dialogs.delete(node);
        else if (node.hasAttribute("data-oc-quit")) sheet = true;
      }
      const modal = dialogs.size > 0;
      const editing = !!draft?.isConnected && draft.hasAttribute("data-oc-dirty");
      if (
        layer.revision &&
        layer.modal === modal &&
        layer.quit === sheet &&
        layer.dirty === editing
      )
        return;
      if (!editing) draft = null;
      layer = { revision: layer.revision + 1, modal, quit: sheet, dirty: editing };
      ipcRenderer.send(channel.layer, layer);
    }
    add(document.documentElement);
    update();
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes" && record.target instanceof Element) {
          if (record.attributeName === "data-oc-dirty") draft = record.target;
          if (record.target.matches(selector)) dialogs.add(record.target);
        } else {
          for (const node of record.addedNodes) if (node instanceof Element) add(node);
        }
      }
      update();
    }).observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributeFilter: ["open", "role", "aria-modal", "data-oc-dirty", "data-oc-quit"],
    });
  });
}
