import { ServiceError } from "@olivercode/contracts";
import { contextBridge, ipcRenderer, webUtils } from "electron";
import { change, request, state, type TaskWindows, windowChannel } from "./windows/protocol.ts";
import { channel, FilePath, type Layer, makeClient, Reply, secretCall } from "./wire.ts";

if (process.isMainFrame) {
  let layer: Layer = { revision: 0, modal: false, quit: false, dirty: false };
  const client = makeClient(
    (call) => {
      if (
        call.service === "shell" &&
        ["captureList", "captureChoose"].includes(call.method) &&
        !navigator.userActivation.isActive
      )
        throw new ServiceError("capture_gesture");
      return ipcRenderer.invoke(secretCall(call) ? channel.secret : channel.call, call);
    },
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
  const windows: TaskWindows = {
    async request(input) {
      return state.parse(await ipcRenderer.invoke(windowChannel, request.parse(input)));
    },
    subscribe(listener) {
      const receive = (_sender: unknown, raw: unknown) => listener(change.parse(raw));
      ipcRenderer.on(windowChannel, receive);
      return () => {
        ipcRenderer.removeListener(windowChannel, receive);
      };
    },
  };
  contextBridge.exposeInMainWorld("taskWindows", windows);

  // A native WebContentsView would otherwise paint over React dialogs. Track
  // the changing subtrees only, leaving ordinary status messages alone.
  window.addEventListener("DOMContentLoaded", () => {
    const selector = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';
    const dialogs = new Set<Element>();
    const drafts = new Set<Element>();
    function add(node: Element) {
      if (node.hasAttribute("data-oc-dirty")) drafts.add(node);
      if (node.matches(selector)) dialogs.add(node);
      if (node.childElementCount) {
        for (const child of node.querySelectorAll(selector)) dialogs.add(child);
        for (const child of node.querySelectorAll("[data-oc-dirty]")) drafts.add(child);
      }
    }
    function update() {
      let sheet = false;
      for (const node of dialogs) {
        if (!node.isConnected || !node.matches(selector)) dialogs.delete(node);
        else if (node.hasAttribute("data-oc-quit")) sheet = true;
      }
      const modal = dialogs.size > 0;
      for (const node of drafts)
        if (!node.isConnected || !node.hasAttribute("data-oc-dirty")) drafts.delete(node);
      const editing = drafts.size > 0;
      if (
        layer.revision &&
        layer.modal === modal &&
        layer.quit === sheet &&
        layer.dirty === editing
      )
        return;
      layer = { revision: layer.revision + 1, modal, quit: sheet, dirty: editing };
      ipcRenderer.send(channel.layer, layer);
    }
    add(document.documentElement);
    update();
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes" && record.target instanceof Element) {
          if (record.attributeName === "data-oc-dirty") drafts.add(record.target);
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
