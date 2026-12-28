import {
  type AppClient,
  type Computer,
  type RemoteProject,
  type RemoteReply,
  remoteChunk,
  remoteImageLimit,
  remoteImageTypes,
  ServiceError,
} from "@olivercode/contracts";
import { status, w } from "./text.ts";

export type Option = { peer: Computer; project: RemoteProject };
type Result = Extract<RemoteReply, { type: "capacity" }>;
export const issues = {
  login: "AI 还没登录",
  memory: "内存紧张",
  project: "没有可用项目，或 AI 未登录",
  busy: "正在忙",
  quota: "额度已用完",
  manual: "仅手动",
  ambiguous: "有多个同名项目",
  different: "项目内容不一致",
  version: "请更新对方电脑",
  connection: "检查失败",
  ready: "可以接手",
  blocked: "未允许派任务",
  unknown: "项目版本还没确认",
  unconfirmed: "请先查回执",
};
export function blocked(p: Computer) {
  if (p.status !== "online") return status[p.status];
  if (p.unconfirmed?.length) return issues.unconfirmed;
  if (!p.features.includes("capacity")) return issues.version;
  if (
    !p.grant?.permissions.includes("compose") ||
    !p.grant.permissions.includes("progress") ||
    p.grant.taskIds
  )
    return issues.blocked;
}
export function choose(
  peers: Computer[],
  options: Option[],
  anchor: Option,
  agentId: string,
  checks: Map<Option, Result>,
) {
  const version = checks.get(anchor)?.version;
  return peers
    .map((peer) => {
      const matches = options.filter(
        (o) => o.peer === peer && o.project.name === anchor.project.name,
      );
      const target = peer === anchor.peer ? anchor : matches.length === 1 ? matches[0] : undefined;
      const result = target && checks.get(target);
      const why =
        blocked(peer) ??
        (peer.weight === "manual"
          ? issues.manual
          : !matches.length
            ? issues.project
            : !target
              ? issues.ambiguous
              : !target.project.agents.some((a) => a.agentId === agentId)
                ? issues.login
                : !result
                  ? issues.connection
                  : result.issue
                    ? issues[result.issue]
                    : !version || version === "unknown"
                      ? issues.unknown
                      : result.version !== version
                        ? issues.different
                        : undefined);
      return {
        peer,
        target,
        why,
        version,
        score:
          { high: 0, normal: 1, low: 2, manual: 3 }[peer.weight ?? "normal"] +
          (result?.load ?? 0) * 4 +
          (1 - (peer.reliability ?? 1)) * 0.9,
      };
    })
    .sort((a, b) => Number(!!a.why) - Number(!!b.why) || a.score - b.score);
}
export async function upload(
  client: AppClient["computers"],
  hostId: string,
  photos: { mimeType: string; data: string }[],
) {
  const ids: string[] = [];
  for (const photo of photos) {
    const imageId = crypto.randomUUID(),
      mimeType = remoteImageTypes.parse(photo.mimeType);
    const size = atob(photo.data).length;
    if (size > remoteImageLimit) throw new ServiceError("invalid_image");
    for (let offset = 0; offset < size; ) {
      const reply = await client.visit({
        hostId,
        call: {
          type: "upload",
          imageId,
          mimeType,
          size,
          offset,
          data: photo.data.slice((offset / 3) * 4, ((offset + remoteChunk) / 3) * 4),
        },
      });
      if (reply.type !== "upload" || reply.offset !== Math.min(size, offset + remoteChunk))
        throw new Error(w.failed);
      offset = reply.offset;
    }
    ids.push(imageId);
  }
  return ids;
}
