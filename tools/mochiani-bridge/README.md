# MochiAni ⇄ 开源画布 本机桥

给画布装一条「输入指令 → 用我自己的 MochiAni 余额生视频 → 视频回到画布」的通路。

- 画布侧入口：画布右下角 `MochiAni` 悬浮按钮 → 面板
  （组件：`web/src/components/canvas/canvas-mochiani-panel.tsx`）
- 本机桥：本目录 `server.mjs`，监听 `http://127.0.0.1:17399`
- 下游：本机已安装的 `mochiani-mcp`（stdio 代理 → MochiAni MCP daemon `127.0.0.1:17321`）

## 为什么必须有个本机桥

MochiAni MCP 是 **stdio 进程**，只有本机 Node 能拉起来；画布是跑在浏览器里的 SPA，够不着它。
所以中间放一个 127.0.0.1 的 HTTP 服务：画布 `fetch` 它，它替画布去调 MCP。

## 前置条件（缺一不可）

1. 本机已 `npm i -g mochiani-mcp` 并跑过 `mochiani-mcp-setup`（配置在
   `%LOCALAPPDATA%\MochiAni\MCP\config.json`）。
2. **浏览器里已登录 mochiani.com**，并且页面上的 MCP 处于「已连接」状态。
3. **打开的是某个具体作品**（无限画布 / 漫剧编辑器），不是首页。
   首页 `mochiani-client` 没有生成能力；无限画布走 `canvas_*`，漫剧编辑器走分镜。
   在首页点一下「刷新连接」之后进入作品页，让页面重新注册给 MCP。
4. 画布本身在开着（`npm run dev` 或线上页面），并且项目页已经打开。

## 启动

```bat
tools\mochiani-bridge\start.bat
```

或者：

```bash
node tools/mochiani-bridge/server.mjs
```

窗口保持开着。桥一停，画布里的 MochiAni 按钮就变红。

环境变量（都可选）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `MOCHIANI_BRIDGE_PORT` | `17399` | 桥的端口，改了画布面板里的「本机桥」地址也要改 |
| `MOCHIANI_MCP_ROOT` | `%APPDATA%\npm\node_modules\mochiani-mcp` | mochiani-mcp 安装目录 |
| `MOCHIANI_POLL_MS` | `15000` | 生成状态轮询间隔 |
| `MOCHIANI_JOB_TIMEOUT_MS` | `3600000` | 单个任务等待上限（1 小时） |

## 一次生成发生了什么

面板按「视频生成窗口」的样子做：**选模型 → 选渠道 → 调参数 → 写提示词 → 传参考图 → 预检 → 确认生成**。
两条链路按浏览器里打开的是哪种页面自动分流。

### A. 无限画布（`mochiani-canvas`）—— 渠道模型模式走这条

```
GET /api/models                              ← 面板一打开就拉
  ├─ mochiani_canvas_read                   找一个视频节点（没有就临时建一个当探针，不生成）
  └─ mochiani_canvas_model_options          真实模型目录：46 个模型 + 各自渠道 + 参数档位 + 媒体上限

POST /api/plan   {prompt, modelKey, channelId, params, images:[{dataUrl}]}
  ├─ mochiani_canvas_create_nodes           建视频节点
  ├─ mochiani_canvas_locate_node            把面板打开（这一步会偶发超时，忽略）
  ├─ mochiani_canvas_model_controls         轮询到 panelMounted=true，拿 configToken
  ├─ mochiani_canvas_configure_model        model → channel → 每个 parameter，**每步都要重读新 token**
  ├─ mochiani_canvas_upload_and_connect     参考图（本机落盘后导入 + 连线一步到位）
  ├─ mochiani_canvas_set_prompt             或 edit_references（有参考图时必须走这个，见下）
  └─ mochiani_canvas_generation_context     contextToken + estimatedPoints

POST /api/jobs/:id/confirm                   ← 从这一步开始扣灵点
  ├─ mochiani_canvas_generate_node          expectedContext + confirmedByUser=true
  └─ 轮询（默认 15s）
       ├─ mochiani_canvas_generation_operation   state / completionConfirmed
       └─ mochiani_canvas_get_node               取 videoUrl
```

