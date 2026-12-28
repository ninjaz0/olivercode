import {
  type Approval,
  type Entry,
  RemoteEntry,
  RemoteTask,
  remoteImageTypes,
  type Task,
} from "@olivercode/contracts";

// Never spread an engine record into a reply without projecting its public fields.
export function protectedFile(path: string) {
  return /(?:^|[\\/])(?:\.git|\.gnupg|\.kube|\.docker|\.config|\.codex|\.claude|\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc|\.ssh|\.aws|id_(?:rsa|ed25519|ecdsa|dsa)|credentials\.json|[^/\\]+\.(?:pem|key|pfx|p12|kdbx))(?:[\\/]|$)/i.test(
    path.normalize("NFKC"),
  );
}
export function clean(text: string) {
  return text.replace(
    /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)|\b(?:github_pat_|gh[pousr]_|sk-)[\w.-]{15,}|\bBearer\s+[\w.=/+-]{8,}|(?:password|authorization|api[_-]?key|access[_-]?token|cookie|secret|token)["']?\s*[:=]\s*["']?[^\s"']{6,}|#pair=[\w.-]{36,}/gi,
    "[已隐藏]",
  );
}
export function summary(task: Task) {
  const view = RemoteTask.parse({
    ...task,
    planReady: !!task.planReady,
    desktopOnly: !!task.secret || task.state === "login_required",
  });
  if (view.pending) view.pending = clean(view.pending);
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
  const local = a.toolKind === "olivercode" || a.scope !== undefined;
  const desktop = !!a.desktopOnly || a.toolKind === "secret" || a.toolKind === "login";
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
  const detailsMissing =
    hidden ||
    a.detailsMissing ||
    a.rawInputTruncated ||
    !(a.command?.trim() || a.paths.length || a.diffs.length || a.rawInput?.trim());
  const options = a.options.filter(
    (option) =>
      !desktop &&
      (!local ||
        (option.kind === "allow_once" ? option.optionId === "once" : option.optionId === "deny")) &&
      clean(option.name) === option.name &&
      (option.kind === "reject_once" || (!detailsMissing && option.kind === "allow_once")) &&
      a.options.filter((other) => other.optionId === option.optionId).length === 1,
  );
  return {
    requestId: a.requestId,
    toolKind: a.toolKind,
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
        visual:
          e.visual &&
          e.visual.kind !== "page" &&
          clean(JSON.stringify(e.visual)) === JSON.stringify(e.visual)
            ? e.visual
            : undefined,
        pictures: e.attachments?.flatMap((a, index) =>
          a.type === "image" && remoteImageTypes.safeParse(a.mimeType).success
            ? [{ id: `${e.entryId}/${index}`, mimeType: a.mimeType, data: a.data }]
            : [],
        ),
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
