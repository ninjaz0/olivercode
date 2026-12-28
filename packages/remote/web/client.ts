// Minimal pairing and task list when building the host without the full phone workspace.
import {
  parseRemoteInvite,
  REMOTE_PATH,
  type RemoteKeys,
  type RemoteReply,
  type RemoteTransport,
  remoteClient,
  remoteKey,
} from "@olivercode/contracts";

const main = document.querySelector("main") as HTMLElement;
const send: RemoteTransport = async (message) => {
  const result = await fetch(REMOTE_PATH, {
    method: "POST",
    body: JSON.stringify(message),
    headers: { "Content-Type": "application/json" },
    credentials: "omit",
    cache: "no-store",
    mode: "same-origin",
    redirect: "error",
  });
  return result.json();
};
function add(tag: string, text: string, parent: HTMLElement = main) {
  const node = document.createElement(tag);
  node.textContent = text;
  parent.append(node);
  return node;
}
function retry(message = "没连上。请检查电脑和手机的网络，再试一次。") {
  main.textContent = message;
  add("button", "重试").onclick = () => location.reload();
}
function explain(reply: RemoteReply, fallback: string) {
  if (reply.type !== "error") return fallback;
  const messages: Partial<Record<typeof reply.code, string>> = {
    upgrade_client: "请重新加载手机网页，更新后再连接。",
    upgrade_host: "请先在电脑上更新 OliverCode。",
    wrong_host: "这个地址的电脑已更换，请在电脑上核实后再扫码。",
    invalid_proof: "无法验证设备钥匙，请先解锁设备。",
    denied: "电脑没有允许这次连接，请重新扫码。",
    pair_expired: "配对码已过期，请在电脑上换一张二维码。",
    pair_used: "配对码已经用过，请在电脑上换一张二维码。",
    slow_down: "连接太频繁，请稍后再试。",
  };
  return messages[reply.code] ?? fallback;
}
function request<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject();
  });
}
const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 1200));

type Device = { keys: RemoteKeys; hostId: string };
async function storage() {
  const dbRequest = indexedDB.open("oc-host", 1);
  dbRequest.onupgradeneeded = () => dbRequest.result.createObjectStore("devices");
  const db = await request(dbRequest);
  const store = () => db.transaction("devices", "readwrite").objectStore("devices");
  const pending = await request<Device | undefined>(store().get("pending"));
  const current = await request<Device | undefined>(store().get("current"));
  return { store, current, pending };
}
async function open() {
  let invite = parseRemoteInvite(location.hash);
  history.replaceState(null, "", "/");
  const saved = await storage().catch(() => undefined);
  if (!saved) {
    retry("无法读取设备钥匙。请解锁设备，检查浏览器的安全连接和站点存储，再扫码。");
    return;
  }
  const { store, current, pending } = saved;
  let device = pending ?? current;
  let pairing = !!pending;
  if (invite) {
    const { hostId, fingerprint } = invite;
    if (!fingerprint && !crypto.subtle) {
      main.textContent = "缺少电脑的身份信息，请用手机重新扫码。";
      return;
    }
    const keys = await remoteKey(fingerprint);
    const client = remoteClient(send, keys, hostId);
    const response = await client.request({
      type: "pair",
      kind: "phone",
      name: /iPhone/.test(navigator.userAgent) ? "iPhone" : "手机浏览器",
      code: invite.code,
    });
    invite = undefined;
    if (response.type !== "pair") {
      main.textContent = explain(response, "配对码已失效，请在电脑上换一张二维码。");
      return;
    }
    const digits = response.request.digits;
    main.textContent = "请在电脑上核对数字，再点允许";
    add("h2", `${digits.slice(0, 2)} ${digits.slice(2)}`);
    device = { hostId, keys };
    pairing = true;
    await request(store().put(device, "pending"));
  }
  if (!device) {
    main.textContent = "请在电脑的「手机和其他电脑」里点「连手机」，用相机扫码。";
    return;
  }
  const client = remoteClient(send, device.keys, device.hostId);
  const hello = await client.hello();
  if (hello.type === "error") {
    main.textContent = explain(hello, "无法确认这台电脑，请重新扫码。");
    return;
  }
  const warning = document.querySelector("aside");
  if (warning) warning.hidden = Math.abs(Date.now() - hello.now) <= 300000;
  let session = await client.request({ type: "session" });
  while (session.type === "error" && session.code === "pending") {
    await wait();
    session = await client.request({ type: "session" });
  }
  if (session.type !== "session") {
    if (
      pairing &&
      session.type === "error" &&
      ["denied", "unpaired", "pair_expired"].includes(session.code)
    )
      await request(store().delete("pending"));
    main.textContent = explain(session, "连接已失效，请在电脑上重新配对。");
    return;
  }
  if (pairing) {
    // Keep the previous authorized key until this device has actually been approved.
    const slot = store();
    await Promise.all([request(slot.put(device, "current")), request(slot.delete("pending"))]);
  }
  if (!session.grant.permissions.includes("progress")) {
    main.textContent = "这台设备没有查看进度的权限。";
    return;
  }
  let cursor: import("@olivercode/contracts").RemoteCursor | undefined;
  const states: Record<string, string> = {
    queued: "排队中",
    running: "正在做",
    awaiting_approval: "等你同意",
    awaiting_answer: "等你回答",
    completed: "已完成",
    failed: "失败",
    interrupted: "已中断",
    stopped: "已停止",
    quota_exhausted: "额度用完",
    login_required: "请在电脑上登录",
  };
  for (;;) {
    const reply = await client.request({ type: "tasks", cursor, waitMs: 20000 });
    if (reply.type === "unchanged") continue;
    if (reply.type !== "tasks") {
      main.textContent = explain(reply, "连接已断开，请在电脑上检查权限。");
      return;
    }
    cursor = reply.cursor;
    main.textContent = reply.tasks.length ? "当前任务" : "还没有任务";
    for (const task of reply.tasks) {
      const section = add("section", "");
      add("h2", task.title, section);
      add(
        "p",
        [states[task.state] ?? "请在电脑上查看", task.progress?.label].filter(Boolean).join(" · "),
        section,
      );
    }
  }
}
void open().catch(() => retry());