### B. 漫剧编辑器（`carton-editor`）

漫剧编辑器跟无限画布是**两套口径**：那边靠「节点 + 上传参考图」，这边靠「分镜 + 素材库 ID + 配音项」，
而且模型目录也不在 `canvas_model_options` 里、走 `get_generation_settings`。所以桥里单独一层适配。

```
GET /api/models
  └─ mochiani_get_generation_settings        video.available_options → 模型 × 渠道 × 参数
                                             （实测 106 条 / 44 个 model_id，每条带灵点价、成功率、平均时长）

POST /api/plan {prompt, modelKey:"carton:<modelId>", channelId:<supplierId>, params,
                cast:{characters[], scenes[], props[], autoCreate,
                      images:[{kind:"characters"|"scenes"|"props", name, url|dataUrl}]},
                voiceover, generateVoice}
  ├─ mochiani_update_video_generation_config 只有跟编辑器当前配置不一样才切（切换本身不花钱）
  ├─ mochiani_get_asset_matching_context     按名字匹配素材库真实 ID
  │                                          （名字来源：面板「出场素材」+ 文案里「@图片1 为男主」）
  ├─ mochiani_create_asset                   库里没有的名字 → 自动新建（角色 / 场景 / 道具）
  ├─ mochiani_upload_asset_images            素材图：按 byName 对齐 assetId 批量上传形象图
  │                                          （节点图块对上的 + 文案点名的 图片N，同素材只传一张）
  │                                          ⚠️ 只收本机绝对路径 → 桥先落 os.tmpdir()，用完删
  ├─ mochiani_create_shot                    script + characterIds / sceneIds / propIds
  ├─ mochiani_create_voiceover_item          「角色名：台词」逐条写成分镜配音项
  └─ mochiani_preflight_generation           只读预检：模型 / 渠道 / 参考 / 阻塞原因

POST /api/jobs/:id/confirm               ← 从这一步开始扣余额
  ├─ mochiani_generate_voiceovers            勾了「一起生成配音」才走，先于视频
  ├─ mochiani_generate_video                 modelId + supplierId + shotId
  └─ 轮询
       ├─ mochiani_get_shot_media_versions   主视频出来就算完成（优先）
       └─ mochiani_get_generation_task_status 明确 failed 才判失败
```

**两条硬规矩**（都是 MochiAni 那边的，不是我们加的）：

1. 关联了哪个素材，**分镜文案里就必须出现它的完整正式名**，否则页面直接拒写 ——
   所以桥会检查，缺的名字补一行「出场人物：… / 场景：… / 道具：…」，并把补了什么写进 `warnings`。
2. 配音项必须挂在**真实角色 ID** 上（先读 `voiceover.characters`），名字对不上就整条跳过并给出警告，
   不会瞎猜一个 ID 塞进去。

离线校验：`MOCHIANI_BRIDGE_NO_LISTEN=1 node probe-carton-plan.mjs`（不连 MCP、不花钱、不写作品）。

**参数对不上时查 schema**（MochiAni 的 386 个工具没有外部文档，`listTools()` 就是唯一权威）：

```bash
node probe-carton-schemas.mjs --required                     # 各工具必填字段速查表
node probe-carton-schemas.mjs mochiani_create_shot           # 打印某个工具的完整 inputSchema
node probe-carton-schemas.mjs --names | grep voiceover       # 只按名字找
```

⚠️ 所有写工具的 `idempotencyKey` 都是 `"format": "uuid"` —— 传 `atelier-plan-xxx` 这种业务串会被
MCP 直接挡成 `-32602 Invalid uuid at idempotencyKey`。桥里一律用 `stableUuid(seed)` 从种子算出
**确定性 UUID**（同一件事重试仍是同一个 key，幂等语义不丢）。

**素材区是可选的，填了以「图块」形态出现**：

