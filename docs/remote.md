# 手机和其他电脑 · 主机协议 1

## 先按三个人的操作验收

1. 小林的手机和电脑在自己家的 Wi-Fi 上。电脑打开「设置 → 手机和其他电脑」，点「连手机」，首次确认「家里的网」。手机扫码，双方核对四位数字，电脑允许，手机立即拿到任务列表。目标在一分钟内完成，不用手输网址。
2. 小周出门前已在电脑确认 Tailscale 私网入口并勾选回答和同意。手机从 Wi-Fi 换到流量，打开原来的私网网页，几秒内补回进度。点允许后掉线，重连先查回执，区分已处理、仍在处理和结果待核对。
3. 小张丢了手机，在电脑设备列表按名称和上次使用时间找到它，点断开并确认。传输当场停止，别的设备继续用。旧手机再打开要重新扫码。

## 给线 26、31 的最小例子

先从 `packages/contracts/src/remote.ts` 导入。主机接入桌面后也可直接从 `@olivercode/contracts` 导入。根目录执行下面一段即可试配对、读卡片、模拟回包丢失和撤销。假主机只作内存交互样例，默认给回答权限，省略验签、计时和真实写入，不能部署。可调用 `host.update("新进度")` 模拟变动。

```sh
node --input-type=module <<'JS'
import { fakeRemoteHost, remoteKey, remoteClient } from "./packages/contracts/src/remote.ts";
const host = fakeRemoteHost();
const client = remoteClient(host.send, await remoteKey(), host.hostId);
const request = client.request;
const pair = await request({type:"pair", code:host.pairCode, name:"测试手机", kind:"phone"});
console.log(pair.type, (await request({type:"session"})).code);
host.allow();
const {tasks:[{taskId,turnId}]} = await request({type:"tasks"});
const {entries:[card]} = await request({type:"conversation",taskId});
const commandId = crypto.randomUUID();
await request({type:"approve",taskId,turnId,commandId,requestId:card.requestId,optionId:card.options[0].optionId});
console.log((await request({type:"receipt",commandId})).status);
host.revoke();
console.log((await request({type:"tasks"})).code);
JS
```

## 对接

- 同源根路径 `/` 交给手机端。线 26 输出静态文件到 `apps/remote-web/dist`（入口 `index.html`，脚本、样式外置，同源 URL），桌面构建时复制到 `dist/remote-web`。不挂载桌面 UI。家庭 HTTP 的二维码是 `<origin>/#pair=<hostId>.<code>.<fingerprint>`，HTTPS 和仅本机测试仍用 `<origin>/#pair=<hostId>.<code>`。入口脚本第一步把片段放内存、立即 `history.replaceState(null,"","/")`，再解析，勿放进日志、缓存、通知、异常或分析 SDK。不要重定向。只保存干净的站点地址。
- 真实 `send: RemoteTransport` 对传入的原始消息（RemoteWire 或 HomeFrame）做同源 `POST /api/remote`，Content-Type 为 application/json，正文 JSON.stringify(message)，返回 JSON，即使非 2xx 也读 JSON，不要在传输函数内解析为 RemoteReply。禁重定向、缓存、跨域和自动重发。原生端必须同样提供精确的 Origin（含非默认端口）。不需要 cookie、登录、用户口令或 Authorization。非回环 HTTP 必须带主机指纹并使用下文的加密通道。
- 入口用 `parseRemoteInvite(location.hash)` 得到 hostId、code、可选 fingerprint。调用 `remoteKey(fingerprint)` 一次，按来源和主机保存完整的 `RemoteKeys`（网页用 IndexedDB，原生在受保护的本机存储中）。读不到时提示解锁，不替换旧钥匙。用 `remoteClient(send, keys, hostId, version, features)`，先 `hello()`，再 `request(call)`。仅向扫码绑定的来源发请求。版本号为字符串，协议为数字 1，取双方 features 交集，忽略未知能力，权限另外取交集。主机 ID 不匹配时停止，不自动切换主机。
- 客户端封装为每次调用取一个短期一次性 challenge，签名范围见 remoteProof。HTTPS 与本机使用不可导出的 P-256 私钥。公钥为 SPKI、签名为 Web Crypto ECDSA SHA-256 的 64 字节结果，均为标准 Base64。主机只留公钥摘要。先发 pair，展示返回的 digits，约每秒调 session，pending 等待，denied 或 pair_expired 重新扫码，成功取 grant。电脑确认前没有任务数据。电脑互联也逐向扫码授权，反向权利不继承。
- 权限 progress 看任务列表和进度，details 看 conversation、changes、diff，respond 在有详情权限时可 answer 或 approve，compose 可 send 或按已有任务所在项目和 AI 新建 create，terminal 只看对应任务已开的项目终端输出。默认前两项。taskIds 缺省代表全部可见主任务，选定范围时不能 create。仅电脑管理授权，已给权限只可收窄，扩大需重配。密钥、登录、桌面设置、选文件夹、启动程序、终端输入均无远程接口。
- 首次 tasks、conversation 不带 cursor。按主机、设备、任务（列表单独存）原样保存返回值与投影。再次带 cursor 和可选 waitMs（最多 25000）得到 unchanged 或整页替换快照。换设备、授权、重启、游标失效自动重取。conversation 优先把 nextBefore 作为 before 向前翻页（旧主机取最旧 entryId），即使整页都是不可见内容也能翻页，older 表示还有。优先展示待答卡。改动为该任务的累计改动，diff 只传 changes 中的相对 path。
- 写入前调用 `remoteUUID()` 分配 commandId（也支持没有 crypto.randomUUID 的浏览器），approve 和 answer 带卡片所属 taskId、turnId、requestId，answer 可为 null，approve 只选返回的一次性选项。send、create 带当前任务及轮次 ID，create 回执给新 taskId。断线后只发 receipt 查询同一编号。accepted 继续查，done 更新快照，unknown 或 interrupted 请核对电脑，failed、conflict 显示失败。绝不自动重发。logout 撤销本设备，同时清理本站数据。
- 错误为 `{type:"error",code}`。upgrade_host、upgrade_client 分别更新电脑或客户端，wrong_host 核实地址，invalid_proof 检查设备钥匙，challenge_expired 重新握手，pair_used 换码，unpaired 清投影并重配，forbidden 刷新权限，unsupported 只关对应操作，desktop_only 回电脑处理，stale 刷新卡片，command_id_reused 核对回执，invalid 检查参数，too_large 减少内容，slow_down 稍等再查，unavailable 检查主机。仅网络故障做随机退避。欢迎消息的 now 为 Unix 毫秒，可以提示两端校时。

