import { z } from "zod";
import { address, fail } from "./config.ts";
import { destination, request } from "./network.ts";
import { body } from "./transport.ts";

const word = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
export const provider = z.strictObject({
  resource: word,
  issuer: word,
  authorize: word,
  token: word,
  register: word.optional(),
  scope: word.optional(),
});
const resource = z.object({ resource: word, authorization_servers: z.array(word).min(1).max(16) });
const server = z.object({
  issuer: word,
  authorization_endpoint: word,
  token_endpoint: word,
  registration_endpoint: word.optional(),
  code_challenge_methods_supported: z.array(z.string()).max(32),
});
export const client = z.object({ client_id: word });
async function read(root: URL, candidates: URL[], signal: AbortSignal) {
  for (const url of candidates) {
    const res = await request(url, root, signal, {
      headers: new Headers({ accept: "application/json" }),
    });
    if (res.ok) return body(res, undefined, 65536);
    // Sites answer an unknown path in many ways. Only running out of paths is final.
    await res.body?.cancel();
  }
}
function locations(base: URL, name: string, append = false) {
  const path = base.pathname === "/" ? "" : base.pathname.replace(/\/$/, "");
  const suffix = `/.well-known/${name}`;
  return [
    new URL(suffix + path, base),
    ...(path ? [new URL(append ? path + suffix : suffix, base)] : []),
  ];
}
export async function discoverProvider(root: URL, challenge: string | null, cancel: AbortSignal) {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(15000)]);
  const bearer = challenge?.match(/(?:^|,\s*)Bearer\s+(.+)$/i)?.[1];
  const metadata = bearer?.match(/(?:^|,)\s*resource_metadata\s*=\s*"([^"]+)"/i)?.[1];
  const scope = bearer?.match(/(?:^|,)\s*scope\s*=\s*"([^"]+)"/i)?.[1];
  const paths = metadata
    ? [address(word.parse(metadata))]
    : locations(root, "oauth-protected-resource");
  // Servers built before the resource document was added are their own issuer.
  const info = resource.parse(
    (await read(root, paths, signal)) ?? {
      resource: root.href,
      authorization_servers: [root.origin],
    },
  );
  if (address(info.resource).origin !== root.origin) fail("connect_address");
  const issuer = info.authorization_servers[0] ?? fail("login_failed");
  const base = address(issuer);
  const [oauth] = locations(base, "oauth-authorization-server");
  if (!oauth) fail("login_failed");
  const data = server.parse(
    await read(root, [oauth, ...locations(base, "openid-configuration", true)], signal),
  );
  if (
    data.issuer.replace(/\/$/, "") !== issuer.replace(/\/$/, "") ||
    !data.code_challenge_methods_supported.includes("S256")
  )
    fail("login_failed");
  const config = provider.parse({
    resource: info.resource,
    issuer,
    scope,
    authorize: data.authorization_endpoint,
    token: data.token_endpoint,
    register: data.registration_endpoint,
  });
  await checkProvider(config, root, signal);
  return config;
}
export async function checkProvider(
  config: { issuer: string; authorize: string; token: string; register?: string },
  root: URL,
  signal: AbortSignal,
) {
  // Services often keep the token endpoint on their API host. The issuer's own document
  // vouches for it, and the user is shown the site that asks them to sign in.
  address(config.issuer);
  if (address(config.authorize).href === address(config.token).href) fail("connect_address");
  for (const raw of new Set([config.authorize, config.token, config.register])) {
    if (!raw) continue;
    const endpoint = address(raw);
    await destination(endpoint, root, signal);
  }
}
export async function register(root: URL, endpoint: string, redirect: string, signal: AbortSignal) {
  const response = await request(address(endpoint), root, signal, {
    headers: new Headers({ accept: "application/json", "content-type": "application/json" }),
    body: JSON.stringify({
      client_name: "OliverCode",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if ([400, 401, 403, 404, 405].includes(response.status)) return;
    fail("login_failed");
  }
  const result = client
    .extend({
      token_endpoint_auth_method: z.literal("none").optional(),
      redirect_uris: z.array(word).optional(),
    })
    .parse(await body(response, undefined, 65536));
  if (result.redirect_uris && !result.redirect_uris.includes(redirect)) fail("login_failed");
  return { client_id: result.client_id };
}