- 名字怎么来：节点上每个素材一个图块，输入名字回车即加一条（`cast.characters/scenes/props` 存的还是换行文本）。
- 图怎么来：只认**画布上连线进来的图片节点**，按节点标题跟名字对（「林晚定妆照」→ 林晚；精确 → 双向包含，标题至少 2 字）。
  对不上就留空占位 —— **不按顺序自动分配**，把 A 的脸挂到 B 身上比没图更糟。
- 不填会怎样：只发提示词，人物/场景/道具交给 MochiAni 按分镜自己解析。

**1.6.5 起：不填素材也能把图带上 —— 在提示词里点名**（1.6.6 补了「资产锁定」写法）：

```
写法 A（连接词在前）：
@图片1 为男主，图片2 为女主，图片3 为路人
一只橘猫在窗台睡觉，打呼噜

写法 B（名字在前 + 冒号，脚本生成器的「资产锁定」就是这种）：
- **资产锁定：**
@图片1 女模：女模人物参考，锁定面容、发型、服装、体型。
@图片2 白色得皮包：白色金扣链条包参考。
```

- `图片N` = 画布上**连线进来的参考图顺序**（`job.images` 顺序）。两种连接方式都认：
  连接词在前 `为 / 是 / = / : / → / 作为`，或名字在前、后面跟 `：`。**两者都没有就不解析**（否则「参考图片1 和图片2」会被读成素材名）。
- 素材类型：`为场景 咖啡馆` / `为道具 台灯` / `角色·人物` 前缀优先；没写前缀时按**词尾**兜底猜
  （包/鞋/帽/车/桌/灯… → 道具；室/厅/街/楼/店… → 场景；其余 → 角色）。猜错只是类型不同，图照样挂上。
- 摘标记的方式**按写法分**：
  - 写法 A → 整条声明摘掉（那是给桥看的，不能进分镜文案，否则「图片1」「为」会被当画面内容）。
  - 写法 B → **只摘 `@图片N`**，`女模：女模人物参考…` 留在文案里 —— 名字留在正文正好满足
    MochiAni「关联素材名必须出现在文案里」的硬规矩。
  - 写法 A 摘掉后素材名往往不在正文里 → `composeCartonScript()` 补一行「出场人物：男主、女主、路人」。
- 日志会出现「文案指定：图片1 → 出场人物「女模」」「新建素材：……」「素材图已上传 2 张」。
- 写了 `图片3` 但只连了 2 张图 → 直接进 `warnings`（`图片3 没有对应参考图（只连了 2 张）`），不再静默丢图。
- 一个素材只挂一张图：节点图块里显式对上的图优先，文案点名的图只补空。
- 解析实现：`parseImageBindings()` / `stripImageBindingMarkers()` / `readImageMarkerIndices()` / `guessAssetKindByName()`，
  离线校验 `MOCHIANI_BRIDGE_NO_LISTEN=1 node probe-carton-bindings.mjs`。

**1.6.7 起：连图就行 —— 图片节点标题就是素材名**（连面板都不用填）：

- 图片节点叫「女模」「白色得皮包」「老宅客厅」，连线进来即可。桥按标题建素材
  （类型按词尾猜：包/鞋/帽/车/桌/灯… → 道具，室/厅/街/楼/店… → 场景，其余 → 角色），把那张图传成素材图。
- 前端把每个连线图片的**标题 + 在 `job.images` 里的下标**塞进 `cast.images`（`kind: "auto"`），
  桥用 `collectAutoImageBindings()` 收口。
- 标题是「图片1 / 图像 / 截图 / image_2 / screenshot」这种**没语义的直接跳过** —— 凭空建一堆「图片1」素材比不挂图更糟。
- **优先级**：面板素材名（图块对上的）> 文案点名（`@图片1 为男主`）> 图片标题。同一张图被文案点名后不再走标题路径。
- 一张都认不出来时**会告警**：`连了 N 张图，但没有任何素材名：把图片节点标题改成角色/场景/道具名，或在文案里写「@图片1 为名字」`。
- 局限（MochiAni 侧的能力边界）：MCP **没有**「看画面认人」的工具，所以纯连线 + 标题是「图片1」时，
  桥拿不到任何信息，只能靠名字或文案点名。

