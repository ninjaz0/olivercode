import { ServiceError, type TextProtocol } from "@olivercode/contracts";

// A model often runs on another computer at home or in the office, without a certificate.
const nearby =
  /^(?:localhost|127(?:\.\d+){3}|10(?:\.\d+){3}|192\.168(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}|\[::1\]|[\w-]+\.local)$/i;
type Endpoint = { protocol: TextProtocol; address: string };
export function normalize(address: string) {
  const url = URL.parse(address);
  if (
    !url ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /[?#\\]/.test(address) ||
    /\p{Cc}/u.test(address) ||
    (url.protocol !== "https:" && !(url.protocol === "http:" && nearby.test(url.hostname)))
  )
    throw new ServiceError("text_address");
  const base = url.href
    .replace(/\/+$/, "")
    .replace(/\/(?:chat\/completions|messages|models)$/i, "");
  let decoded: string;
  try {
    decoded = decodeURIComponent(base);
  } catch {
    throw new ServiceError("text_address");
  }
  if (base.length > 2048 || /(?:sk-[\w-]{16,}|gh[pousr]_[\w-]{16,})/i.test(decoded))
    throw new ServiceError("text_address");
  return base;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}
function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function count(n: unknown) {
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

async function request(
  target: Endpoint,
  key: string,
  signal: AbortSignal,
  job?: { model: string; prompt: string; maxTokens: number },
) {
  const claude = target.protocol === "claude";
  const headers: Record<string, string> = { accept: "application/json" };
  if (key) {
    if (claude) headers["x-api-key"] = key;
    else headers.authorization = `Bearer ${key}`;
  }
  if (claude) headers["anthropic-version"] = "2023-06-01";
  if (job) headers["content-type"] = "application/json";
  const path = job ? (claude ? "messages" : "chat/completions") : "models";
  try {
    const reply = await fetch(`${target.address}/${path}`, {
      signal,
      redirect: "error",
      credentials: "omit",
      headers,
      method: job ? "POST" : "GET",
      body: job
        ? JSON.stringify({
            model: job.model,
            messages: [{ role: "user", content: job.prompt }],
            ...(target.protocol === "openai"
              ? { max_completion_tokens: job.maxTokens }
              : { max_tokens: job.maxTokens }),
          })
        : undefined,
    });
    if (!reply.ok || !reply.body) {
      await reply.body?.cancel().catch(() => {});
      if (reply.status === 401 || reply.status === 403) throw new ServiceError("text_auth");
      if (reply.status === 429) throw new ServiceError("text_quota");
      if (reply.status === 404 || reply.status === 400) throw new ServiceError("text_model");
      throw new ServiceError("text_network");
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of reply.body) {
      size += chunk.byteLength;
      if (size > (job ? 2 : 16) * 1024 * 1024) throw new ServiceError("text_response");
      chunks.push(chunk);
    }
    return object(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  } catch (error) {
    if (error instanceof ServiceError) throw error;
    throw new ServiceError(signal.aborted ? "text_timeout" : "text_network");
  }
}

export async function models(target: Endpoint, key: string, signal: AbortSignal) {
  const reply = await request(target, key, signal);
  const ids = new Set<string>();
  for (const item of array(reply.data)) {
    const name = object(item).id;
    if (
      typeof name === "string" &&
      name.trim() &&
      name.length <= 256 &&
      !(key && name.includes(key)) &&
      !/\p{Cc}/u.test(name)
    )
      ids.add(name.trim());
    if (ids.size >= 5000) break;
  }
  if (!ids.size) throw new ServiceError("text_models");
  return [...ids].sort();
}

export async function write(
  target: Endpoint,
  key: string,
  model: string,
  prompt: string,
  signal: AbortSignal,
  outputCharacters = 400,
) {
  // Leave room for tokenization and reasoning without reserving a long answer for a title.
  const maxTokens = Math.min(6000, Math.max(1024, outputCharacters * 2 + 512));
  const reply = await request(target, key, signal, { model, prompt, maxTokens });
  const choice = object(array(reply.choices)[0]);
  const content =
    target.protocol === "claude"
      ? array(reply.content)
          .map(object)
          .filter((c) => c.type === "text" && typeof c.text === "string")
          .map((c) => c.text)
          .join("")
      : object(choice.message).content;
  if (
    typeof content !== "string" ||
    !content.trim() ||
    (key && content.includes(key)) ||
    choice.finish_reason === "length" ||
    reply.stop_reason === "max_tokens"
  )
    throw new ServiceError("text_response");
  const usage = object(reply.usage);
  const input = count(usage.input_tokens),
    output = count(usage.output_tokens);
  const costUsd =
    target.protocol === "openrouter" &&
    typeof usage.cost === "number" &&
    usage.cost >= 0 &&
    Number.isFinite(usage.cost)
      ? usage.cost
      : undefined;
  return {
    text: content,
    tokens:
      count(usage.total_tokens) ??
      (input !== undefined && output !== undefined ? count(input + output) : undefined),
    costUsd,
  };
}
