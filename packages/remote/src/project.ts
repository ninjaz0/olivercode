import {
  type Approval,
  type Entry,
  RemoteEntry,
  RemoteTask,
  type Task,
} from "@olivercode/contracts";

// Only explicitly supported fields leave the computer. In particular no attachments, secrets,
// session identifiers, private prompts, hidden thoughts, tool inputs or working directories.
export function protectedFile(path: string) {
  return /(?:^|[\\/])(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.ssh|\.aws|id_(?:rsa|ed25519|ecdsa|dsa)|credentials\.json|[^/\\]+\.(?:pem|key|pfx|p12|kdbx))(?:[\\/]|$)/i.test(
    path,
  );
}
export function clean(text: string) {
  return text.replace(
    /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)|\b(?:github_pat_|gh[pousr]_|sk-)[\w.-]{15,}|\bBearer\s+[\w.=/+-]{8,}|(?:password|authorization|api[_-]?key|access[_-]?token|cookie|secret|token)["']?\s*[:=]\s*["']?[^\s"']{6,}|#pair=[\w.-]{36,}/gi,
    "[已隐藏]",
  );
}
export function summary(task: Task) {
  const view = RemoteTask.parse(task);
  view.title = clean(view.title);
  if (view.progress) view.progress.label = clean(view.progress.label);
  return view;
}
function privateForm(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (
    ("format" in value && value.format === "password") ||
    ("isSecret" in value && value.isSecret === true)
  )
    return true;
  return Object.values(value).some(privateForm);
}
function card(a: Approval) {
  const desktop = a.toolKind === "olivercode" || a.scope !== undefined;
  const hidden =
    desktop ||
    a.paths.some(protectedFile) ||
    a.diffs.some((d) => protectedFile(d.path)) ||
    [
      a.title,
      a.command,
      a.rawInput,
      ...a.paths,
      ...a.diffs.flatMap((d) => [d.newText, d.oldText]),
    ].some((s) => s && clean(s) !== s);
  const detailsMissing = hidden || a.detailsMissing || a.rawInputTruncated;
  const options = a.options.filter(
    (option) =>
      !desktop &&
      (option.kind === "reject_once" || (!detailsMissing && option.kind === "allow_once")) &&
      a.options.filter((other) => other.optionId === option.optionId).length === 1,
  );
  return {
    requestId: a.requestId,
    title: clean(a.title),
    status: a.status,
    options,
    detailsMissing,
    selected: a.selected,
    command: hidden ? undefined : a.command,
    paths: hidden ? [] : a.paths,
    diffs: hidden ? [] : a.diffs,
    rawInput: hidden ? undefined : a.rawInput,
  };
}
export function project(e: Entry): RemoteEntry | undefined {
  const base = { entryId: e.entryId, turnId: e.turnId, at: e.at, kind: e.kind };
  switch (e.kind) {
    case "message":
      if (e.role === "thought") return;
      return RemoteEntry.parse({
        ...base,
        role: e.role,
        text: clean(e.text),
        messageId: e.messageId,
      });
    case "tool":
      return RemoteEntry.parse({ ...base, title: clean(e.title), status: e.status });
    case "plan":
      return RemoteEntry.parse({
        ...base,
        text: clean(e.markdown ?? e.steps.map((s) => s.content).join("\n")),
      });
    case "approval":
      return RemoteEntry.parse({ ...base, ...card(e.approval) });
    case "question": {
      const { requestId, message, status, schema, answer } = e.question;
      if (privateForm(schema) || clean(JSON.stringify(schema)) !== JSON.stringify(schema)) return;
      return RemoteEntry.parse({
        ...base,
        requestId,
        message: clean(message),
        status,
        schema,
        answer:
          answer && clean(JSON.stringify(answer)) === JSON.stringify(answer) ? answer : undefined,
      });
    }
  }
}