- 按用户要求**不**从提示词里抽「角色锁定描述」写进素材 `description`（`create_asset` 的 `description` 通道留着但默认不启用）。

**读模型目录为空 ≠ 没模型**（`/api/models` 的自愈顺序）：

1. `mochiani_canvas_model_options` 空 → `resetClient()` 掐掉 MCP 连接重读（桥跑久了会捏着旧的页面会话，实测重启桥立刻恢复 44 个模型）；
2. 仍空 → `mochiani_canvas_locate_node` 把节点挪进视口、唤醒生成面板，再读；
3. 仍空 → 报 `MODEL_OPTIONS_EMPTY`；locate 超时 → 报 `PAGE_SUSPENDED`（浏览器把 MochiAni 标签页挂起了，切过去点一下即可）。

**渠道不是模型名的一部分**：同一个模型下挂的是线路池（实测 `Minimax H3` = Tencent / AD【优质】 / AutoDL托管，价格与成功率不同）。
所以面板默认自动选一条、只显示一行灰字，`>1` 条时才给「换渠道」。

**「生成模式」不是开关，是模型的 `specific_type`**（视频分类）：`0 智能参考 / 1 首尾帧 / 3 多参考图 / 4 首帧 / 9 文生视频 / 11 全能参考 / 12 合规资产`。
MochiAni 自己的视频面板默认就是「取第一个 `specific_type=11`（全能参考）的模型」，所以：

- 漫剧编辑器：`/api/models` 会把每个模型的 `specificType` 带出来，前端按模式筛模型、默认落到 11；
  桥在预检时只做一致性校验（模型不属于所选模式 → 写 warning，**不偷偷换模型**）。
- 无限画布：模式是节点面板上的原生开关（`mochiani_canvas_model_controls.videoCategories`），
  桥走 `mochiani_canvas_configure_model({action:"video_category", value:"11"})`，**必须在换模型之前切**
  （换模式会把模型/参数整套重置）。

> ⚠️ 各模式能吃的素材完全不同：`11/3/0` 收图+视频+音频，`1`（首尾帧）只收 2 张图，`9`（文生视频）不收素材。
> 所以模式选错不是「效果差点」，而是素材根本发不进去。

最后「放到画布」复用画布的 `createBridgeVideoNode`，把 videoUrl 落成视频节点。

## 参考素材怎么进 MochiAni（图 / 视频 / 音频）

画布页面只能给到**文件字节或一个 URL**（`<input type="file">` 拿到的是 File，不是路径），
而 MochiAni 的导入工具只吃**本机绝对路径**。所以桥里做了三件事：

