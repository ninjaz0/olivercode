// The worker is isolated from the desktop environment. Keep only these network
// defaults here and take a fresh copy for each process instead of mutating env.
export interface NetworkDefaults {
  relay: string;
  inherited: Record<string, string>;
  direct: boolean;
  // No proxy is in use on this computer right now.
  idle: boolean;
}
let defaults: NetworkDefaults | undefined;
export function configureNetwork(value?: NetworkDefaults) {
  defaults = value;
}
export const localBypass = [
  "localhost",
  ".localhost",
  ".local",
  ".lan",
  ".home.arpa",
  "127.0.0.1",
  "::1",
  "[::1]",
  "0.0.0.0",
  "127.0.0.0/8",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
  "100.64.0.0/10",
  "fc00::/7",
  "fe80::/10",
].join(",");
export function networkEnvironment(
  source: NodeJS.ProcessEnv,
  options = defaults,
): NodeJS.ProcessEnv {
  if (!options) return source;
  const env = { ...source };
  const lookup = (key: string) =>
    env[key.toLowerCase()] ||
    env[key] ||
    options.inherited[key.toLowerCase()] ||
    options.inherited[key];
  const all = lookup("ALL_PROXY");
  const http = lookup("HTTP_PROXY") || all;
  const https = lookup("HTTPS_PROXY") || all || http;
  for (const [key, address] of [
    ["HTTP_PROXY", http],
    ["HTTPS_PROXY", https],
    ["ALL_PROXY", all],
  ] as const) {
    // Authenticated upstream URLs are used inside the main process only. Many programs
    // reject SOCKS in HTTP(S)_PROXY, so ALL_PROXY=socks5://… reaches them as HTTP.
    const value =
      address?.includes("@") || (key !== "ALL_PROXY" && /^socks/i.test(address ?? ""))
        ? options.relay
        : address || (options.direct ? undefined : options.relay);
    if (!value) continue;
    for (const name of [key, key.toLowerCase()]) {
      if (!env[name] || env[name]?.includes("@")) env[name] = value;
    }
  }
  const bypass = [
    ...new Set(
      [
        options.inherited.NO_PROXY,
        options.inherited.no_proxy,
        env.NO_PROXY,
        env.no_proxy,
        localBypass,
      ]
        .filter(Boolean)
        .join(",")
        .split(/[ ,]+/),
    ),
  ].join(",");
  env.NO_PROXY = env.no_proxy = bypass;
  if (
    (env.HTTPS_PROXY || env.HTTP_PROXY) &&
    ![env.HTTPS_PROXY, env.HTTP_PROXY].some((v) => v && /^socks/i.test(v))
  )
    env.NODE_USE_ENV_PROXY ??= "1";
  return env;
}
// A terminal belongs to the user and may start programs that outlive this app.
export function terminalEnvironment(source: NodeJS.ProcessEnv) {
  return defaults?.idle ? source : networkEnvironment(source);
}
export function relayEnvironment(relay: string) {
  return { HTTP_PROXY: relay, HTTPS_PROXY: relay, NO_PROXY: localBypass };
}
export function networkRelay() {
  return defaults?.relay;
}
export function networkSecrets() {
  const relay = networkRelay();
  return relay ? [relay, new URL(relay).password] : [];
}
