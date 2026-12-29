import type { DeviceApi, DeviceInfo, DeviceSession, Handlers } from "@olivercode/contracts";

type State = {
  session: DeviceSession;
  dark: boolean;
  large: boolean;
  horizontal: boolean;
  value: string;
  submitted: boolean;
};
function picture({ dark, large, horizontal, value, submitted }: State) {
  const canvas = document.createElement("canvas");
  const w = horizontal ? 820 : 390,
    h = horizontal ? 390 : 820;
  canvas.width = w * 2;
  canvas.height = h * 2;
  const c = canvas.getContext("2d");
  if (!c) throw new Error("canvas");
  c.scale(2, 2);
  const ink = dark ? "#f4eee4" : "#3b2d22",
    quiet = dark ? "#c6b6a3" : "#766654";
  function rect(x: number, y: number, width: number, height: number, color: string, r = 0) {
    if (!c) return;
    c.fillStyle = color;
    c.beginPath();
    c.roundRect(x, y, width, height, r);
    c.fill();
  }
  function label(text: string, x: number, y: number, size: number, color = ink, bold = false) {
    if (!c) return;
    c.fillStyle = color;
    c.font = `${bold ? 600 : 400} ${size * (large ? 1.18 : 1)}px system-ui`;
    c.fillText(text, x, y);
  }
  rect(0, 0, w, h, dark ? "#241f1a" : "#fffbf4");
  label("9:41", 25, 34, 15, ink, true);
  label("5G    ▰", w - 85, 34, 14);
  label("山间咖啡", 24, 92, 29, ink, true);
  label("预约座位", w - 108, 90, 15, quiet);
  rect(22, 120, 346, 172, dark ? "#594638" : "#efdfcb", 22);
  c.fillStyle = dark ? "#82654d" : "#e2c7a6";
  c.beginPath();
  c.ellipse(240, 226, 78, 43, 0, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = "#fffaf0";
  c.lineWidth = 12;
  c.beginPath();
  c.arc(285, 203, 24, 0, Math.PI * 2);
  c.stroke();
  c.fillStyle = "#fffaf0";
  c.beginPath();
  c.arc(239, 202, 52, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = "#9d613c";
  c.beginPath();
  c.arc(239, 202, 44, 0, Math.PI * 2);
  c.fill();
  label("♥", 219, 221, 48, "#f3e0bf");
  label("南山路店", 44, 197, 21, ink, true);
  label("08:00 – 20:30", 44, 227, 15, quiet);
  if (horizontal) c.translate(390, -210);
  label("到店时间", 24, 349, 20, ink, true);
  for (const [i, s] of ["14:00", "15:00", "16:00"].entries()) {
    rect(24 + i * 117, 371, 106, 52, i === 1 ? "#7a4f32" : dark ? "#3b342b" : "#f1e9de", 14);
    label(s, 52 + i * 117, 404, 17, i === 1 ? "#fffaf0" : ink);
  }
  label("怎么称呼你", 24, 478, 19, ink, true);
  rect(24, 500, 342, 58, dark ? "#3b342b" : "#f1e9de", 14);
  label(value || "输入姓名", 42, 536, 17, quiet);
  rect(24, 598, 342, 58, "#75492f", 29);
  label(submitted ? "已预约" : "确认预约", 153, 634, 19, "#fffaf0", true);
  rect(138, 797, 114, 5, ink, 4);
  return {
    width: canvas.width,
    height: canvas.height,
    png: canvas.toDataURL().split(",")[1] ?? "",
  };
}
export function devicesMock(notify: (taskId: string) => void) {
  const views = new Map<string, State>();
  const running = new Map<string, Omit<State, "session">>();
  const devices: DeviceInfo[] = ["Pixel 10", "Pixel Fold"].map((name, index) => ({
    name,
    deviceId: `avd:${index}`,
    system: "Android 17",
    state: index ? "off" : "running",
    platform: "android",
    physical: false,
    transport: "virtual",
    features: [
      "tap",
      "swipe",
      "input",
      "key",
      "rotate",
      "font",
      "theme",
      "location",
      "logs",
      "tree",
      "power",
      "permission",
      ...(index ? ["fold" as const] : []),
    ],
  }));
  const mode = new URLSearchParams(globalThis.location?.search).get("devices");
  const empty = mode === "empty";
  if (mode === "usb" || mode === "low")
    devices.push({
      name: "Pixel 8 · 02af",
      deviceId: "phone:1",
      system: "Android 16",
      state: "running",
      platform: "android",
      physical: true,
      transport: "usb",
      features: ["tap", "swipe", "input", "key", "tree", "logs"],
    });
  if (mode === "ios")
    devices.unshift({
      name: "iPhone 17",
      deviceId: "ios:sample",
      system: "iOS 26",
      state: "running",
      platform: "ios",
      physical: false,
      transport: "virtual",
      features: [
        "power",
        "font",
        "theme",
        "location",
        "permission",
        "notify",
        "paste",
        "simulator",
      ],
    });
  let pending = mode === "ask";
  const ok = { ok: true } as const;
  return {
    async devicePending({ taskId }) {
      const device = devices[0];
      return pending && device ? { prompt: { id: "ask", taskId, turnId: "example", device } } : {};
    },
    async deviceAnswer({ taskId, decision }) {
      pending = false;
      const view = [...views.values()].find((v) => v.session.taskId === taskId);
      if (decision !== "deny" && view) {
        view.session = { ...view.session, agent: true, controlled: true };
      }
      notify(taskId);
      return ok;
    },
    async deviceCheck() {
      return {
        sdk: "C:\\Android\\Sdk",
        adb: empty ? undefined : "37.0.1",
        emulator: empty ? undefined : "36.4.5",
        tools: !empty,
        mac: mode === "ios",
        xcode: mode === "ios" ? "Xcode 26" : undefined,
        runtimes: mode === "ios" ? ["iOS 26"] : [],
        acceleration: empty ? "unknown" : "available",
        devices: empty ? [] : devices,
        problems: [],
      };
    },
    async deviceSessions({ taskId }) {
      return [...views.values()].map((v) => v.session).filter((v) => v.taskId === taskId);
    },
    async deviceOpen({ taskId, deviceId }) {
      const device = devices.find((d) => d.deviceId === deviceId);
      if (!device) throw new Error();
      device.state = "running";
      const session = {
        taskId,
        sessionId: crypto.randomUUID(),
        device,
        controlled: false,
        agent: false,
      };
      views.set(session.sessionId, {
        session,
        dark: false,
        large: false,
        horizontal: false,
        value: "",
        submitted: false,
        ...running.get(deviceId),
      });
      return session;
    },
    async deviceFrame({ sessionId }) {
      const view = views.get(sessionId);
      if (!view) throw new Error();
      if (view.session.device.physical && mode === "low") throw { code: "device_low" };
      return { ...picture(view), battery: view.session.device.physical ? 68 : undefined };
    },
    async deviceAct({ sessionId, operation: op }) {
      const view = views.get(sessionId);
      if (!view) throw new Error();
      switch (op.action) {
        case "tap":
          view.submitted = op.y > 0.7;
          break;
        case "input":
          view.value += op.text;
          break;
        case "key":
          view.submitted = false;
          break;
        case "rotate":
          view.horizontal = !!(op.rotation % 2);
          break;
        case "font":
          view.large = op.large;
          break;
        case "theme":
          view.dark = op.dark;
          break;
        case "tree":
          return { text: "标题 山间咖啡\n按钮 15:00\n输入框 怎么称呼你\n按钮 确认预约" };
        case "logs":
          return { text: "预约时间暂不可用" };
      }
      return {};
    },
    async deviceClose({ sessionId, taskId, powerOff }) {
      const view = views.get(sessionId);
      if (view) {
        const { session, ...state } = view;
        const { device } = session;
        if (powerOff) {
          device.state = "off";
          running.delete(device.deviceId);
        } else if (!device.physical) running.set(device.deviceId, state);
      }
      views.delete(sessionId);
      notify(taskId);
      return ok;
    },
    async deviceAgent({ sessionId, allow }) {
      const view = views.get(sessionId);
      if (view) {
        view.session = { ...view.session, agent: allow, controlled: false };
        notify(view.session.taskId);
      }
      return ok;
    },
  } satisfies Handlers<typeof DeviceApi>;
}