1. `dataUrl` → 解成 Buffer；纯 `http(s)` 地址 → 桥自己下载（视频几十 MB 时比 base64 省得多）；
   两种都落到 `%TEMP%\mochiani-bridge-refs\`；
2. 调 `mochiani_canvas_upload_and_connect(localPath, mediaType:"image"|"video"|"audio", targetNodeId)`，
   一步完成「导入素材节点 + 按原生端口规则连到视频节点」，再 `get_node` 等
   `media.uploadConfirmed` 为真才放行；
3. 顺序固定 **图 → 视频 → 音频**（原生端口有容量上限，主素材先占位）；端口不兼容时
   MCP 会拒，回执里 `connectionVerified:false` 会如实写进 job.warnings，不假装成功。

画布侧对应的是「连线即参考」：选中 MochiAni 节点按 `X` 再点图片 / 视频 / 音频节点，
素材就以 chip 出现在节点里（图显示缩略图，视频/音频显示类型徽标），`预检` 时随请求发出去。
chip 上的 × 断开的是那根连线（`handleRemoveLinkedMedia`，Config 汇流点上的也算）。

> ⚠️ chip 只有「http(s) 地址」或「data: 内联」才发得出去。`blob:` 是只在本页内存里的
> 临时文件，桥（可能在另一台机器）够不着 —— 这种会在预检前用 toast 明确告诉你没发。

> ⚠️ **音频只有无限画布吃得下**。漫剧编辑器的参考素材来自作品素材库（人物/场景/道具/其他），
> 分镜媒体上传只认 image / video（`mochiani_upload_shot_media`），配音项只收「文本 + 角色音色」。
> 外部音频想进漫剧编辑器，只有两条绕路：① `mochiani_upsert_more_assets` 传成「其他」素材
> （音频可以，但 MochiAni 要求素材名出现在分镜文案里）；② `mochiani_upload_clone_voice_sample`
> 传成角色样音（≤15s，必须给准确文本）。所以连到 carton 节点的音频目前**不会**被发出去。

> ⚠️ 连完参考素材后，该节点的提示词就变成**结构化文档**（带 `documentToken` + `references`），
> 此时 `mochiani_canvas_set_prompt` 会被页面拒绝，而且报的是一个没填模板的
> `画布操作未执行：{reason}`（看不出真实原因）。必须改走 `mochiani_canvas_edit_references`。
> 桥里先读 `mochiani_canvas_references` 判断，有引用就自动切过去。

> ⚠️ 模型/渠道切换必须在连参考素材**之前**：MochiAni 不允许带上游连线的节点再切模型。

## 提示词里的 `@图片N` 怎么变成 MochiAni 的资产锁定（1.6.11 起，1.6.12 放宽回读核验）

我们画布的资产绑定写的是 `@图片1`、`@图片2`（脚本生成器「资产锁定」那一行），
但 **MochiAni 不认这个编号** —— 它认的是自己给素材起的名字：图片节点上传进来后标题是
`mj_<作品短码>-image-N`，提示词里能锁定的就是 `@mj_<作品短码>-image-N`。
直接把 `@图片1` 写过去只是一段死文字，素材根本没被锁。

实测（2026-11-15，`mochiani_canvas_generation_context`）：

```
资产绑定：粉裙女@mj_mwh8qa6b_drnkc-image-1@@图片1、皮衣男@图片2、番茄女@图片3 …
                ↑ 用户手动插的 chip        ↑ 我们写过去的死文字
```

所以 `writeCanvasPrompt()` 在写之前先做一次**换名字**（`planPromptAssetBindings()`）：

1. 上传参考素材时顺手 `get_node` 读回每个素材节点的**标题**（并发送一遍，不加往返），
   记成 `job.refTitles = { image: [...], video: [...], audio: [...] }`；
   下标 = **原列表下标**（`图片1` = `refTitles.image[0]`），上传失败的留空、**不重排**
   —— 少一张就整体错位会把 A 的脸锁到 B 身上。
2. `@图片N / 视频N / 音频N`（同类型各自计数）→ 优先插**结构化引用** `{referenceId}`，
   拿不到引用 ID（生成面板没挂 / 引用还没生成）就退化成文本 `@<标题>`；
   列表里没有对应素材的编号**原样保留**并进 `warnings`（不猜、不静默删字）。
3. 回读核验比的是 `job.promptRendered`（`@图片1` → `@标题`），并且只放宽**空白和 `@`**
   的差异 —— chip 渲染时会不会多吐一个 `@` 不由我们控制，但少一段文字必须报错。

线上实测（同一个视频节点，写入 → 回读 → 还原）：

```
写入片段：[{"text":"资产绑定：粉裙女"},{"referenceId":"linked-edge-…:upload-…"},{"text":"、皮衣男"},…]
实际渲染：资产绑定：粉裙女@mj_mwh8qa6b_drnkc-image-1、皮衣男@mj_mwh8qa6b_drnkc-image-2
                                                                    ← 素材真的锁上了
