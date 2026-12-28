import type { IssueConnect } from "@olivercode/contracts";
import { z } from "zod";
import { fail } from "./driver.ts";

export type RequestJSON = (
  path: string,
  method?: "GET" | "POST" | "PUT" | "PATCH",
  body?: unknown,
) => Promise<unknown>;
export type IssueFetch = (url: URL, init: RequestInit) => Promise<Response>;
export function site(value: string) {
  if (!/^https:\/\/[a-z0-9.-]+\/?$/i.test(value)) fail("invalid_site");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return fail("invalid_site");
  }
  if (
    url.hostname !== value.slice(8).replace(/\/$/, "").toLowerCase() ||
    !url.hostname.split(".").every((x) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(x))
  )
    fail("invalid_site");
  return url.hostname;
}
const limited = z.object({
  errors: z.array(z.object({ extensions: z.object({ code: z.string() }).optional() })),
});
function check(status: number, data: unknown) {
  if (
    status === 429 ||
    limited.safeParse(data).data?.errors.some((x) => x.extensions?.code === "RATELIMITED")
  )
    fail("rate_limited");
  if (status === 401) fail("login_required");
  if (status === 403) fail("forbidden");
  if (status === 404) fail("not_found");
  if (status >= 300 && status < 400) fail("redirect");
  if (status >= 400 && status < 500 && status !== 408) fail("rejected");
  if (status < 200 || status >= 300) fail("offline");
  return data;
}
export function authenticated(
  input: Exclude<IssueConnect, { tracker: "github" }>,
  send: IssueFetch,
): RequestJSON {
  const jira = input.tracker === "jira";
  const origin = jira ? `https://${site(input.site)}` : "https://api.linear.app";
  const secret = input.secret;
  if (!/^[!-~]+$/.test(secret) || origin.includes(secret)) fail("invalid_secret");
  const authorization = jira
    ? `Basic ${Buffer.from(`${input.email}:${secret}`).toString("base64")}`
    : secret;
  return async (path, method = "GET", body) => {
    const url = new URL(path, origin);
    if (
      url.origin !== origin ||
      url.username ||
      url.password ||
      !(jira ? url.pathname.startsWith("/rest/") : url.pathname === "/graphql")
    )
      fail("wrong_scope");
    const response = await send(url, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: authorization,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => fail("offline"));
    if (response.redirected) fail("redirect");
    if (!response.ok && response.status !== 400) check(response.status, null);
    if (response.status === 204) return null;
    const raw = await response.text().catch(() => fail("offline"));
    if (raw.length > 16_000_000) fail("incomplete");
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return fail("invalid_response");
    }
    check(response.status, data);
    // Neither error bodies nor successful responses echoing credentials may cross this port.
    const encoded = JSON.stringify(data);
    if (
      encoded.includes(JSON.stringify(secret).slice(1, -1)) ||
      encoded.includes(authorization) ||
      (jira && encoded.includes(authorization.slice(6)))
    )
      fail("invalid_response");
    return data;
  };
}
