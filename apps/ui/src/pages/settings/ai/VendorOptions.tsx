import { type SetupAgent, VendorPreferences } from "@olivercode/contracts";
import { useState } from "react";
import { Button, Toggle } from "../../../kit/basic.tsx";
import { Sheet } from "../../../kit/overlay.tsx";
import { ErrorLine } from "./controls.tsx";
import { copy } from "./text.ts";
import type { View } from "./useSetup.ts";

type Props = { agent: SetupAgent; view: View };
function names(text: string) {
  return [...new Set(text.split(/[\s,，、]+/u).filter(Boolean))];
}
function Editor({ agent, view, close }: Props & { close: () => void }) {
  const current = agent.vendor;
  const driver = agent.driverId ?? agent.agentId;
  const claude = driver === "claude";
  const copilot = driver === "copilot";
  const [tools, setTools] = useState(current?.disabledTools?.join("、") ?? "");
  const [servers, setServers] = useState(current?.disabledServers?.join("、") ?? "");
  const [skills, setSkills] = useState(current?.disabledSkills?.join("、") ?? "");
  const [chrome, setChrome] = useState(!!current?.chrome);
  const [name, setName] = useState(current?.agent ?? "");
  const [invalid, showInvalid] = useState(false);
  const id = agent.agentId;
  const busy = view.busy.has(id);
  async function save() {
    const result = VendorPreferences.safeParse({
      ...(names(tools).length && { disabledTools: names(tools) }),
      ...(names(skills).length && { disabledSkills: names(skills) }),
      ...(names(servers).length && { disabledServers: names(servers) }),
      ...(chrome && { chrome: true }),
      ...(name.trim() && { agent: name.trim() }),
    });
    showInvalid(!result.success);
    if (!result.success) return;
    if (
      await view.act(id, copy.saving, copy.failedSave, () =>
        view.configure({ agentId: id, vendor: result.data }),
      )
    )
      close();
  }
  return (
    <Sheet label="专用选项" width={460} onClose={close} className="ai-sheet">
      <h3>{agent.name} · 专用选项</h3>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        {!claude && (
          <label className="fg">
            <span>{copilot ? "专用助手 ID" : "内置或项目助手 ID"}</span>
            <input
              className="fld m"
              placeholder="留空使用默认助手"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
        )}
        {(claude || copilot) && (
          <label className="fg">
            <span>停用工具</span>
            <input
              className="fld m"
              placeholder={claude ? "例如 Bash、WebFetch" : "例如 bash、edit"}
              value={tools}
              onChange={(e) => setTools(e.target.value)}
            />
          </label>
        )}
        {copilot && (
          <label className="fg">
            <span>停用工具服务</span>
            <input
              className="fld m"
              placeholder="例如 github-mcp-server、browser-use"
              value={servers}
              onChange={(e) => setServers(e.target.value)}
            />
          </label>
        )}
        {claude && (
          <>
            <label className="fg">
              <span>停用技能</span>
              <input
                className="fld m"
                placeholder="填写技能名，用顿号分隔"
                value={skills}
                onChange={(e) => setSkills(e.target.value)}
              />
            </label>
            <div className="sr">
              <span>
                配合 Chrome 扩展工作<small>需要已安装并登录 Claude in Chrome。</small>
              </span>
              <Toggle label="配合 Chrome 扩展工作" checked={chrome} onChange={setChrome} />
            </div>
          </>
        )}
        <small className="k3">仅对这台电脑上使用这个账号的新会话生效。</small>
        <ErrorLine
          message={invalid ? "请填名称或 ID，不要填路径、命令或启动参数。" : view.errors.get(id)}
        />
        <div className="bs">
          <Button disabled={busy} onClick={close}>
            {copy.cancel}
          </Button>
          <Button kind="primary" type="submit" disabled={busy}>
            {copy.save}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}

export function VendorOptions({ agent, view }: Props) {
  const [open, setOpen] = useState(false);
  const driver = agent.driverId ?? agent.agentId;
  if (!["claude", "kiro", "copilot"].includes(driver) || agent.source !== "builtin") return null;
  return (
    <div className="sr">
      <span>
        {driver === "claude"
          ? "工具、技能和浏览器"
          : driver === "copilot"
            ? "工具和专用助手"
            : "内置或项目助手"}
      </span>
      <span className="v">
        <Button size="sm" disabled={view.busy.has(agent.agentId)} onClick={() => setOpen(true)}>
          {agent.vendor?.agent ?? "设置"}
        </Button>
      </span>
      {open && <Editor agent={agent} view={view} close={() => setOpen(false)} />}
    </div>
  );
}