```

> ⚠️ `mochiani_canvas_references` 只在**生成面板打开时**才给 `documentToken` / `references`，
> 关掉面板只回 `{panelMounted:false}`。所以「有没有引用」这件事必须在预检流程里读
> （预检会先 `locate_node` 把面板打开）。离线自测：
> `MOCHIANI_BRIDGE_NO_LISTEN=1 node probe-canvas-bindings.mjs`（不连 MCP、不花钱、不写作品）。

## 一次发送要多久（1.6.9 起）

实测下来，慢的**不是 MochiAni**，是两个可以消掉的东西：

| 现象 | 原因 | 现在怎么处理 |
|---|---|---|
| 一次发送 200~240 秒 | 画布里的本地图只能内联 base64：3 张 3.7MB 的图 → 请求体 **14.77MB**。走公网地址时按 ≈60KB/s 传，正好 240s | 前端发之前把参考图压到**长边 1280 / JPEG 0.86**（`web/src/lib/canvas/mochiani-payload.ts`），单张落到 ~200KB；`http(s)` 的图仍然只传地址、不传内容 |
| 同上，但地址栏填的是 `https://xxx.ts.net/mochiani` | 网页和桥在同一台机器上，请求却出网绕 Tailscale 中转再回来 | 页面在 `127.0.0.1` 上时，前端先探一次 `http://127.0.0.1:17399/health`，通就直接连本机；不通才用配置的地址（对真远程零影响） |

桥这一侧也把能并的都并了：

- 参考素材**先并发下载**（4 路）再逐张导入 —— 写画布吃 revision，那一段只能串行；
- 「上传是否完成」从每张 1.2s 轮询改成最后**统一并发核一次**，并与排布 / 写提示词重叠；
- 漫剧编辑器：素材新建 3 路、素材图下载 4 路、配音逐条写入 3 路并发（配音幂等键改成按**行号**，并发/重试都不会写重）；
- `waitCanvasIdle` 由 700ms × 2 降到 250ms × 1（一次发送有十几处写，单这一项省十几秒）；改配置后重读面板不再重复 `locate_node`。

每次预检结束后，日志最后一行会是：

```
⏱ 总共 12.4s｜接口 5.1s · 等页面 7.3s｜upload_and_connect 3.2s×3 · canvas_read 0.9s×12 …
```

「等页面」占比高 = 卡在 `waitCanvasIdle` / `waitNodeMedia`（MochiAni 页面自己慢或没在前台）；
「接口」占比高 = 卡在某几个具体工具上，看后面那串名字。


## 花钱的闸门

- `预检` 不花钱，但它**会**在你的 MochiAni 画布/作品里新增一个空节点或分镜。这是后面生成的对象。
- 只有点 `确认生成（扣 MochiAni 灵点）` 才真的下单，走 MochiAni 原生计费。
- `停止轮询` 只是停本机查询，**不会取消 MochiAni 上的任务、也不会退钱**。
- 超时（1 小时）/ 空结果都不会自动重发 —— 避免重复扣费。去 MochiAni 里确认后再决定。

## HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 桥 + MCP 连接状态 |
| GET | `/api/context?pageId=` | 当前作品 + 已连接页面列表 |
| GET | `/api/account?pageId=` | MochiAni 账户灵点 |
| GET | `/api/models?pageId=&nodeId=` | **真实模型目录**（模型 / 渠道 / 参数 / 媒体上限）+ 面板当前配置 |
| GET | `/api/params?pageId=&nodeId=&modelKey=&channelId=&videoCategory=` | 回读某套「模型 + 渠道」的**真实参数表**（画幅只能从这里拿，见 skill §11） |
| POST | `/api/tidy` | `{pageId?}` → 把画布上**撞在一起**的节点挪开（只动真叠压的），返回 `{moved, rounds}` |
| POST | `/api/plan` | `{prompt, pageId?, modelKey?, channelId?, params?, images?, videos?, audios?, sync?}` → 建 job 并预检。**1.6.8 起默认异步**：立刻回 `{ok, pending:true, job.stage="planning"}`，重活（建素材 / 传图 / 建分镜 / 预检）在后台跑，前端每 3s 拉 `/api/jobs/:id` 看日志；加 `sync:true` 恢复老的一次性返回。三个素材数组的元素是 `{url}` 或 `{dataUrl}`。**发完会自动检查这一批有没有和画布上已有节点叠压，叠了整批挪开** |
| POST | `/api/jobs/:id/confirm` | 确认下单，开始轮询 |
| POST | `/api/jobs/:id/cancel` | 停止本机轮询 |
| GET | `/api/jobs` / `/api/jobs/:id` | 任务列表 / 单个任务 |
| POST | `/api/tool` | `{name, args}` 直调任意 MochiAni 工具，排障用 |

