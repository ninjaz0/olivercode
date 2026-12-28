import {
  type AppSettings,
  type Handlers,
  type MainSpeechMethods,
  ServiceError,
  SpeechApi,
  type SpeechProvider,
  voiceProviders,
} from "@olivercode/contracts";
import type { Vault } from "@olivercode/setup";
import { spokenAudio, wav } from "@olivercode/speech/audio";
import { narrate, transcribe } from "@olivercode/speech/cloud";
import { recordings, speechKeys, writeAudio } from "./speechFiles.ts";
import type { Grants } from "./transport.ts";
import { type Call, invoke } from "./wire.ts";

type Settings = AppSettings["voice"];
type Options = {
  root: string;
  vault: Vault;
  preferences: () => Settings;
  real: () => boolean;
  visible: () => boolean;
  call: (call: Call, grants?: Grants) => Promise<unknown>;
  confirm: (message: string, detail: string) => Promise<boolean>;
  choose: () => Promise<string | undefined>;
  save: () => Promise<string | null>;
  grant: (path: string) => void;
  transport?: typeof fetch;
};
type Operation = "recognize" | "translate" | "read";
const ok = { ok: true } as const;
type Session = {
  id: string;
  settings: Settings;
  taskId?: string;
  trial: boolean;
  seq: number;
  size: number;
  frames: Buffer[];
  abort: AbortController;
  timer?: NodeJS.Timeout;
  finishing: boolean;
};
export function speechMain(o: Options) {
  const keys = speechKeys(o.root, o.vault);
  const clips = recordings(o.root, () => o.preferences().keepAudio);
  const permitted = new Set<string>();
  let active: Session | undefined;
  let saying: { id: string; source: SpeechProvider | "melo"; abort: AbortController } | undefined;
  let revision = 0;
  let ready = false;
  const interval = setInterval(() => {
    if (ready) void clips.prune().catch(() => {});
  }, 60_000);
  interval.unref();
  function real() {
    if (!o.real()) throw new ServiceError("simulation_only");
    if (!o.visible()) throw new ServiceError("cancelled");
  }
  const chosen = (p: Settings): Operation =>
    p.translate && p.destination === "openai" ? "translate" : "recognize";
  function check(provider: SpeechProvider, op: Operation) {
    real();
    const p = o.preferences();
    if (
      op === "read"
        ? p.narration !== provider
        : !p.input || p.destination !== provider || chosen(p) !== op
    )
      throw new ServiceError("cancelled");
  }
  function allowed(provider: SpeechProvider, op: Operation) {
    check(provider, op);
    if (!permitted.has(`${provider}/${op}`)) throw new ServiceError("voice_consent");
  }
  async function permit(provider: SpeechProvider, op: Operation) {
    check(provider, op);
    const before = revision;
    const id = `${provider}/${op}`;
    if (permitted.has(id)) return;
    if (!(await keys.has(provider))) throw new ServiceError("voice_key");
    const name = voiceProviders[provider].name;
    const send =
      op === "read" ? "要朗读的文字会离开这台电脑。这是 AI 合成的声音。" : "录音会离开这台电脑。";
    const charge = op === "read" ? "按文字或音频用量扣费" : "按录音时长或音频用量扣费";
    const operation = op === "read" ? "朗读" : op === "translate" ? "翻译成英语" : "识别";
    if (
      !(await o.confirm(
        `允许把${op === "read" ? "文字" : "录音"}交给 ${name} ${operation}？`,
        `${send}\n使用你自己的密钥，由 ${name} ${charge}，以账号套餐为准。服务商可能按其政策留存数据。\n这次打开软件期间生效，失败时不会改用其他服务。`,
      ))
    )
      throw new ServiceError("cancelled");
    check(provider, op);
    if (before !== revision) throw new ServiceError("cancelled");
    permitted.add(id);
  }
  async function access(provider: SpeechProvider, op: Operation, signal: AbortSignal) {
    allowed(provider, op);
    const key = await keys.read(provider);
    allowed(provider, op);
    if (signal.aborted) throw new ServiceError("cancelled");
    return { provider, key, signal, transport: o.transport };
  }
  function forget() {
    revision++;
    permitted.clear();
    if (saying) void cancelReading(saying.id).catch(() => {});
    active?.abort.abort();
  }
  const main: Handlers<{ methods: typeof MainSpeechMethods; events: typeof SpeechApi.events }> = {
    async prepareOnline({ provider }) {
      await permit(provider, chosen(o.preferences()));
      return ok;
    },
    async keyStatus({ provider }) {
      return { saved: o.real() && (await keys.has(provider)) };
    },
    async setKey({ provider, secret }) {
      real();
      reset();
      await keys.set(provider, secret);
      return ok;
    },
    async deleteKey({ provider }) {
      real();
      reset();
      await keys.set(provider);
      return ok;
    },
    async importModel(input) {
      const folder = await o.choose();
      if (!folder || !o.visible()) throw new ServiceError("cancelled");
      await o.call({ service: "speech", method: "importModel", input }, { folder });
      return ok;
    },
    async recordings() {
      return clips.list();
    },
    async listen({ clipId }) {
      return { audio: (await clips.read(clipId)).toString("base64") };
    },
    async attach({ clipId }) {
      if (!o.visible()) throw new ServiceError("access_denied");
      const path = await clips.attach(clipId);
      o.grant(path);
      return { path };
    },
    async saveCopy({ clipId }) {
      const target = await o.save();
      if (!target) throw new ServiceError("cancelled");
      await writeAudio(target, await clips.read(clipId));
      return ok;
    },
    async erase({ clipId }) {
      await clips.erase(clipId);
      return ok;
    },
  };
  const forward = (method: string, input: unknown) => o.call({ service: "speech", method, input });
  function release(session: Session) {
    session.abort.abort();
    clearTimeout(session.timer);
    session.frames.length = 0;
    if (active === session) active = undefined;
  }
  function cancel(session: Session) {
    release(session);
    return forward("cancel", { sessionId: session.id }).catch(() => {});
  }
  function watch(session: Session) {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => void cancel(session), 45000);
  }
  function current(id: string) {
    if (!active || active.id !== id || active.finishing) throw new ServiceError("speech_inactive");
    return active;
  }
  async function cancelReading(sessionId: string) {
    if (saying?.id !== sessionId) return;
    const { abort, source } = saying;
    saying = undefined;
    abort.abort();
    if (source === "melo") await forward("cancelSynthesis", { sessionId });
  }
  const calls: Pick<
    Handlers<typeof SpeechApi>,
    "start" | "push" | "finish" | "cancel" | "synthesize" | "cancelSynthesis"
  > = {
    async start(input) {
      const settings = o.preferences();
      if (!o.visible() || !settings.input) throw new ServiceError("access_denied");
      if (active) throw new ServiceError("speech_busy");
      if ((input.destination ?? "local") !== settings.destination)
        throw new ServiceError("cancelled");
      if (settings.destination !== "local") allowed(settings.destination, chosen(settings));
      const session: Session = {
        id: input.sessionId,
        settings,
        taskId: input.taskId,
        trial: !!input.trial,
        seq: 0,
        size: 0,
        frames: [],
        abort: new AbortController(),
        finishing: false,
      };
      active = session;
      watch(session);
      try {
        await forward("start", input);
        if (session !== active) throw new ServiceError("cancelled");
        return ok;
      } catch (e) {
        release(session);
        throw e;
      }
    },
    async push(input) {
      const session = current(input.sessionId);
      const bytes = Buffer.from(input.pcm, "base64");
      if (
        !bytes.length ||
        bytes.length % 2 ||
        bytes.length > 32000 ||
        session.size + bytes.length > 9600000 ||
        input.seq !== session.seq
      )
        throw new ServiceError("invalid_audio");
      session.seq++;
      session.size += bytes.length;
      watch(session);
      if (
        session.settings.destination !== "local" ||
        (!session.trial && session.settings.keepAudio)
      )
        session.frames.push(bytes);
      try {
        await forward("push", input);
        return ok;
      } catch (e) {
        release(session);
        throw e;
      }
    },
    async finish(input) {
      const s = current(input.sessionId);
      s.finishing = true;
      clearTimeout(s.timer);
      try {
        const result = SpeechApi.methods.finish.output.parse(await forward("finish", input));
        if (s.abort.signal.aborted) throw new ServiceError("cancelled");
        const pcm = Buffer.concat(s.frames);
        let text = result.text;
        const target = s.settings.destination;
        if (target !== "local") {
          const speech = spokenAudio(pcm, result.regions ?? [], s.settings.filterPauses);
          const op = chosen(s.settings);
          text = speech.length
            ? await transcribe(
                await access(target, op, s.abort.signal),
                speech,
                s.settings.language,
                op === "translate",
              )
            : "";
        }
        if (s.abort.signal.aborted) throw new ServiceError("cancelled");
        if (!s.trial && pcm.length && s.settings.keepAudio && o.preferences().keepAudio) {
          // Saving is optional. A full disk cannot discard a good transcript.
          const recording = await clips.put(wav(pcm), s.taskId).catch(() => undefined);
          return { text, recording, notSaved: !recording };
        }
        return { text };
      } finally {
        release(s);
      }
    },
    async cancel({ sessionId }) {
      if (active?.id === sessionId) await cancel(active);
      return ok;
    },
    async synthesize(input) {
      const { source, sessionId: id } = input;
      if (saying) throw new ServiceError("speech_busy");
      const job = { id, source, abort: new AbortController() };
      saying = job;
      try {
        if (source === "melo") {
          const audio = await forward("synthesize", input);
          if (job.abort.signal.aborted) throw new ServiceError("cancelled");
          return SpeechApi.methods.synthesize.output.parse(audio);
        }
        await permit(source, "read");
        const credentials = await access(source, "read", job.abort.signal);
        const audio = await narrate(credentials, input.text, input.language, input.voice);
        if (job.abort.signal.aborted) throw new ServiceError("cancelled");
        return { audio };
      } finally {
        if (job === saying) saying = undefined;
      }
    },
    async cancelSynthesis(input) {
      await cancelReading(input.sessionId);
      return ok;
    },
  };
  function reset() {
    forget();
    if (active) void cancel(active);
  }
  return {
    dispatch: (call: Call) =>
      Object.hasOwn(main, call.method)
        ? invoke(main, call)
        : Object.hasOwn(calls, call.method)
          ? invoke(calls, call)
          : o.call(call),
    reset,
    refresh() {
      ready = true;
      const settings = o.preferences();
      if (
        active &&
        (!settings.input ||
          active.settings.destination !== settings.destination ||
          active.settings.translate !== settings.translate ||
          active.settings.keepAudio !== settings.keepAudio)
      )
        void cancel(active);
      if (saying && saying.source !== settings.narration)
        void cancelReading(saying.id).catch(() => {});
      void clips.prune().catch(() => {});
    },
    deleted(task: string) {
      if (active?.taskId === task) void cancel(active);
      void clips.prune(task).catch(() => {});
    },
    validate: clips.validate,
    bind: (paths: string[], task: string) => clips.bind(paths, task),
    async close() {
      clearInterval(interval);
      reset();
      await clips.close();
    },
  };
}
