# 本机语音输入与朗读

## 选型与许可（2026-12-28 核对）

选用 sherpa-onnx-node 2.0.4、SenseVoiceSmall 2024-07-17 INT8 和 Silero VAD。CPU 就能识别中文、英文和混合口述。SenseVoiceSmall 支持指定语言和自动判断，能标出部分非语音事件。它按段识别，长句需要先分段，Silero 用来判断哪里有人声。朗读只选操作系统已装的本地中文声音。

- **识别程序**。The next-gen Kaldi team 的 [sherpa-onnx v2.0.4 许可原文](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/LICENSE) 是 Apache-2.0。第 2、3、4 条允许使用和再分发源码、二进制，发行时附许可全文、保留适用的声明，改过的文件要标出修改。所选 npm 包未带单独的 NOTICE，使用原包，不改上游文件。包内 ONNX Runtime 1.28.2 另有 [MIT 许可](https://github.com/microsoft/onnxruntime/blob/v1.28.2/LICENSE) 和 [第三方声明](https://github.com/microsoft/onnxruntime/blob/v1.28.2/ThirdPartyNotices.txt)，一并附上。
- **识别模型**。SenseVoiceSmall，阿里巴巴集团 FunAudioLLM / FunASR 团队，[原始模型](https://modelscope.cn/models/iic/SenseVoiceSmall)。[FunASR 模型开源协议 v1.1 原文](https://github.com/modelscope/FunASR/blob/414a50e35713c11d500c0dfe38741a028a8dfab3/MODEL_LICENSE) 第 2.1 条允许使用、复制、修改、分享，第 2.2 条要求署名、注明出处并保留模型名。[作者对第 3 条和分发的专门说明](https://github.com/QwenAudio/SenseVoice/blob/58bdc28d09728044675b405791e5188e28a0213c/MODEL_LICENSE.md) 明确第 3 条分配风险，允许免费、收费应用在设备上使用，允许转换、量化和用户单独下载。免费开源的 OliverCode 可按此方式提供。仍须遵守第 4–6 条的行为、终止及修订条款，发布前复核上游。下载前在语音设置中显示名称、作者、模型来源和许可，安装包保留说明。仓库代码的 MIT 许可不用于权重。
- **转换与词表**。[sherpa 官方用法](https://github.com/k2-fsa/sherpa/blob/master/docs/source/onnx/sense-voice/pretrained.rst) 指向 [转换仓库](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/tree/2365baeacb507f821a0c8120fcee3d484dba7a07)。其中 [LICENSE](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/blob/2365baeacb507f821a0c8120fcee3d484dba7a07/LICENSE) 指回 FunASR。[转换脚本](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/blob/2365baeacb507f821a0c8120fcee3d484dba7a07/export-onnx.py) 逐个导出原模型词元及编号。已用 [原始词表](https://modelscope.cn/models/iic/SenseVoiceSmall/resolve/master/tokens.json) 的 25,055 项按同一格式重建，与 tokens.txt 字节完全一致。
- **人声检测**。Silero Team 的 [Silero VAD 许可原文](https://github.com/snakers4/silero-vad/blob/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/LICENSE) 是 MIT，随应用分发并保留版权和许可全文。

## 发行文件

下表单位为字节。已逐包下载，对照 npm registry 的 SHA-512 integrity 校验，并检查文件清单。打包只取第一行和本机平台对应的一行，含 Node-API 模块、C API 和运行库。四种架构都有现成程序。现有整机打包清单的 Git 和启动器仅覆盖 Windows x64 及两种 Mac，Windows arm64 的整机发行需另行验证。

| 官方 npm 包 | 下载 | 展开 |
| --- | ---: | ---: |
| [JS 接口](https://registry.npmjs.org/sherpa-onnx-node/-/sherpa-onnx-node-2.0.4.tgz) | 15,399 | 75,280 |
| [Windows x64](https://registry.npmjs.org/sherpa-onnx-win-x64/-/sherpa-onnx-win-x64-2.0.4.tgz) | 9,321,134 | 24,531,005 |
| [Windows arm64](https://registry.npmjs.org/sherpa-onnx-win-arm64/-/sherpa-onnx-win-arm64-2.0.4.tgz) | 8,901,508 | 24,467,521 |
| [macOS arm64](https://registry.npmjs.org/sherpa-onnx-darwin-arm64/-/sherpa-onnx-darwin-arm64-2.0.4.tgz) | 10,822,267 | 36,968,201 |
| [macOS x64](https://registry.npmjs.org/sherpa-onnx-darwin-x64/-/sherpa-onnx-darwin-x64-2.0.4.tgz) | 12,045,255 | 40,578,989 |

用户确认下载后只取权重和词表，合计 239,549,735 字节，约 228.5 MiB。界面沿用设置页的单位写作「228.5 MB」。两份文件都优先取自[魔搭镜像](https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue)，备用来源是转换者的 [Hugging Face 仓库](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/tree/2365baeacb507f821a0c8120fcee3d484dba7a07)。已对照两边固定提交的文件大小和 SHA-256，并实际下载校验。镜像不改变模型作者、转换者和许可。

| 文件与固定下载地址 | 字节 | SHA-256 |
| --- | ---: | --- |
| model.int8.onnx · [魔搭](https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/73eca47697f980daa3d16112404174b6b950b514/model.int8.onnx) · [Hugging Face](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx) | 239,233,841 | `c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51` |
| tokens.txt · [魔搭](https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/73eca47697f980daa3d16112404174b6b950b514/tokens.txt) · [Hugging Face](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt) | 315,894 | `f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc` |
| [人声检测 silero_vad_16k_op15.onnx](https://raw.githubusercontent.com/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad_16k_op15.onnx) · 构建时获取 | 1,250,932 | `59892301a48e373121ff29ef512598b4e5ff7ebba1a461e05d490fb3c21b354b` |

## 许可核对记录

FunASR 1.1 第 2.1 条原文为「您可以在遵守本协议的前提下，自由地使用、复制、修改和分享[FunASR 软件]。」第 3 条有「仅作为参考和学习使用」的字样。模型作者在[专门说明](https://github.com/QwenAudio/SenseVoice/blob/58bdc28d09728044675b405791e5188e28a0213c/MODEL_LICENSE.md)中明确「允许商用」和「也可由用户单独下载」。第 4.2 条禁止无端诋毁、恶意抹黑、凭空谩骂，触犯会失去许可。第 5 条规定违约自动终止，须停止使用、复制、修改和分享。第 6 条规定新版协议公布后自动生效，继续使用表示接受。保留的署名为 **SenseVoiceSmall，阿里巴巴集团 FunAudioLLM / FunASR**，附原始模型、许可链接。ONNX INT8 由 sherpa-onnx 的 csukuangfj 转换并发布，其 LICENSE 指向 FunASR，没有另列宽松许可。

已核对 [sherpa-onnx-node 2.0.4](https://registry.npmjs.org/sherpa-onnx-node/2.0.4) 与上述四个原生包的 package.json。主包的其余可选依赖 [Windows ia32](https://registry.npmjs.org/sherpa-onnx-win-ia32/2.0.4)、[Linux x64](https://registry.npmjs.org/sherpa-onnx-linux-x64/2.0.4)、[Linux arm64](https://registry.npmjs.org/sherpa-onnx-linux-arm64/2.0.4) 也查了 npm 清单。八个包均声明 Apache-2.0。常用词使用 [pinyin-pro 3.29.5](https://registry.npmjs.org/pinyin-pro/3.29.5)，包内为 [MIT](https://github.com/zh-lx/pinyin-pro/blob/main/LICENSE)，保留版权与许可全文。以上均无 preinstall、install、postinstall、prepare 脚本，不增加构建脚本白名单。

## 取舍与边界

参考了 T3 Code 在 `1f00ab81` 的 `apps/server/src/speech` 的做法，没有复制代码。采用本机分段、先判断人声、常用词纠正、空闲释放和录音上限。用户能边说边改草稿。此轮只提供一个模型，固定用两个 CPU 线程识别、一个 CPU 线程检测人声。普通电脑无需显卡或驱动，也没有 GPU 初始化失败后再切回 CPU 的等待。

也核对了候选 Qwen3-ASR 0.6B。sherpa-onnx 2.0.4 有 [Node 的 CPU 调用示例](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/nodejs-addon-examples/test_asr_non_streaming_qwen3_asr.js)，已核对 `qwen3Asr` 配置和运行库支持。[官方 INT8 模型压缩包](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2) 为 878,702,423 字节。首选模型有明确授权，下载量更小，直接读取三个原始文件就能工作。没有下载或对比运行 Qwen3-ASR，不据此判断两个模型的准确率。云端识别、给支持音频的 AI 直接发录音、用本机语言模型整理文稿都留待后续评估。

## 下载、权限与进程

- 从「设置 → 语音」或输入框的麦克风小窗点「下载」才开始。点进度按钮可取消，仍可打字、发送、切换任务。成功时提示「可以说话了」，用户再次按麦克风才开始录音。断网、磁盘不足和文件校验失败会在原处显示原因和重试按钮。关闭语音或平台不支持时隐藏麦克风。
- 每份文件单独换源。按实测跳转，只允许魔搭访问 `modelscope.cn` 和 `cdn-lfs-cn-1.modelscope.cn`，Hugging Face 访问 `huggingface.co` 和 `us.aws.cdn.hf.co`。限 HTTPS、默认端口、无账号信息、最多五次跳转，不允许两个来源互跳。首选来源连接或读数据停滞 10 秒，或一个至少 15 秒的区间内平均速度低于 64 KiB/s，就切换来源。最后一个来源允许慢速传输，停滞 30 秒提示重试。
- 只写清单内的固定文件名，不解压，不沿目录或文件链接写入，拒绝多重硬链接。先写同目录的 `.part`，同步文件，大小和 SHA-256 通过才改名。取消、断网或换源时按现有字节数续传。要求 `Content-Range` 精确匹配起点、终点和总量，兼容魔搭词表的 200 区间响应。服务器忽略 Range 且返回完整文件时从头写。整份摘要不符就删除坏文件，换源重取。若最后一个来源接续了坏的前半段，允许它从头再取一次。
- 设置页下载中显示当前文件来源，完成后显示最终提供权重的来源，保存在 `model.source`。旧版没有这份记录，按当时唯一的 Hugging Face 来源显示。启动识别前重新检查权重、词表和人声检测文件。旧版的 `vad.onnx` 校验通过就复用，否则核对随包文件再原子替换。删除前先等下载和子进程停止。
- 遵照 [Electron 的权限检查和请求接口](https://www.electronjs.org/docs/latest/api/session#sessetpermissionrequesthandlerhandler)，两处都核对窗口、主文档、精确页面地址、来源和仅请求音频。窗口要可见且已打开语音输入。预览仍在独立的全部拒绝会话中。查询系统状态不弹窗，用户主动点说话或试麦时才请求设备。macOS 提供麦克风用途声明，Windows 可以打开麦克风隐私设置。权限拒绝、无设备、设备忙和被拔掉分别提示。普通浏览器演示只用模拟设备。
- 页面用 AudioWorklet 生成 16 kHz、单声道、16 位小端 PCM，每包 200 毫秒，结束时送完尾包。Base64 只用于进程间传输。音频不写磁盘、不上传、不进日志。试麦只显示本机电平。切任务、禁用、隐藏窗口或取消会停止音轨并忽略迟到的结果。主进程在页面重新加载、崩溃或窗口关闭时也会取消识别。
- 引擎用单独的子进程装载原生库。工作目录设为模型目录，传给原生库的只有 ASCII 文件名，启动时不用 shell 拼路径。进程内由工作线程执行原生调用，主线程保留通信能力。崩溃、无效回复、单次调用 20 秒超时或取消时立即解除占用，终止该子进程。父进程失联时子进程自行退出。录音中 45 秒没有数据会回收，正常完成后相同语言可复用，空闲 3 分钟退出。
- 安装包带 `speech.mjs`、当前平台的原生库和接口包、核对过摘要的 Silero VAD，常用词代码打进语音进程。打包时按摘要缓存上游许可文本，成品的 `licenses/speech` 下有来源、许可、第三方声明和模型说明。SenseVoice 权重、词表及测试音频都不进安装包。

## 文字如何产生

Silero 每次看 512 个采样点，人声阈值 0.55，最短人声 220 毫秒，停顿约 500 毫秒后结算一段。保留最多 256 毫秒开头和 128 毫秒结尾，降低切掉首尾音节的风险。静音、过短片段和 SenseVoice 判为非语音的内容不出字。连续说话时约每 1.8 秒试读当前片段，约 15 秒强制分段。临时文字只显示在录音条。前端按时钟和采样数双重限制，最长 5 分钟，达到上限自动收尾并交回最终文字。服务也独立检查序号、包大小和总时长。自动按键模式下，按住至少 350 毫秒松手结束，短按后点「说完了」。还可以固定为按住说或按一下开始。

常用词按文件夹和全局两组去重，每组最多 200 个，每个最多 40 个字符。识别后按整词恢复英文大小写和空格，如 `oliver code` 恢复成 `OliverCode`。中文至少三个汉字，逐字同音同调且至多差一个字才纠正，如「张小明」可改为已保存的「张晓明」。多个词读音相同、有多音字或只有一两个字都不替换。这种办法无法补回漏听的词。去口头语只处理逗号、顿号分隔的独立「嗯」「呃」，保留「嗯。」「那个」「就是」和句中有意义的字。界面显示“去掉「嗯、呃」”，避免误导。

录音条只替代工具栏。按「说完了」将最终文字插入当前光标，选中文字时取活动端，不覆盖选区。按发送或发送快捷键会先完成识别，插入后由输入框原有的 `send` 发送当时的草稿，识别中重复按不会发两次。识别失败或没有人声时保留原草稿。切换或删除任务后不向其他任务插入或发送。输入法选字不触发取消和发送，编辑排队消息时只插入草稿。

回答区把按需取正文的函数交给 `useReadAloud`，只选 `localService === true` 的中文声音，每段开念前再次核对。跳过代码块、行内代码、网址和链接目标，保留链接标题。没有本机中文声音时隐藏按钮。支持停下、改语速和切任务停止，缺少逐字回调时按句更新进度。

## 第二轮实测与复查

macOS arm64，使用打包应用和含中文、空格的临时用户目录。魔搭下载到 6,391,040 字节时主动取消，重新创建服务后从同一位置续传，6.398 秒后两份文件校验通过。另保留魔搭权重的前 235,039,537 字节并模拟首选来源不可用，Hugging Face 实际返回剩余 4 MiB，3.220 秒后整份校验通过。未在大陆不同运营商网络或 Windows 真机上复测。

用打包版语音子进程识别下方同一份中文样例，冷启动耗时 716 毫秒，含收尾总计 1,005 毫秒，复用进程时总计 394 毫秒。两次均得到「开放时间早上9点至下午5点。」。每 75 毫秒采样子进程 RSS，冷启动观测峰值 730 MiB，复用后 736 MiB。随后分别输入 5 秒静音和 5 秒 440 Hz 正弦波，均返回空，整组峰值 740 MiB。关闭服务后确认子进程退出。另在回答区用模拟本机声音试读 6,200 字中英混排正文，600 段按原顺序拼回，正文一致，跳过了链接地址和代码块。

- 日常执行 `pnpm test:app`。测试用临时中文用户目录和带空格的中文安装路径，加载成品里的原生模块，用现场生成的合成信号和静音实际运行 Silero 检测并确认进程退出。此项不需要声卡和识别权重。输入框和回答操作用成品里的浏览器模拟服务，测试窗口无预加载脚本，拒绝所有设备权限。
- 要测完整识别，在打好本地包后单独设置环境变量 `OLIVERCODE_TEST_SPEECH_REAL=1`，运行 `pnpm --filter @olivercode/desktop test:app --grep "手动.*真实模型"`。仅该用例会下载完整模型及固定摘要的中文样例，走打包界面的语音服务，复测旧版文件和删除。日常 CI 不注册该用例。所有实测均未打开麦克风。

## 第一轮实测

在 macOS arm64 上使用打包应用的可执行文件和语音进程，模型目录含中文及空格。模型下载到系统临时目录后，在 7,826,618 字节处取消，重新创建下载服务后续传，三份摘要均通过。测试用[官方中文和英文样例](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/tree/2365baeacb507f821a0c8120fcee3d484dba7a07/test_wavs)，未调用物理麦克风。

下表把 PCM 按 200 毫秒切包，上一包返回后立即送下一包，不等待真实播放时间。启动时间含重新核对文件和初始化。总时间含启动、传输、临时识别和收尾。用系统进程表每 100 毫秒采样并在启动、结束时补测，峰值为语音子进程观测到的 RSS，不含界面和引擎。不同负载、机器和说话内容会影响结果。

| 输入 | 启动 | 总时间 | 峰值 RSS | 结果 |
| --- | ---: | ---: | ---: | --- |
| 中文 5.592 秒，冷启动 | 807 ms | 1,135 ms | 721 MiB | 开放时间早上9点至下午5点。 |
| 同一中文样例，复用 | 122 ms | 424 ms | 723 MiB | 开放时间早上9点至下午5点。 |
| 英文 7.152 秒，自动语言 | 135 ms | 465 ms | 659 MiB | The tribal chieftain called for the boy and presented him with 50 pieces of gold. |
| 连续重复中文样例至 300 秒 | 138 ms | 15,387 ms | 742 MiB | 174 次临时更新，752 字符，末句在上限截断 |
| 静音 6 秒、白噪声 8 秒、440 Hz 正弦波 6 秒 | — | 592 / 141 / 130 ms | 704 / 709 / 712 MiB | 三组临时和最终结果都为空 |

原先只保留句首时，重复样例中 54 次「开放」有 13 次误听为「开饭」。加上句尾缓冲后本次 54 次都听对了。样例只有一个中文句子，不能推断口音、背景对话或普通电脑上的效果。另测默认空闲回收，179 秒仍有该子进程，超过 180 秒后已退出。

最终打包应用通过页面接口发送中文样例，982 毫秒内收到「开放时间早。」「开放时间早上9点至。」及上述最终结果。另用 Web Audio 将同一份样例送入模拟设备，从「试识别」得到相同文字，音轨结束，删除模型成功，应用日志里没有样例数据或识别文字。系统声音异步加载后列出 18 个本机中文声音，零音量中文朗读收到结束事件。按钮和语速操作在独立测试页上用模拟声音检查。未实测物理设备、真实授权提示、听感、Windows 或 Intel Mac。
