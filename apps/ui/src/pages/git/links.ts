import { type AppClient, credential, ForgeRepo } from "@olivercode/contracts";

export type Destination = { repo: ForgeRepo; number?: number; branch?: string; taskId?: string };
export function projectLink(value: string): Destination | undefined {
  if (credential.test(value) || /[\p{Cc}\p{Bidi_Control}\\]/u.test(value)) return;
  const m =
    /^https:\/\/([\w.-]+)\/([\w-]+)\/([\w.-]+?)(?:\.git)?\/(?:pull\/([1-9]\d*)(?:\/(?:files|commits|checks))?|tree\/([^?#]+?))\/?(?:[?#].*)?$/i.exec(
      value,
    );
  if (!m) return;
  const repo = ForgeRepo.safeParse({ host: m[1]?.toLowerCase(), owner: m[2], name: m[3] }).data;
  if (!repo) return;
  if (m[4] && Number.isSafeInteger(Number(m[4]))) return { repo, number: Number(m[4]) };
  if (m[5]) {
    try {
      const branch = decodeURIComponent(m[5]);
      if (
        !branch.startsWith("-") &&
        !/[\p{Cc}\p{Bidi_Control}~^:?*[\\\s]|\.\.|@\{/u.test(branch) &&
        branch.split("/").every((p) => p && !p.startsWith(".") && !p.endsWith(".lock"))
      )
        return { repo, branch };
    } catch {
      /* Invalid escaping is not a branch. */
    }
  }
}
export const repoURL = (repo: ForgeRepo) => `https://${repo.host}/${repo.owner}/${repo.name}`;
export function remoteRepo(url: string) {
  const m =
    /^(?:https:\/\/|ssh:\/\/git@|git@)([\w.-]+)(?:\/|:)([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
      url,
    );
  return m
    ? ForgeRepo.safeParse({ host: m[1]?.toLowerCase(), owner: m[2], name: m[3] }).data
    : undefined;
}
export async function lookupPulls(client: AppClient, taskId?: string, dir?: string) {
  let repo = taskId
    ? (await client.forge.target({ taskId }).catch(() => undefined))?.repo
    : undefined;
  if (!repo && dir) {
    const { remotes } = await client.git.remotes({ workDir: dir });
    const remote =
      remotes.find((x) => x.name === "origin") ?? (remotes.length === 1 ? remotes[0] : undefined);
    if (remote) repo = remoteRepo(remote.url);
  }
  if (!repo) return null;
  const status = await client.forge.connection({ host: repo.host, repo });
  if (!status.active || status.api !== "ok") return { repo, pulls: [] };
  const { pulls } = await client.forge.list({ repo, account: status.active, page: 1, taskId });
  return { repo, pulls };
}

const openEvent = "olivercode:repository";
export function openRepository(url: string, taskId?: string) {
  const destination = projectLink(url);
  if (!destination) return false;
  const event = new CustomEvent<Destination>(openEvent, {
    detail: { ...destination, taskId },
    cancelable: true,
  });
  return !window.dispatchEvent(event);
}
export function onRepository(fn: (d: Destination) => void) {
  const listener = (evt: Event) => {
    const event = evt as CustomEvent<Destination>;
    event.preventDefault();
    fn(event.detail);
  };
  window.addEventListener(openEvent, listener);
  return () => window.removeEventListener(openEvent, listener);
}
