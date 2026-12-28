# 语音输入与朗读

## 选型与许可（2026-12-28 核对）

默认选用 sherpa-onnx-node 2.0.4、SenseVoiceSmall 2024-07-17 INT8 和 Silero VAD。CPU 就能识别中文、英文和混合口述。SenseVoiceSmall 支持指定语言和自动判断，能标出部分非语音事件。它按段识别，长句需要先分段，Silero 用来判断哪里有人声。朗读默认使用系统已装的本地中文声音。也可选英语、离线 MeloTTS 或自己付费的在线服务。语音识别、整理口述、录音留存和朗读分别设置，默认不上传、不保存录音、不做 AI 整理。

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

用户确认下载轻量版后只取权重和词表，合计 239,549,735 字节，约 228.5 MiB。界面沿用设置页的单位写作「228.5 MB」。两份文件都优先取自[魔搭镜像](https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue)，备用来源是转换者的 [Hugging Face 仓库](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/tree/2365baeacb507f821a0c8120fcee3d484dba7a07)。已对照两边固定提交的文件大小和 SHA-256，并实际下载校验。镜像不改变模型作者、转换者和许可。

| 文件与固定下载地址 | 字节 | SHA-256 |
| --- | ---: | --- |
| model.int8.onnx · [魔搭](https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/73eca47697f980daa3d16112404174b6b950b514/model.int8.onnx) · [Hugging Face](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.int8.onnx) | 239,233,841 | `c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51` |
| tokens.txt · [魔搭](https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/73eca47697f980daa3d16112404174b6b950b514/tokens.txt) · [Hugging Face](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/tokens.txt) | 315,894 | `f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc` |
| [人声检测 silero_vad_16k_op15.onnx](https://raw.githubusercontent.com/snakers4/silero-vad/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad_16k_op15.onnx) · 构建时获取 | 1,250,932 | `59892301a48e373121ff29ef512598b4e5ff7ebba1a461e05d490fb3c21b354b` |

## 许可核对记录

FunASR 1.1 第 2.1 条原文为「您可以在遵守本协议的前提下，自由地使用、复制、修改和分享[FunASR 软件]。」第 3 条有「仅作为参考和学习使用」的字样。模型作者在[专门说明](https://github.com/QwenAudio/SenseVoice/blob/58bdc28d09728044675b405791e5188e28a0213c/MODEL_LICENSE.md)中明确「允许商用」和「也可由用户单独下载」。第 4.2 条禁止无端诋毁、恶意抹黑、凭空谩骂，触犯会失去许可。第 5 条规定违约自动终止，须停止使用、复制、修改和分享。第 6 条规定新版协议公布后自动生效，继续使用表示接受。保留的署名为 **SenseVoiceSmall，阿里巴巴集团 FunAudioLLM / FunASR**，附原始模型、许可链接。ONNX INT8 由 sherpa-onnx 的 csukuangfj 转换并发布，其 LICENSE 指向 FunASR，没有另列宽松许可。

已核对 [sherpa-onnx-node 2.0.4](https://registry.npmjs.org/sherpa-onnx-node/2.0.4) 与上述四个原生包的 package.json。主包的其余可选依赖 [Windows ia32](https://registry.npmjs.org/sherpa-onnx-win-ia32/2.0.4)、[Linux x64](https://registry.npmjs.org/sherpa-onnx-linux-x64/2.0.4)、[Linux arm64](https://registry.npmjs.org/sherpa-onnx-linux-arm64/2.0.4) 也查了 npm 清单。八个包均声明 Apache-2.0。常用词使用 [pinyin-pro 3.29.5](https://registry.npmjs.org/pinyin-pro/3.29.5)，包内为 [MIT](https://github.com/zh-lx/pinyin-pro/blob/main/LICENSE)，保留版权与许可全文。以上均无 preinstall、install、postinstall、prepare 脚本，不增加构建脚本白名单。

## 取舍与边界

参考了 T3 Code 在 `1f00ab81` 的 `apps/server/src/speech` 的做法，没有复制代码。采用本机分段、先判断人声、常用词纠正、空闲释放和录音上限。用户能边说边改草稿。轻量版和完整版共用词表，固定用两个 CPU 线程识别、一个 CPU 线程检测人声。普通电脑无需显卡或驱动，也没有 GPU 初始化失败后再切回 CPU 的等待。

也核对了候选 Qwen3-ASR 0.6B。sherpa-onnx 2.0.4 有 [Node 的 CPU 调用示例](https://github.com/k2-fsa/sherpa-onnx/blob/v2.0.4/nodejs-addon-examples/test_asr_non_streaming_qwen3_asr.js)，已核对 `qwen3Asr` 配置和运行库支持。[官方 INT8 模型压缩包](https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2) 为 878,702,423 字节。首选模型有明确授权，下载量更小，直接读取三个原始文件就能工作。没有下载或对比运行 Qwen3-ASR，不据此判断两个模型的准确率。

## 下载、权限与进程

- 从「设置 → 语音」或输入框的麦克风小窗点「下载」才开始。点进度按钮可取消，仍可打字、发送、切换任务。成功时提示「可以说话了」，用户再次按麦克风才开始录音。断网、磁盘不足和文件校验失败会在原处显示原因和重试按钮。关闭语音或平台不支持时隐藏麦克风。
- 每份文件单独换源。只允许魔搭访问 `modelscope.cn` 及其子域名，Hugging Face 访问 `huggingface.co`、`hf.co` 及其子域名。限 HTTPS、默认端口、无账号信息、最多五次跳转，不允许两个来源互跳。首选来源连接或读数据停滞 10 秒，或一个至少 15 秒的区间内平均速度低于 64 KiB/s，就切换来源。最后一个来源允许慢速传输，停滞 30 秒提示重试。
- 只写清单内的固定文件名，不解压，不沿目录或文件链接写入，拒绝多重硬链接。先写同目录的 `.part`，同步文件，大小和 SHA-256 通过才改名。取消、断网或换源时按现有字节数续传。要求 `Content-Range` 精确匹配起点、终点和总量，兼容魔搭词表的 200 区间响应。服务器忽略 Range 且返回完整文件时从头写。整份摘要不符就删除坏文件，换源重取。若最后一个来源接续了坏的前半段，允许它从头再取一次。
- 设置页下载中显示当前文件来源，完成后显示最终提供权重的来源，按型号保存在 `model.source`、`fp32.source` 或 `melo.source`。旧版没有这份记录，按当时唯一的 Hugging Face 来源显示。冷启动识别前重新检查权重、词表和人声检测文件。同一个子进程复用已验证的权重。旧版的 `vad.onnx` 校验通过就复用，否则核对随包文件再原子替换。删除前先等下载和子进程停止。
- 遵照 [Electron 的权限检查和请求接口](https://www.electronjs.org/docs/latest/api/session#sessetpermissionrequesthandlerhandler)，两处都核对窗口、主文档、精确页面地址、来源和仅请求音频。窗口要可见且已打开语音输入。预览仍在独立的全部拒绝会话中。查询系统状态不弹窗，用户主动点说话或试麦时才请求设备。macOS 提供麦克风用途声明，Windows 可以打开麦克风隐私设置。权限拒绝、无设备、设备忙和被拔掉分别提示。普通浏览器演示只用模拟设备。
- 页面用 AudioWorklet 生成 16 kHz、单声道、16 位小端 PCM，每包 200 毫秒，结束时送完尾包。默认只在内存和本机进程之间传输，音频不进日志。试麦克风最长 10 秒，本机内存回放，不走识别服务。单独点「试识别」使用所选服务，不保存录音。切任务、禁用、隐藏窗口或取消会停止音轨并忽略迟到的结果。主进程在页面重新加载、崩溃或窗口关闭时也会取消识别。
- 引擎用单独的子进程装载原生库。工作目录设为模型目录，传给原生库的只有 ASCII 文件名，启动时不用 shell 拼路径。进程内由工作线程执行原生调用，主线程保留通信能力。崩溃、无效回复、单次识别 20 秒或合成 45 秒超时或取消时立即解除占用，终止该子进程。父进程失联时子进程自行退出。录音中 45 秒没有数据会回收，正常完成后相同语言可复用，默认空闲 3 分钟退出，也能改成用完立即退出、1、10 或 30 分钟。
- 安装包带 `speech.mjs`、当前平台的原生库和接口包、核对过摘要的 Silero VAD，常用词代码打进语音进程。打包时按摘要缓存上游许可文本，成品的 `licenses/speech` 下有来源、许可、第三方声明和模型说明。SenseVoice 和 MeloTTS 的权重、词表及测试音频都不进安装包。

## 文字如何产生

Silero 每次看 512 个采样点，人声阈值 0.55，最短人声 220 毫秒，停顿约 500 毫秒后结算一段。关闭过滤时放宽到 1.8 秒，依然先检查有没有人声。保留最多 256 毫秒开头和 128 毫秒结尾，降低切掉首尾音节的风险。静音、过短片段和 SenseVoice 判为非语音的内容不出字。连续说话时约每 1.8 秒试读当前片段，约 15 秒强制分段。临时文字只显示在录音条。前端按时钟和采样数双重限制，最长 5 分钟，达到上限自动收尾并交回最终文字。服务也独立检查序号、包大小和总时长。自动按键模式下，按住至少 350 毫秒松手结束，短按后点「说完了」。还可以固定为按住说或按一下开始。

常用词按文件夹和全局两组去重，每组最多 200 个，每个最多 40 个字符。识别后按整词恢复英文大小写和空格，如 `oliver code` 恢复成 `OliverCode`。中文至少三个汉字，逐字同音同调且至多差一个字才纠正，如「张小明」可改为已保存的「张晓明」。多个词读音相同、有多音字或只有一两个字都不替换。这种办法无法补回漏听的词。去口头语只处理逗号、顿号分隔的独立「嗯」「呃」，保留「嗯。」「那个」「就是」和句中有意义的字。界面显示“去掉「嗯、呃」”，避免误导。

录音条只替代工具栏。按「说完了」将最终文字插入当前光标，选中文字时取活动端，不覆盖选区。按发送或发送快捷键会先完成识别，插入后由输入框原有的 `send` 发送当时的草稿，识别中重复按不会发两次。识别失败或没有人声时保留原草稿。切换或删除任务后不向其他任务插入或发送。输入法选字不触发取消和发送，编辑排队消息时只插入草稿。

回答区把按需取正文的函数交给 `useReadAloud`，跳过代码块、行内代码、网址和链接目标，保留链接标题。系统朗读只选 `localService === true` 且语言匹配的中英文声音，每段开念前再次核对。没有匹配声音时隐藏系统朗读按钮。支持从选区开始、暂停、继续、停止、改语速和点正文跳读。切换任务或隐藏页面会停止。

## 第三轮新增模型

完整版 SenseVoiceSmall 与轻量版用同一份 FunASR 1.1 授权和词表，按需取 `model.onnx`，权重和词表共 937,933,072 字节。下载地址固定在[魔搭](https://modelscope.cn/models/pengzhendong/sherpa-onnx-sense-voice-zh-en-ja-ko-yue/resolve/73eca47697f980daa3d16112404174b6b950b514/model.onnx)和 [Hugging Face](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/model.onnx)。权重为 937,617,178 字节，SHA-256 为 `977016bd9c79f9eb343430b5cc305e07ab64d5212dff41b0dcfa1694bee9a8cb`。两种精度都可选，默认轻量版。没有足够样本证明完整版更准确。

本机合成选 [MyShell.ai 的 MeloTTS 中文模型](https://huggingface.co/myshell-ai/MeloTTS-Chinese)，使用[中英双语 ONNX INT8 转换版](https://huggingface.co/csukuangfj/vits-melo-tts-zh_en/tree/a0d5c6a264c0ef92d70d8661d8cc502d79627cd6)，复用现有 sherpa-onnx 原生包。[MIT 许可原文](https://huggingface.co/csukuangfj/vits-melo-tts-zh_en/blob/a0d5c6a264c0ef92d70d8661d8cc502d79627cd6/LICENSE)允许使用、修改和发行，副本须保留 MyShell.ai 2024 版权和许可声明。模型、词表、发音词典、数字规则和许可共 60,421,291 字节，固定地址及每份摘要见 `packages/speech/src/melo.ts`。下载或导入时连同 LICENSE 校验，在本机加 `melo-` 前缀避免覆盖识别模型，未通过校验不能启用。

选择「用已有文件」时，主进程把用户选中的目录授权给模型服务。只读该型号清单中的文件，兼容原文件名和本程序已保存的文件名。逐项核对副本长度和 SHA-256，全部合格才替换，原文件夹不动。删除模型不会动原文件。启动时预热默认关，仅限已安装、本机识别和空闲时间大于零时执行。可单独「释放内存」或删除本机副本。

在本次 Mac arm64 上，同一 INT8、两个线程、同一段中文样例直接解码三次。CPU 初始化 2,291 ms，三次解码 406、248、302 ms，进程峰值 894 MiB。Core ML 初始化 10,979 ms，解码 393、254、658 ms，峰值 718 MiB。两者都把未经分段的开头听成「开饭时间」。Core ML 的内存峰值较低，冷启动更慢，三次解码没有稳定优势，本轮继续用 CPU。未由此推断其他芯片或 Windows 的性能。

## 录音、整理和外发范围

- 用户点录音时，优先设备不可用或中途拔掉会按顺序尝试备选设备，最后尝试系统默认设备。设备拒绝授权时停止。切换任务、换草稿或离开编辑器会丢弃迟到的结果。
- 「保留原始录音」默认关，可选 1 天或 7 天。只保存成功收尾的普通录音，试麦和试识别不保存。录音是本机数据目录 `voice-recordings` 里的 WAV，未另加密。最多 20 段，每段最多 5 分钟，最多约 183 MiB。满时先淘汰未作为附件的最老录音，全部用作附件时保留文字并提示未保存新录音。到期、关闭留存、主动删除或最后一个关联任务删除时清理。退出软件期间过期的录音会在下次启动读到设置后清理。
- 「作为附件」只接收录音编号，主进程核对录音索引、文件类型、长度和摘要后返回应用管理的路径。直接插入当前草稿，用户发送后才随文件交给 AI。当前 AI 接口没有声明音频理解能力，加入前提示只会当成文件。删除或过期后原附件失效。独立的「另存为」才会询问目标位置，导出的副本自行管理。
- 「用 AI 整理口述」默认关。开启后只把本次口述、改口词和整理要求交给 `generate_text` 的 `speech` 用途，使用 `textModels.speech` 和引擎的每日上限，不创建对话。总输入超过 4,000 字符、模型不可用、失败、8 秒超时或点击跳过时使用原文。跳过后忽略迟到的结果，已提交的请求可能仍计费。整理后可一键换回，若用户已修改草稿，改为插入原文避免覆盖修改。
- 本机识别与系统声音都不需要语音密钥。主动选择在线识别时，主进程先确认服务商、录音离开本机、按量收费和可能留存，再允许开始录音。发出之前本机 Silero 必须检出人声，静音零请求。过滤开启时只发带首尾缓冲的语段。在线朗读逐段发送清理后的正文，首次使用另行确认。识别、翻译、朗读的许可按服务商区分，重开软件或更换密钥需重新同意。
- 密钥由用户填入，提交即清空输入框。主进程调用系统加密存储，无法加密时拒绝保存。只返回是否已设置，不提供回读密钥的接口。普通工作进程不能读取 `speech/` 下的加密条目。请求只到固定官方 HTTPS 地址，不跟随重定向、不带 Cookie，不换服务商，不记录语音请求体、返回文本和密钥。网络超时为 45 秒，文本响应最多 512 KiB，音频响应最多 8 MiB。
- 系统声音有词界事件时按返回的位置高亮并跟随滚动。缺少事件、MeloTTS 和在线合成按短句标出，不伪造字词时间，不额外装对齐模型。朗读期间暂时关闭应用自己的读屏播报，停止后恢复原档位。合成音频只缓存于当前窗口，按服务、语言、声音和正文复用，最多 32 段或 16 MiB，优先清理最久未用的段。系统朗读没有可缓存的音频数据。

## 在线接口核对

截至 2026-12-28 按下列公开文档实现，测试仅用回环假服务和模拟密钥，未向任何服务商发语音请求。用户的计费标准以所选服务商账号为准。

| 服务 | 识别及翻译 | 朗读 |
| --- | --- | --- |
| OpenAI | [gpt-transcribe](https://developers.openai.com/api/docs/guides/speech-to-text/) 支持语言提示，只有选择这个服务时可切换到 whisper-1 英译。文档列出翻译接口于 2027-02-26 停用 | [gpt-4o-mini-tts](https://developers.openai.com/api/docs/guides/text-to-speech/) 选 Marin 或 Cedar。文档列出 2027-01-06 停用 |
| xAI | [grok-voice-transcribe-2.0](https://docs.grok.com/developers/model-capabilities/audio/speech-to-text)，使用 api.grok.com 的 /v1/stt | [Grok Voice](https://docs.grok.com/developers/model-capabilities/audio/text-to-speech)，选 Eve 或 Ara |
| OpenRouter | [elevenlabs/scribe-v2](https://openrouter.ai/docs/guides/overview/multimodal/stt)，JSON 中传 WAV | [elevenlabs/eleven-v3](https://openrouter.ai/docs/guides/overview/multimodal/tts)，选 George 或 Alice，识别和朗读都只允许 ElevenLabs 路由并关闭回退 |
| ElevenLabs | [scribe_v2](https://elevenlabs.io/docs/api-reference/speech-to-text/convert)，使用 xi-api-key | [eleven_multilingual_v2](https://elevenlabs.io/docs/api-reference/text-to-speech/convert)，选 George 或 Alice |

OpenAI 的两处停用日期已在对应设置提示。迁移朗读到流式接口需另测连接、取消和计费。未接入真实账号验证服务可用性、实际费用或声音质量。

## 第三轮本机实测

2026-12-28，macOS arm64。最终复测通过排队脚本运行一次，直接用 `createSpeech` 和打包版 OliverCode 可执行文件、`speech.mjs`、原生库。测试程序禁用网络，模型目录位于系统临时目录，含中文和空格。每次只装一个模型，依次卸载。输入是[转换仓库的中文样例](https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07/test_wavs/zh.wav)和等长全零 PCM，各 5.592 秒。按 200 毫秒分包连续送入，不额外等待真实播放时长。启动列含冷启动时的文件校验和模型初始化。总耗时从请求开始到收到最终结果。每 75 毫秒采样并在收尾补测语音子进程 RSS，峰值向上取整，不含界面、引擎或测试程序。

| 识别方式 | 启动 | 总耗时 | 观测峰值 RSS | 输出 |
| --- | ---: | ---: | ---: | --- |
| INT8 冷启动 | 787 ms | 1,073 ms | 679 MiB | 开放时间早上9点至下午5点。 |
| INT8 复用 | 4 ms | 307 ms | 650 MiB | 开放时间早上9点至下午5点。 |
| INT8 静音 | 3 ms | 21 ms | 578 MiB | 空 |
| FP32 冷启动 | 1,251 ms | 1,504 ms | 1,108 MiB | 开放时间早上9点至下午5点。 |
| FP32 复用 | 3 ms | 211 ms | 1,115 MiB | 开放时间早上9点至下午5点。 |
| FP32 静音 | 3 ms | 15 ms | 1,118 MiB | 空 |
| 单独检测人声，冷启动 | 100 ms | 114 ms | 132 MiB | 采样点 11,712 到 82,112 |
| 单独检测人声，复用 | 3 ms | 16 ms | 141 MiB | 同上 |
| 单独检测人声，静音 | 3 ms | 14 ms | 144 MiB | 无区间 |

MeloTTS 使用 44.1 kHz 单声道 16 位 WAV。首次合成「你好，这是一次本机朗读测试。」耗时 2,692 ms，生成 2.352 秒音频，进程观测峰值 364 MiB。复用后合成「Hello, welcome to Oliver Code.」耗时 1,769 ms，生成 2.159 秒音频，峰值 367 MiB。两段有非零样本，只检查数据，未外放评价听感。检测人声只走本机子进程，没有调用在线服务。收尾核查 4 个子进程均退出，临时模型、词表和样例已删除。

## 第三轮逐项核对

下表 UI 文件从 `apps/ui/src` 查找，设置、输入和朗读组件分别在 `pages/settings/voice`、`composer` 和 `pages/task`。主进程在 `apps/desktop/src`，模型服务在 `packages/speech/src`。表中在线功能都只验证了模拟服务。

| 编号 | 状态及入口 |
| --- | --- |
| 0064、1166 | 已做。在 `pages/settings/voice/index.tsx` 切换本机、在线或关闭，`speechMain.ts` 检查授权。 |
| 0065 | 已做。同一页分别选择朗读方式、语言、声音和语速。 |
| 0066 | 已做。`Devices.tsx` 和 `composer/VoiceDevices.ts` 提供按顺序尝试的首选和最多 8 个备用麦克风。 |
| 0067、0068 | 已有。`composer/Voice.tsx` 处理点按、按住和自动，语音设置可选自动、中、英。 |
| 0069 | 部分支持。仅 OpenAI 的翻译接口可把口述译成英语，其他服务不跨家调用。 |
| 0070、0071、0075 | 已有。`Words.tsx`、`VoiceSession.ts` 与 `words.ts` 负责全局词、文件夹词和去口头语。常用词纠正用于本机识别。 |
| 0072、0073、0076、1172 | 已做。`Options.tsx`、`VoiceFormat.ts`、`VoiceSession.ts` 和 `Voice.tsx` 负责整理模型、改口词、要求、跳过和恢复。 |
| 0074 | 已做。`child.ts` 调整分段阈值，`audio.ts` 按检测区间过滤停顿。 |
| 0077、1162 | 已做。`VoiceClips.tsx`、`speechFiles.ts` 和 `bridge.ts` 支持留存、回放、加入草稿、另存、清理。当前按普通文件发送。 |
| 0078、1163 | 已做。`Model.tsx` 和 `model.ts` 切换 INT8、FP32，权重由独立子进程按需加载。 |
| 0079 | 已实测。Core ML 未稳定加速，继续用 CPU。 |
| 0080、1168 | 已做。`service.ts`、`assembly.ts` 支持启动预热、手动加载、释放、移除和空闲回收。 |
| 0081 | 本机已有。`child.ts` 按段试读，`Voice.tsx` 显示临时文字。云端只在结束后发一次。 |
| 0082、0083、1173 | 已做。`Devices.tsx` 的「试麦克风」在内存回放最多十秒，「试识别」只显示结果。 |
| 0261、0262、0263、0264 | 已做。依次为 OpenAI、xAI、OpenRouter、ElevenLabs。`Options.tsx` 输入，`speechFiles.ts` 用 `vault.ts` 加密保存。 |
| 0728 | 已做。`SelectionBar.tsx` 引入 `ReadSelection`，从所选文字开头读到回答结束。 |
| 1160、1169、1170、1171 | 已做。`Composer.tsx` 和 `Voice.tsx` 支持录音时打字、取消、限时及等待识别后按最新草稿发送。 |
| 1161 | 按分工导出 `composer/VoiceComment.tsx`，支持 input 和 textarea。接线位置见下文。 |
| 1164 | 沿用 macOS [系统听写](https://support.apple.com/en-gb/guide/mac-help/mh40584/mac)及标准文本框。已检查编辑和输入法事件，未打开麦克风验证系统听写。 |
| 1165、1186 | 按计划留给第三批连接电脑。 |
| 1167 | 已做。`model.ts` 的 `reuse` 校验用户选中的已有模型，识别和合成都可用。 |
| 1174、1185 | 手机离线听写、手机后台朗读不在本桌面端范围。 |
| 1175、1191 | 已有。`ReadAloudText.ts` 从完整回复取可读正文，跳过代码块和链接目标。 |
| 1176、1177、1179 | 已做跟随和点击续读。`ReadAloudRange.ts` 将语音位置对应到正文，按系统字词边界或短句标记。按要求不另下载对齐模型。 |
| 1178 | 已做。`ReadAloud.tsx` 和 `ReadAloudPlayer.ts` 支持暂停、继续、停下、回到当前词。 |
| 1180、1182、1188、1189、1190 | 已做。`ReadAloudVoices.ts`、`ReadSample` 和语音设置提供本机声音、试听、中英文和语速。 |
| 1181、1187 | 已做。`cloud.ts` 和 `voiceProviders` 按服务商选择对应合成模型及声音，不能任填主机或模型名。 |
| 1183、1184 | 已做。`melo.ts` 提供本机合成清单，`ReadAloudCache.ts` 限制音频缓存大小和段数。 |

## 意见输入接线

`VoiceComment` 只向编辑器回填，不发送意见。传入稳定且唯一的 `id`、编辑器 `editor` 引用和 `onChange(value)`，同时传项目目录、输入法选字和禁用状态。换编辑对象要换 id。

- 改动行用 `diff/notes.tsx` 的 `Editor`，在取消按钮前接入。复用已有 input 的 ref，按任务、轮次、文件、左右侧和行号区分，沿用 `draft.value`、`changed()`、`setValue` 的保存逻辑。
- 引用意见用 `pages/task/QuotePart.tsx` 的 `oc-opinion` 文本框，按 `part.id` 区分，复用重建引用文字的回调。
- 本分支的 `panels/WebPanel.tsx` 只有地址栏，网页批注编辑器落地后放在主界面批注框按钮区，按任务、预览和批注编号区分。网页预览进程始终没有麦克风权限。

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