### 跨域 / 线上页面

桥对所有来源放开（`Access-Control-Allow-Origin: *`），并且带
`Access-Control-Allow-Private-Network: true`。所以**线上 HTTPS 页面（pages.dev）
也能直接 fetch `http://127.0.0.1:17399`** —— 浏览器把 `127.0.0.1` 当作可信来源，不算混合内容。
前提是桥跑在你自己这台机器上。

### 别的电脑也想用（远程 / 当网站使）

要并发，先认清一件事：**桥必须和「浏览器里登录着 MochiAni 的那个页面」在同一台机器上**
（MCP 的 daemon 在 `127.0.0.1:17321`，页面只往本机注册）。所以有两种形态：

**A. 每台电脑各自跑桥（最省事，推荐）**

前端照旧用 pages.dev / 任意地址，每台电脑装一份：

1. `npm i -g mochiani-mcp` + 跑一次它的 setup（登录 MochiAni，页面点「刷新连接」）
2. 拷走 `tools/mochiani-bridge/`，双击 `start.bat`
3. 节点里保持默认 `http://127.0.0.1:17399`

**B. 一台常开的机器当「服务器」，其它电脑只开网页**（本机就是这么跑的）

机器 A 上跑桥 + 一个登录着 MochiAni 的浏览器窗口（别关）。桥**不用绑 0.0.0.0**：
Tailscale Funnel 在同机反代 `127.0.0.1:17399`，所以只加令牌、不动监听地址更安全。

```bash
# 1) 令牌放 tools/mochiani-bridge/remote.env（已在 .gitignore 里，别提交）
#    MOCHIANI_BRIDGE_TOKEN=mochi…（模板见 remote.env.example）
# 2) 双击 start-guard.bat —— 它读 remote.env、带令牌启动桥，并且**自动重建 Funnel 的四条路由**
# 3) 想要手动配也可以，四条路由必须同时在（443 一个端口上按路径分流）：
#    /         -> 127.0.0.1:7863    (主站)
#    /qf       -> 127.0.0.1:17800   (网关)
#    /muse     -> 127.0.0.1:18610
#    /mochiani -> 127.0.0.1:17399   (桥)
tailscale funnel --bg --set-path /mochiani http://127.0.0.1:17399
```

本机现在的固定地址（画布节点里「本机桥」直接填这一整行）：

```
https://wb2api.tailb5bc86.ts.net/mochiani/?token=mochia6262f1472a18dc7fe55c9c5
```

> ⚠️ 老文档里的 `https://wb2api.tailb5bc86.ts.net:8443/?token=...` 已经**作废**：
> 现在 443 由主站统一占着，桥改成按路径挂在 `/mochiani` 下面，早先那条 8443 映射已不存在。
> 判断当前真实地址最快的办法：看 `start-guard.bat` 窗口里打印的那一行，或
> `tailscale funnel status` 里 `/mochiani` 那条。

`?token=` 会被前端剥出来改成 `x-mochiani-token` 请求头（不留在 URL 里，折叠显示时打码成 `token=***`）。
桥这侧：`/health` 永远放行（画布要能区分「桥没开」和「令牌不对」），其它 `/api/*` 一律验令牌，
401 时画布会直接提示「地址要带 ?token=」。

注意：
- A 机的浏览器窗口必须保持登录态 + 停在无限画布/作品页；机器休眠 = 全挂。
- 桥和浏览器要一起活着：重启后先开浏览器登录，再双击 `start-remote.bat`。
- 灵点是**机器 A 那个账号**的余额，所有电脑共用。
- 公网暴露时别用 `ry` 之类弱令牌；这个桥没有任何限流，拿到令牌 = 能花你的灵点。
- 换令牌：改 `remote.env` → 重启桥 → 各机器节点里把新地址粘一遍（存在 localStorage 里，不会自动更新）。


## 排障

