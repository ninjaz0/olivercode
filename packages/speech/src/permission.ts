interface Frame {
  isMainFrame: boolean;
  requestingUrl?: string;
  securityOrigin?: string;
  embeddingOrigin?: string;
}

export function allowMicrophone(
  main: object,
  sender: object | null,
  home: string,
  url: string,
  permission: string,
  details: Frame,
  media: readonly string[] | undefined,
  origin = details.securityOrigin,
) {
  const host = new URL("/", home).href;
  const sameOrigin = (value?: string) => value === host || value === host.slice(0, -1);
  return (
    sender === main &&
    permission === "media" &&
    url === home &&
    details.isMainFrame === true &&
    details.requestingUrl === home &&
    !details.embeddingOrigin &&
    sameOrigin(origin) &&
    (details.securityOrigin === undefined || sameOrigin(details.securityOrigin)) &&
    media?.length === 1 &&
    media[0] === "audio"
  );
}

export async function permissionState(
  platform: string,
  ask: boolean,
  status: () => string,
  request: () => Promise<boolean>,
): Promise<"missing" | "granted" | "denied" | "undecided"> {
  if (platform !== "darwin" && platform !== "win32") return "missing";
  const state = status();
  if (state === "granted") return "granted";
  if (state === "denied" || state === "restricted") return "denied";
  if (platform === "darwin" && ask && state === "not-determined")
    return (await request()) ? "granted" : "denied";
  return "undecided";
}
