import {
  parseRemoteInvite,
  REMOTE_PATH,
  type RemoteKeys,
  type RemoteTransport,
  remoteClient,
  remoteKey,
  remoteUUID,
} from "../../../packages/contracts/src/remote.ts";

declare global {
  interface Window {
    takeInvite(): string;
  }
}
let fragment = window.takeInvite();
export const invite = parseRemoteInvite(fragment);
export const shareId = /^#share=([a-f0-9-]{36})$/.exec(fragment)?.[1];
export const locator = /^#notice=([a-f0-9-]{36})$/.exec(fragment)?.[1];
fragment = "";
export const capabilities = {
  ios:
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1),
  standalone:
    matchMedia("(display-mode: standalone)").matches ||
    ("standalone" in navigator && navigator.standalone === true),
  worker: window.isSecureContext && "serviceWorker" in navigator,
  push:
    window.isSecureContext &&
    "PushManager" in window &&
    "Notification" in window &&
    "serviceWorker" in navigator,
  share: !!navigator.canShare,
  dark: matchMedia("(prefers-color-scheme: dark)"),
};
export { remoteKey, remoteUUID };
export type Device = { hostId: string; keys: RemoteKeys; digits?: string };
function transport(signal: AbortSignal) {
  const send: RemoteTransport = async (message) => {
    const control = new AbortController();
    const kill = () => control.abort();
    signal.throwIfAborted();
    signal.addEventListener("abort", kill, { once: true });
    const timer = setTimeout(kill, 32000);
    try {
      const response = await fetch(REMOTE_PATH, {
        method: "POST",
        body: JSON.stringify(message),
        headers: { "Content-Type": "application/json" },
        mode: "same-origin",
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
        signal: control.signal,
      });
      return await response.json();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", kill);
    }
  };
  return send;
}
export function connect(device: Device, signal: AbortSignal) {
  return remoteClient(transport(signal), device.keys, device.hostId);
}
export async function clockWarning(signal: AbortSignal) {
  if (!window.isSecureContext) return false;
  const response = await transport(signal)({
    type: "hello",
    protocol: 1,
    version: "1",
    features: [],
  });
  return (
    !!response &&
    typeof response === "object" &&
    "now" in response &&
    typeof response.now === "number" &&
    Math.abs(Date.now() - response.now) > 300000
  );
}
export async function pushSubscription(publicKey: string) {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return;
  const reg = await navigator.serviceWorker.ready;
  const manager = reg.pushManager;
  const old = await manager.getSubscription();
  const key = Uint8Array.from(atob(publicKey.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );
  const previous = old?.options.applicationServerKey;
  if (old && (!previous || !key.every((b, i) => b === new Uint8Array(previous)[i])))
    await old.unsubscribe();
  const result = await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const keys = result.toJSON().keys;
  if (!keys?.auth || !keys.p256dh) throw new Error();
  return { auth: keys.auth, p256dh: keys.p256dh, endpoint: result.endpoint };
}
export async function unsubscribe() {
  if (!capabilities.push) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  await sub?.unsubscribe();
  for (const n of (await reg?.getNotifications()) ?? []) n.close();
}
