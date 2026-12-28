import { randomUUID } from "node:crypto";

const docs = new Map<string, string>();
const policy = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "media-src data:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "frame-ancestors olivercode://app",
].join("; ");
// Block transports outside Chromium's resource loader before any application script runs.
const bootstrap = `<script>for(const k of ["RTCPeerConnection","webkitRTCPeerConnection","RTCIceCandidate","WebTransport","WebSocket","PresentationRequest"])Object.defineProperty(window,k,{value:undefined,configurable:false});addEventListener("keydown",e=>{if(e.key==="Escape")parent.postMessage({jsonrpc:"2.0",method:"ui/notifications/escape"},"*")},true)</script>`;
export function toolDocument(html: string) {
  const url = `olivercode://widget/${randomUUID()}`;
  docs.set(url, html);
  setTimeout(() => docs.delete(url), 30000).unref();
  return url;
}
export function pendingDocument(url: string) {
  return docs.has(url);
}
export function takeDocument(url: string) {
  const body = docs.get(url);
  docs.delete(url);
  if (!body) return;
  return new Response(`<!doctype html><meta charset="utf-8">${bootstrap}${body}`, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": policy,
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      "Permissions-Policy":
        "camera=(), microphone=(), geolocation=(), clipboard-read=(), clipboard-write=(), fullscreen=(), usb=(), display-capture=()",
    },
  });
}