| 现象 | 原因 |
| --- | --- |
| 面板显示「连不上」 | 桥没启动，或端口不是 17399 |
| `MOCHIANI_NO_WORK_PAGE` / 提示「只看到首页」 | 浏览器在 MochiAni 首页，进一个作品页 |
| `NO_MOCHIANI_PAGE` | 浏览器页面没连上 MCP，去页面点「刷新连接」 |
| `NO_ACTIVE_WORK` | 页面连上了但读不到作品 ID，确认在作品编辑页 |
| 面板里 `MCP 已连接` 但预检按钮灰 | 还没读到作品，先点「刷新」 |
| `PANEL_NOT_MOUNTED` | 视频节点的生成面板没打开；去 MochiAni 画布点一下那个视频节点再重试 |
| `画布操作未执行：{reason}` | MochiAni 侧没填模板的错误。**连了参考图还调 `set_prompt` 就会这样**，要走 `edit_references` |
| `MODEL_VERIFY_FAILED` | 模型没切成，节点上的实际模型和选的不一致；去 MochiAni 看一眼再预检 |
| 渠道没生效（warning） | 该渠道对这个模型不可用，换一个渠道 |
| 生成一直「生成中」 | 去 MochiAni 里看节点状态；别重复下单 |
| 余额不足 | 预检能过，`确认生成` 会被 MochiAni 拒；先充值 |
| 浏览器报 `blocked by CORS policy: No 'Access-Control-Allow-Origin'` + `408 Request Timeout`（远程地址才出现） | **不是 CORS 问题**：响应根本没回来，浏览器把网络层失败一律报成 CORS。1.6.8 已把 `/api/plan` 改成「先回 job 再后台算」，这个错不会再出现；同时桥会打一行访问日志 `[bridge] POST /api/plan -> 200 27ms 请求体179B`（>8s 会标 ⚠️慢），据此区分「请求没到桥」/「桥算太久」。**同一台机器上测就填 `http://127.0.0.1:17399`**，别走 Funnel（TLS 握手绕 DERP≈8s，纯属自找麻烦） |
| 远程 `/api/plan` 一直没回、日志里也没有 `[bridge] POST /api/plan` | 请求没到桥：Funnel 没起（`tailscale funnel status`）、端口映射不对，或地址里的 `?token=` 没带上 |
| 一次发送要好几分钟，日志里是 `请求体14.77MB` | 参考图在走 base64。1.6.9 起前端发之前会压到长边 1280（单张 ~200KB）；如果请求体还是十几 MB，说明网页拿的是旧 chunk，硬刷新一次 |
| 面板底部显示的是 `https://xxx.ts.net`，日志却毫秒级返回 | 页面在本机时前端会自动直连 `127.0.0.1:17399`（显示仍是你配置的地址）。想强制走远程就把页面用别的机器打开 |
| 连了 N 张参考图，只过去 N-1 张，日志里某张是 `没能连上：CANVAS_IDEMPOTENCY_CONFLICT` | 1.6.9 及以前 `canvasWrite()` 重试时**沿用同一个幂等 key 又重读了 revision**：上一次没落地（`画布操作未执行`）→ revision 变了 → 页面判幂等冲突 → 旧代码不认这个码，那张就永久丢了。**跟图片内容是否重复无关**（前后端都没有按字节去重）。1.6.10 起撞到幂等冲突就换新 key 重发 |
| 提示词里写了 `@图片1`，MochiAni 画布上素材却没被锁（或者显示成死文字） | 1.6.11 起桥会把 `@图片N` 换成 MochiAni 自己的素材名 `@mj_<码>-image-N`（面板开着时直接插结构化引用）。日志里能看到「资产绑定已适配成 MochiAni 的引用：5 条结构化引用」；若写的是「N 条按名字写入」，说明那一刻生成面板没挂、只能写文本 |
| `PROMPT_VERIFY_FAILED`（提示词写入后回读不一致） | 先看桥日志里 `promptRendered` 的期望值：可能是素材节点标题读不到（那几条该有 warning），也可能是 MochiAni 把提示词改写了。1.6.12 起空白和多余的 `@` 不算差异 |
