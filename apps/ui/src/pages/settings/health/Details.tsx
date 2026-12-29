import type { HealthBackup, MaintenanceKind, MaintenancePlan } from "@olivercode/contracts";
import { useCallback, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { Button, Empty, IconButton, Spinner } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { bytes } from "../catalog.ts";
import { useAction, useRead } from "../useAction.ts";
import { LocalSheet } from "./local/Local.tsx";
import { names as localNames } from "./local/text.ts";
import ActivitySheet from "./Memory.tsx";
import { space } from "./Notices.tsx";

const privacy = [
  [
    "留在这台电脑上",
    [
      "任务、对话、没发送的草稿、附件、同意记录和用量统计保存在本机。",
      "定时任务、工作流、运行记录和选取的请求字段保存在本机。启用网络请求后，只在本机接收带签名的请求。桌面退出后，已启动的后台服务会继续运行。",
      "选择窗口后只在本机预览截图和识别文字。取消不保存，放进草稿后按普通附件保存，点击发送时才交给 AI。",
      "草稿图片放在 draft-images，大段粘贴另存的文本放在 pasted-text。",
      "导入的主题图片、样式和提示音保存在数据目录的 appearance 文件夹里。",
      "开启终端文字记录后才会保存这个任务的输出，最长保留 7 天。",
      "查看任务占用时，只查本软件启动的任务、检查和子进程的内存等数字。",
      "备份可能保留已经删掉的内容，直到你清理备份。",
      "手动导入旧对话时会读取你选的来源，用量预览不会读文件。",
      "运行记录只写时间、动作和错误代号，不写对话或文件内容。",
      "命令行和后台服务通过仅限本机当前用户的套接字或命名管道通信。耗时、处理器和内存记录只留在本机。",
      "手机网页的启动异常只记录时间和错误类别，保存在该设备的浏览器内，最多七天，可随时清除。",
      "说话输入默认在本机识别，不保存也不上传录音。打开「保留原始录音」后，录音放在本机，最多留七天。",
      "有安全保存功能的密钥和敏感变量会用系统加密，系统不支持时只在本次运行中使用。",
      "你给 AI 的密钥放在项目外的临时文件里，只供它这一轮的命令读取，做完就删。连接 1Password 后，只在你检查、挑选或同意时读取，软件只记名称和位置。",
      "电脑状况和用量回顾只在本机处理，软件不会上传使用数据、崩溃报告或诊断。",
      "系统通知可能显示任务名称和待处理的内容。",
    ],
  ],
  [
    "什么时候会联网",
    [
      "「手机和其他电脑」默认关闭。已配对电脑只直连你保存的地址，或用系统 SSH 将对方的本机服务接到本机。连接会定期取回获准的任务摘要。自动选机会比对项目文件的内容摘要。搬家时选中的文件和交接摘要直接传到对方，两台电脑本地保留备份。下载保存在你选择的位置。终端输出和逐个任务允许的网页画面可能含有私人信息。设备钥匙加密保存在系统中，无法加密时仅本次有效。开启后只在选定的网络上提供网页，设备经你核准后才能按权限读取任务、回答、同意或发消息。电脑只保存设备公钥的摘要。手机会在浏览器保存看过的任务和草稿，退出或收到撤销后清除。离线设备要等重连才能知道已撤销。已另存的文件不受影响。开启提醒后，电脑向浏览器推送服务发送加密的固定短句和定位编号，或向你填的群机器人发送固定短句。订阅和群地址只在电脑加密保存，无法加密时只在内存中保留。未使用的上传图片一天后清理。",
      "确认家庭网络时，电脑在本机保存网关硬件地址与网段的摘要。家庭 HTTP 会加密配对和任务内容，但无法阻止有人替换网页。请只在信得过的网络使用。设备钥匙以普通数据存放在该浏览器中。",
      "使用 Tailscale 时会查询本机的私网状态，经确认才临时转发网页。点下载会打开 Tailscale 官网。申请 HTTPS 证书时，机器域名会出现在公开的证书透明度日志中。",
      "网络代理默认跟随系统。新连接会按目标网站查询系统代理，环境变量优先，本机和局域网直连。软件通过仅本机可用的临时端口转发，代理可看到目标地址和未加密的请求内容。",
      "点「试一下」才会测试 GitHub 和你装了的 AI 的官网，不发送账号或对话。手填的代理地址用系统加密，不支持时仅本次有效。",
      "用 AI 时，所选程序会按它的条款处理消息和它读取的文件，也可能经过你填的代理或接口地址。",
      "「让别的 AI 用」通过本机通道把选定项目的任务和消息交给获准的应用。请保管好每份配置，撤销后对方已读的内容仍可能保留。",
      "外接工具的小应用在隔离页面里显示，禁止自行联网。你确认后才会把参数送回原工具。页面和结果随任务保存在本机备份中。",
      "常用工具清单随软件提供。试连或使用外接工具会启动你确认的程序，或联系指定网址。需要登录时会查找授权网站。点登录才会登记应用并打开浏览器，网站不同会先问你。调用会发送你同意的参数。",
      "工作流可定时查询指定的工单和合并请求。按你选的步骤，相关字段和结果可能发给 AI。运行命令要单独同意。",
      "开启定时任务、闲时精简、意外退出后续接或预约继续后，软件会按设置调用 AI。",
      "启用小活模型后，生成标题、整理口述、翻译口述成英语或猜下一句时，会把相关文字交给选定的 AI。",
      "连接 1Password Connect 后，检查、选条目和读取密钥会用专用凭据访问你指定的服务。只有另行授权过的定时任务或流程步骤能自动读取对应字段。",
      "启用外部额度来源后，打开软件、每五分钟和点刷新时会用所填凭据向指定网址查询余额。不会跟随跳转，也不会据此自动续跑。",
      "浏览 AI 目录用的是本机清单，点开主页才会访问对应网站。",
      "安装或更新 AI 时会从厂商、GitHub、GitLab 或谷歌的下载站取文件。",
      "手动检查、定时提醒或自动更新会查询 npm 等官方来源。开启自动更新后，空闲时会下载并运行已授权的安装程序。",
      "克隆、查看远端变化、上传或下载时，Git 会连接项目指定的服务器。给项目打开自动更新后会定时取回。",
      "选择部分下载时，Git 可能再次取所选目录的文件。只有选了附属仓库，才会访问同站的附属仓库。连接或查看工单时，会访问你选的代码网站、Linear 或 Jira 站点。线上改动要先经你确认，派给 AI 前会列出将发送的资料。",
      "上传会发送提交内容，使用电脑上已有的登录方式需要你的同意。",
      "连接 GitHub、GitLab、Gitea、Forgejo、Bitbucket、Azure DevOps、GitCafe、Cursor Origin 或 TanStack Source 后，查看和处理合并请求时会访问所选站点。选择沿用本机登录时，软件会调用对应的命令行工具。手填的令牌由系统加密保存。按审查意见改时，发送的草稿会带上相关代码和讨论。盯着看时会定时查询，最长七天。",
      "改用在线语音后，录音或要念的文字会发给你选的服务商，第一次用会先问你。",
      "下载语音模型时会连接魔搭、Hugging Face 或 GitHub 的下载站。",
      "文案服务默认关闭。刷新模型会把凭据发给所填地址。按用途指定后，会把截短的任务要求、文案规则、改动摘要、口述或对话片段发给选定服务，可能收费。失败不自动重试。",
      "手机测试通过这台电脑上的开发工具读取画面。点安装指南时用浏览器访问 Google 或 Apple。截图放进草稿后由你发送。授权 AI 测试时，画面、读屏标签和报错可能发给所选 AI。连接安卓真机和授权 AI 分开确认，切出获准应用后停止 AI 控制。画面可能包含私人通知。接手可停止后续操作。",
      "内嵌网页会连接你打开的网站和它引用的服务，任务里的链接按设置在软件或系统浏览器里打开。AI 能列出本任务网页的站点。网页录屏由你回看后决定是否发送，按键提示跳过密码框和普通输入文字。",
      "只在你确认搜索后，把搜索词交给所选引擎。AI 可在本轮访问获准的网站，读取临时页内容、截图和报错。默认先问新网站，外站提交等操作单独确认。长期身份的网站数据留在本机。",
      "终端在本机检查预览地址，你同意执行的命令、定时检查和外接工具也可能联网。",
      "在 Windows 打开英语拼写建议时，会从谷歌下载词典，不会把输入的字发给谷歌。",
      "查看源码、反馈问题或打开组件主页时，浏览器会访问 GitHub 或 npm。",
    ],
  ],
] as const;

export const names = {
  ...localNames,
  repair: "修复记录",
  clean: "整理记录",
  reclaim: "归还磁盘空间",
  backups: "修复前的备份",
  history: "其他程序的用量",
  privacy: "隐私说明",
  tasks: "任务占用",
};
const reasons = {
  busy: "还有任务在进行，请稍后再试。",
  space: "可用空间不足或无法确认，请先腾出空间。",
  integrity: "发现数据损坏。为保护任务，已停止操作。",
  search: "有任务可能搜不到，将重建搜索记录。",
};
type Close = { onClose: () => void };
export function Details({
  kind,
  onClose,
  open,
}: { kind: keyof typeof names; open: (panel: "tasks" | "repair") => void } & Close) {
  if (kind === "diagnostics" || kind === "service" || kind === "policy")
    return <LocalSheet kind={kind} close={onClose} open={open} />;
  if (kind === "tasks") return <ActivitySheet onClose={onClose} />;
  return (
    <Sheet width={510} label={names[kind]} onClose={onClose} className="health-sheet">
      <div className="f">
        <h3>{names[kind]}</h3>
        <span className="sp" />
        <IconButton label="关掉" icon="x" onClick={onClose} />
      </div>
      {kind === "privacy" ? (
        privacy.map(([title, lines]) => (
          <section key={title}>
            <h4>{title}</h4>
            <ul>
              {lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </section>
        ))
      ) : kind === "backups" ? (
        <Backups onClose={onClose} />
      ) : kind === "history" ? (
        <History />
      ) : (
        <Preview kind={kind} onClose={onClose} />
      )}
    </Sheet>
  );
}
function Missing({ retry, hint = "没能读出记录，请重试。" }: { retry: () => void; hint?: string }) {
  return (
    <Empty>
      <span role="alert">{hint}</span> <Button onClick={retry}>重试</Button>
    </Empty>
  );
}
function History() {
  const { usage } = useClient();
  const { result, retry } = useRead(useCallback(() => usage.preview({}), [usage]));
  const labels = {
    time: "时间",
    model: "模型",
    input: "读入量",
    read: "缓存读取量",
    write: "缓存写入量",
    output: "写出量",
  };
  if (result === null) return <Missing retry={retry} />;
  return (
    <>
      <p>已关闭。这里只列出可能读取的位置，不会打开文件。以后要先得到你的同意。</p>
      {!result ? (
        <Spinner />
      ) : (
        result.map((entry) => (
          <section key={entry.source}>
            <h4>{entry.source === "claude" ? "Claude Code" : "Codex"}</h4>
            {entry.folders.map((dir) => (
              <div className="m" key={dir}>
                {dir}
              </div>
            ))}
            <p>只取{entry.fields.map((f) => labels[f]).join("、")}。</p>
          </section>
        ))
      )}
      <p>开头的 ~ 表示你的用户文件夹。不会导入对话、项目路径和登录信息。</p>
    </>
  );
}
function Backups({ onClose }: Close) {
  const { health } = useClient();
  const { result, retry } = useRead(useCallback(() => health.backups({}), [health]));
  const [picked, select] = useState<HealthBackup[]>([]);
  const [confirm, setConfirm] = useState(false);
  const { run, busy } = useAction(health, "没能删除全部备份，请核对后重试。");
  if (result === null) return <Missing retry={retry} />;
  if (!result) return <Spinner />;
  if (!result.length) return <Empty>还没有修复前的备份</Empty>;
  return (
    <>
      <p>这里只列出修复前备份的数据库。删除后不能恢复，不影响现在的任务和撤回用的文件。</p>
      {result.map((b) => (
        <label className="sr" key={b.id}>
          <input
            type="checkbox"
            disabled={busy}
            checked={picked.includes(b)}
            onChange={(e) => {
              select(e.target.checked ? [...picked, b] : picked.filter((v) => v.id !== b.id));
              setConfirm(false);
            }}
          />
          {new Date(b.at).toLocaleString("zh-CN")}
          <span className="v">{bytes(b.bytes)}</span>
        </label>
      ))}
      <div className="bs">
        <Button onClick={onClose}>取消</Button>
        <Button
          kind="danger"
          disabled={!picked.length || busy}
          onClick={() => {
            if (!confirm) return setConfirm(true);
            void run(() => health.removeBackups({ ids: picked.map((b) => b.id) })).then(() => {
              select([]);
              setConfirm(false);
              void retry();
            });
          }}
        >
          {confirm ? "确认永久删除" : `删除选中的 ${picked.length} 份`}
        </Button>
      </div>
    </>
  );
}
function change(p: MaintenancePlan) {
  switch (p.kind) {
    case "clean":
      return `将清理 ${p.expired} 条超过保留期的用量记录，再整理数据库。已经清理的记录不能恢复。`;
    case "reclaim":
      return "会重新排好数据库，把闲置空间还给电脑。实际归还大小以完成后的结果为准。";
    case "repair":
      return "先自动备份并校验，再重建搜索记录和索引。备份失败或检查不通过就停下。";
  }
}
function Preview({ kind, onClose }: { kind: MaintenanceKind } & Close) {
  const { health } = useClient();
  const { result, retry } = useRead(useCallback(() => health.preview({ kind }), [health, kind]));
  const { busy, run } = useAction(health, "记录已变化或有任务在进行，请重新预览。");
  if (result === null)
    return <Missing retry={retry} hint="暂时无法预览。请等任务结束，并确认磁盘可用。" />;
  if (!result)
    return (
      <p role="status">
        <Spinner /> 正在检查记录…
      </p>
    );
  const blocked = result.problems.some((p) => p !== "search");
  return (
    <>
      <p>{change(result)}</p>
      <div className="gp">
        <div className="sr">
          现有任务<span className="v">{result.records} 个</span>
        </div>
        <div className="sr">
          数据库占用<span className="v">{bytes(result.bytes)}</span>
        </div>
        <div className="sr">
          其中闲置<span className="v">{bytes(result.reusable)}</span>
        </div>
        <div className="sr">
          电脑可用<span className="v">{space(result.free)}</span>
        </div>
      </div>
      {result.problems.map((code) => (
        <p className="am" key={code}>
          {reasons[code]}
        </p>
      ))}
      <p>不删除任务、对话和撤回记录。可以中断，开始新任务时会自动停止。</p>
      <div className="bs">
        <Button onClick={onClose} disabled={busy}>
          取消
        </Button>
        <Button
          kind="primary"
          disabled={busy || blocked}
          onClick={() =>
            void run(() => health.run({ planId: result.planId })).then((ok) => {
              if (ok) onClose();
              else void retry();
            })
          }
        >
          {kind === "repair" ? "备份并修复" : names[kind]}
        </Button>
      </div>
    </>
  );
}