## 家庭 HTTP 加密

手机先从二维码片段读取主机签名公钥的 SHA-256 指纹。只在用户信任的家庭网络使用。普通 HTTP 可以被主动替换页面脚本，不能防御恶意网页或已被控制的客户端。HTTP 站点用 IndexedDB 存储普通的 Ed25519 设备私钥和主机指纹，请勿记录、导出或自动降级。换设备、域名或浏览器需重新配对。

`remoteClient` 按钥匙类型自动选择通道。家庭网络先发送一次性 X25519 临时公钥 open。主机返回 ready，含随机会话编号、主机临时公钥、Ed25519 身份公钥和对双方临时公钥、编号、身份、主机 ID 与版本的签名。客户端先比对指纹及签名，再用 X25519 与 HKDF-SHA-256 分别导出两个方向的密钥。会话内每次 hello 和 call 连同回复都装入 sealed，使用 XChaCha20-Poly1305，认证会话编号。每请求新取 24 字节随机 nonce，回复在另一把密钥下绑定同一 nonce，主机只接受一次。公钥、签名和外层二进制字段为无填充的 Base64url。内部设备证明以 `ed25519:` 标识设备公钥。实现用 [Noble Curves](https://github.com/paulmillr/noble-curves)、[Hashes](https://github.com/paulmillr/noble-hashes) 和 [Ciphers](https://github.com/paulmillr/noble-ciphers)。

主机内存会话最多 128 个，单会话最多 5 分钟、512 个加密请求。换网络、重启和过期后重新握手。客户端只在 hello 阶段允许自动重建通道，丢失写入回包时仍需查回执。握手、HTTP 状态、网址、包长、时序和网页静态文件可见，任务、设备证明、配对码、核对数字、写入内容与回执都在密文内。

普通 HTTP 页面只依赖 [getRandomValues](https://developer.mozilla.org/en-US/docs/Web/API/Crypto/getRandomValues) 提供随机数。设备钥匙带有 `fingerprint` 和 `secretKey: Uint8Array`，应使用 IndexedDB 的结构化克隆保存，不能用 JSON 来回转换。主机身份私钥随本机任务库保存在 `devices.sqlite`。本地数据库、浏览器站点存储和二维码都按敏感数据处理。不要把密钥材料写进跟踪记录或错误消息。

## 电脑上的三种入口

连接默认关闭，退出、切换模拟或真实模式后重新开启。设备授权按任务库分别保存在 devices.sqlite，停用入口后仍保留，单台断开才移除。上次使用超过 30 天要重配。设备列表只显示本机核准的来访设备。已发出的内容无法从对方电脑收回。

- **仅本机测试**。只监听 127.0.0.1，默认端口 47831，可改为 1024–65535。这个地址不能拿另一部手机扫。端口被占用时请换端口，应用不会抢占。
- **家里的网**。点「连手机」，首次确认家里的网，手机扫码，核对数字后在电脑允许。只有一张可识别的网卡且已确认时，直接出码。码仅可领取一次，弹窗开着时每五分钟换新，关闭即失效。默认使用家庭 HTTP。需要 HTTPS 时，展开「高级」，用自己的域名和证书，并在私网 DNS 中把域名指向所选地址。可用 [DNS-01](https://letsencrypt.org/docs/challenge-types/) 验证域名并签发浏览器信任的证书。把证书链 fullchain.pem 和对应私钥 privkey.pem 放在应用资料目录的 engine/remote-tls（真实模式为 engine-real/remote-tls）。私钥仅当前系统用户可读，勿放在项目里。更新证书后重新开连接。主机会向所选地址发起本机 HTTPS 请求，验证该域名的证书。手机也要能解析域名并信任证书。不要跳过证书警告。
- **出门也能用**。电脑和手机都已加入同一 Tailscale 私网，并已启用 MagicDNS 和 [HTTPS](https://tailscale.com/docs/how-to/set-up-https-certificates)。机器域名会进入证书透明度日志。确认前只执行 `tailscale status --json --peers=false` 和 `tailscale serve status --json`，展示已有映射占用的端口和要运行的完整命令。确认后复查，使用[前台 Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) 把私网 HTTPS 443 转给本机的固定端口。已有 443、发现 Funnel、检测不到新会话或目标不符均停止。不执行 reset、off，不改已有映射。关闭时只结束自己启动的前台进程。出门前用这条路线配对，切换手机网络后仍可用原网址。换域名、端口或浏览器则需重新配对。

局域网 HTTP 会让第一次下载的网页和验签脚本也能被沿途修改，无法由它自己建立可信入口。[浏览器安全上下文](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Secure_Contexts)对回环的例外不包括另一台电脑的家庭 IP，[Web Crypto](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto) 也受安全上下文限制。所以家庭 HTTP 仅承诺保护被动旁观下的内容，抵御主动篡改页面要用受信的 HTTPS。应用不改防火墙、路由器、证书信任或组网设置。

### 网络确认和排障

家庭入口只监听选定网卡的私有 IPv4 地址。macOS 读取路由表和 ARP 缓存，Linux 读取 /proc/net/route 和 /proc/net/arp，Windows 查询默认路由、邻居和网络类别。电脑保存默认网关硬件地址与网段的摘要及当时的网络类别。无法识别、同一网卡有多个可用默认网关时不开启。Windows 标为公用时，只有确实在自己家才能选「这是我家的网，照样开」。网络类别变更需重新确认。硬件地址可能重复或被冒用，网络识别只用于提醒和停听。

桌面先取 `interfaces()`，按所选项的 address 和 networkId 调 `plan`。缺省 domain 用家庭 HTTP，有 domain 才走 HTTPS。需要确认时，`enable` 必须带相同的 planId 和用户实际确认的 home 或 public。主机会在开启前后复查，之后每隔五秒进行一次检查。运行中地址、网关、网段或网络类别变化，或无法复核时，停听并提示。检查和系统查询需要时间，不能保证换网的同一瞬间停听。

「从手机能不能打开」和「连不上？」先检查本机服务与路线，再按本次开启以来的访问结果提示。没有设备打开网页时，核对同一 Wi-Fi、访客网或客户端隔离，以及 Windows 安全中心的防火墙应用权限。打开过但还没完成时，用手机浏览器重新扫当前码，保持页面打开，核对数字。网页访问只表示有设备请求过首页，不能证明是某一部手机，也不能推断另一台设备的 DNS、防火墙或运营商可达性。复制诊断只带阶段和本次追踪号。

请求体上限 1 MiB，每 10 秒单一来源最多 300 次，整台最多 1200 次。每设备最多 12 个进行中请求。会话不接收通用引擎命令。写操作由本机按设备隔离编号并持久化摘要，通过引擎内部的只读回执查询取回最近状态。应用停止后仅存授权和命令元数据，配对码和挑战都会失效。
