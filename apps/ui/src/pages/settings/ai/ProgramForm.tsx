import { agentLocks, type SetupAgent } from "@olivercode/contracts";
import { useRef, useState } from "react";
import { useClient } from "../../../app/client.tsx";
import { useSettings } from "../../../app/settings.tsx";
import { Button, Icon, IconButton } from "../../../kit/basic.tsx";
import { ErrorLine } from "./controls.tsx";
import { copy, problem } from "./text.ts";
import type { View } from "./useSetup.ts";

// Split quoting only. No shell expansion, pipes, substitutions or backslash escapes.
function parseCommand(input: string) {
  let quote = "";
  let word = "";
  const parts: string[] = [];
  for (const c of input.trim()) {
    if (quote) {
      if (c === quote) quote = "";
      else word += c;
    } else if (c === '"' || c === "'") quote = c;
    else if (/\s/.test(c)) {
      if (word) parts.push(word);
      word = "";
    } else word += c;
  }
  if (word) parts.push(word);
  const command = parts.shift();
  if (quote || !command) throw new Error();
  return { command, args: parts };
}

type Field = { id: string; name?: string; suggested?: string };
export function ProgramForm({
  view,
  agent,
  keyLogin,
  onSaved,
  formId,
  pending,
  setPending,
}: {
  view: View;
  agent?: SetupAgent;
  keyLogin?: boolean;
  onSaved: () => void;
  formId: string;
  pending: string;
  setPending: (action: string) => void;
}) {
  const { setup, shell } = useClient();
  const { policy } = useSettings();
  const locked = agent ? agentLocks(policy, agent.agentId) : [];
  const [command, setCommand] = useState("");
  const [extra, setExtra] = useState(agent?.args.join("\n") ?? "");
  const [name, setName] = useState(agent?.name ?? "");
  const [fields, setFields] = useState<Field[]>(() => {
    const initial: Field[] =
      agent?.envNames.map((name) => ({ id: crypto.randomUUID(), name })) ?? [];
    if (keyLogin) {
      const known = new Map([
        ["codex", "OPENAI_API_KEY"],
        ["claude", "ANTHROPIC_API_KEY"],
        ["grok", "XAI_API_KEY"],
        ["anti", "GEMINI_API_KEY"],
      ]);
      const suggested = known.get(agent?.driverId ?? "");
      if (!suggested || !agent?.envNames.includes(suggested))
        initial.push({ id: crypto.randomUUID(), suggested });
    }
    return initial;
  });
  const formRef = useRef<HTMLFormElement>(null);
  const [error, showError] = useState("");
  function setError(message: string) {
    showError(message);
    if (message)
      requestAnimationFrame(() =>
        formRef.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: "nearest" }),
      );
  }
  const [tested, setTested] = useState(false);
  const args = () => (extra ? extra.split(/\r?\n/) : []);
  const draft = () => {
    const parsed = parseCommand(command);
    return { command: parsed.command, args: [...parsed.args, ...args()] };
  };
  async function pick() {
    setError("");
    setPending(copy.select);
    try {
      const { paths } = await shell.pickFiles({ multiple: false });
      if (paths[0]) {
        setTested(false);
        setCommand(`"${paths[0]}"`);
      }
    } catch {
      setError(copy.failedPick);
    } finally {
      setPending("");
    }
  }
  async function test() {
    setPending(copy.testing);
    setError("");
    setTested(false);
    try {
      const result = await setup.test({ agentId: "draft", ...draft() });
      if (!result.ok) setError(copy.failedTest);
      else setTested(true);
    } catch (e) {
      setError(problem(e, copy.failedTest));
    } finally {
      setPending("");
    }
  }
  async function save(form: HTMLFormElement) {
    if (pending) return;
    setError("");
    const data = new FormData(form);
    const env = new Map<string, string>();
    const seen = new Set<string>();
    for (const field of fields) {
      const key = field.name ?? String(data.get(`key-${field.id}`) ?? "").trim();
      const value = String(data.get(`value-${field.id}`) ?? "");
      if (!value && !field.name && (!key || field.suggested === key)) continue;
      if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(key) || seen.has(key.toUpperCase())) {
        setError(copy.invalidEnv);
        return;
      }
      if (
        value &&
        ((key === "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE" && !/^(?:[1-9]\d?|100)$/.test(value)) ||
          (key === "AGY_ADC_AUTH" && !/^(true|false)$/.test(value)))
      ) {
        setError(copy.invalidEnv);
        return;
      }
      seen.add(key.toUpperCase());
      if (!field.name || value) env.set(key, value);
    }
    setPending(copy.saving);
    try {
      if (agent) {
        const changes = new Map<string, string | null>(env);
        for (const key of agent.envNames)
          if (!fields.some((f) => f.name === key) && !env.has(key)) changes.set(key, null);
        const result = await setup.configure({
          agentId: agent.agentId,
          name: agent.removable && !locked.includes("name") ? name.trim() : undefined,
          args: locked.includes("args") ? undefined : args(),
          env: locked.includes("env") ? undefined : Object.fromEntries(changes),
        });
        void view.inspect(result);
      } else {
        if (!command.trim() || !name.trim()) {
          setError(copy.needName);
          return;
        }
        let launch: ReturnType<typeof draft>;
        try {
          launch = draft();
        } catch {
          setError(copy.invalidCommand);
          return;
        }
        if (!tested && !(await setup.test({ agentId: "draft", ...launch })).ok) {
          setError(copy.failedTest);
          return;
        }
        const result = await setup.addCustom({
          name: name.trim(),
          ...launch,
          env: Object.fromEntries(env),
        });
        void view.inspect(result);
      }
      onSaved();
    } catch (e) {
      setError(problem(e, copy.failedSave));
    } finally {
      setPending("");
    }
  }

  return (
    <form
      id={formId}
      ref={formRef}
      className="ai-form"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        void save(e.currentTarget);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
      }}
    >
      <fieldset disabled={!!pending}>
        <label className="fg">
          <span>{copy.name}</span>
          <input
            className="fld"
            readOnly={(!!agent && !agent.removable) || locked.includes("name")}
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {!agent && (
          <div className="fg">
            <span>{copy.custom}</span>
            <div className="f ai-gap">
              <input
                className="fld m"
                aria-label={copy.custom}
                placeholder={copy.example}
                value={command}
                onChange={(e) => {
                  setTested(false);
                  setCommand(e.target.value);
                }}
              />
              <IconButton icon="folder" label={copy.chooseProgram} onClick={() => void pick()} />
              <Button size="sm" disabled={!command.trim()} onClick={() => void test()}>
                {pending === copy.testing ? pending : copy.test}
              </Button>
            </div>
            {tested && (
              <span className="gr" role="status">
                {copy.works}
              </span>
            )}
          </div>
        )}
        <label className="fg">
          <span>{agent?.argumentTarget === "adapter" ? copy.adapter : copy.cli}</span>
          <small className="k3">
            {agent?.agentId.startsWith("custom-registry-") ? copy.editLocked : copy.argumentHelp}
          </small>
          <textarea
            readOnly={agent?.agentId.startsWith("custom-registry-") || locked.includes("args")}
            aria-label={copy.args}
            className="fld m"
            placeholder={copy.argumentsHint}
            value={extra}
            rows={2}
            onChange={(e) => {
              setTested(false);
              setExtra(e.target.value);
            }}
          />
        </label>
        <div className="fg">
          <span>{copy.fixed}</span>
          <small className="k3">{copy.fixedHint}</small>
        </div>
        <fieldset className="fg" disabled={locked.includes("env")}>
          <legend>{copy.environment}</legend>
          <small className="k3">{keyLogin ? copy.keyHelp : copy.private}</small>
          {agent?.driverId === "anti" && (
            <small className="k3">
              Gemini 密钥还需先在 Antigravity 中将 modelProvider 设为 gemini。云账号需先完成 Google
              Cloud 授权，启用 ADC 后可填项目和地区。
            </small>
          )}
          <div className="f ai-gap ai-presets">
            {(
              [
                ...(agent?.driverId === "anti"
                  ? [
                      ["Gemini 密钥", "GEMINI_API_KEY"],
                      ["云账号 ADC", "AGY_ADC_AUTH"],
                      ["云项目", "GOOGLE_CLOUD_QUOTA_PROJECT"],
                      ["云地区", "GOOGLE_CLOUD_LOCATION"],
                      ["Gemini 接口", "GOOGLE_GEMINI_BASE_URL"],
                    ]
                  : []),
                ...(agent?.driverId === "claude"
                  ? [["自动精简百分比", "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"]]
                  : []),
                ["HTTPS 代理", "HTTPS_PROXY"],
              ] as [string, string][]
            )
              .filter(([, key]) => !fields.some((f) => f.name === key || f.suggested === key))
              .map(([title, key]) => (
                <Button
                  key={key}
                  size="sm"
                  onClick={() =>
                    setFields((old) => [...old, { id: crypto.randomUUID(), suggested: key }])
                  }
                >
                  {title}
                </Button>
              ))}
          </div>
          {fields.map((field) => (
            <div className="f ai-gap" key={field.id}>
              {field.name ? (
                <span className="el sp m" title={field.name}>
                  {field.name}
                </span>
              ) : (
                <input
                  className="fld sm m"
                  defaultValue={field.suggested}
                  name={`key-${field.id}`}
                  aria-label={copy.key}
                  placeholder={copy.key}
                  spellCheck={false}
                />
              )}
              <input
                className="fld sm m"
                name={`value-${field.id}`}
                aria-label={copy.value}
                placeholder={
                  field.name
                    ? copy.replace
                    : field.suggested === "AGY_ADC_AUTH"
                      ? "输入 true 启用"
                      : field.suggested === "CLAUDE_AUTOCOMPACT_PCT_OVERRIDE"
                        ? "1 到 100"
                        : copy.value
                }
                type="password"
                autoComplete="new-password"
                spellCheck={false}
              />
              <IconButton
                icon="trash"
                label={copy.removeEnv(field.name ?? "")}
                onClick={() => setFields((old) => old.filter((f) => f.id !== field.id))}
              />
            </div>
          ))}
          <span>
            <Button
              size="sm"
              onClick={() => setFields((old) => [...old, { id: crypto.randomUUID() }])}
            >
              <Icon name="plus" size="xs" />
              {copy.addEnv}
            </Button>
          </span>
        </fieldset>
        <ErrorLine message={error} />
      </fieldset>
    </form>
  );
}
