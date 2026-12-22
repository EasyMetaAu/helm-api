# 实现笔记（Implementation Notes）

> 记录 spec 未覆盖、不得不自己做的决定，被迫的修改、权衡取舍，以及用户应当知道的坑与 TODO。
> **新条目追加在最上方**，格式：`## YYYY-MM-DD · 标题`，并注明所属 spec 章节。
>
> **体积控制规则（必须遵守）**：本文件只保留**最近 10 条**可追踪记录。完整原文可经 git history 回溯。

## 2026-12-23 · Portal 与 Admin 界面一致（PR 2：把分叉的组件合并进 `@helm/ui`，连接页对齐；docs/Portal）

PR 1 之后两个应用里还各有一份的组件，现在都只剩 `packages/ui` 里的一份：请求详情整页（`RequestDetailView`）、`Modal`（不再有适配层，两端直接用 `@helm/ui` 的 `Modal` 并传 `closeLabel`）、JSON / 流式 / 文本 / 图片查看器、对话视图、用量小部件（`RangeBar`、`RangeFilter`、`DayRangePicker`、`RefreshControl`、`ModelDonut`、`TokenTrendChart`）、`CostBreakdown`、`TokenUsage`、`RoutingSummary`、`DecisionChain`，以及 `format`、`sse`、`imageData`、`conversation`、`attempt-codes`、`deep-equal` 这些纯函数。Admin 的 `RequestsTable`、`TokensCell` 和只剩它们在用的 `.req-*` 样式已删除（共用请求行早已取代它们）。Admin 的页面看起来不变。

决定与偏离：
- **语言桥**：`@helm/ui` 不能 import 应用的 `$lib`，所以新增 `packages/ui/src/lib/env.ts`（`t`、`locale` 两个 store 加 `bindUiEnv`）；两个应用在 `i18n/index.ts` 里各绑定一次。移进去的组件仍写 `$t('英文原句')`。纯函数用子路径 `@helm/ui/lib/*` 导入——Portal 的 `src/lib` 测试跑在根目录的 node 项目里，没有 svelte 插件，不能 import `@helm/ui` 的入口。
- **应用差异走参数，不走 `if admin`**：账号怎么命名（Admin 显示真实账号，Portal 只显示 `Account 1` 这类化名）、枚举值的说法、客户端名称、链接，由 `deps`（`DetailDeps`）传入，两端各有一个很小的 `request-detail-deps.ts`；Retry（Admin，可改请求体）与 Replay（Portal，带确认）是 `action` / `dialogs` 两个 snippet，记忆痕迹是 `memoryTrace` snippet；上一条 / 下一条是 `neighborsLoader`。`ReplayDialog` 与 `RetryDialog` 行为不同，所以仍各留在应用里。
- **小行为变化**：`RoutingSummary` 的标题现在带 `title` 提示，内容来自 `naming.title`（Admin 在隐私关闭时能悬停看到供应商和账号；Portal 的提示是化名对应的账号串）。`RefreshControl` 新增 `storageKey` / `legacyStorageKeys`（Admin 与 Portal 各自保留原来的存储键）；`RangeFilter` / `RangeBar` 的值类型放宽成 `string`。
- **守卫**：`apps/portal/src/lib/shared-components.test.ts` 在 Portal 或 Admin 重新出现任何一个已搬走组件或纯函数的本地副本时失败；`scripts/i18n-workflow.test.ts` 新增检查：`packages/ui` 里 `$t('…')` 的每个原句必须在两个应用里能被提取器看到（`extraction-anchors.svelte`）且七种语言都有译文——否则 `i18n:sync` 会把只在共用组件里用到的键清掉。`@helm/ui` 里再加新的 `$t('…')` 时，要在两个应用的 anchors 里补一行。
- **连接页**（目标 F）：新增共用 `CodeBlock`（代码、复制按钮、已复制状态），Admin 的两个连接对话框和 Portal 的连接页都用它；选中的客户端卡片用 Admin 的选中样式并多一个「已选中」字样（不靠黑色边框）。MCP 的子标签仍是 `tab-btn`，没有改成 `Segmented`。
- **依赖**：`@helm/ui` 现在依赖 `layerchart`（图表组件搬进来了）。`pnpm-lock.yaml` 只手工加了 `packages/ui` 导入项下的三行，没有让 `pnpm add` 重写整份锁（它会改一批 jiti peer 变体）；`pnpm install --frozen-lockfile` 通过。
- **`packages/ui` 类型检查**：搬进来的组件让 `svelte-check` 把另一份 vite 类型也读进来，`vitest.config.ts` 里 `plugins` 会报两套 `Plugin` 类型不兼容；因此把 `vitest.config.ts` 从 `packages/ui/tsconfig.json` 的 `include` 里拿掉（配置文件不是产品代码，测试仍照常运行）。
- **没做**：记忆对话框（`AddFactDialog`、`EditFactDialog`、`EditReflectionDialog`）两边行为不同，仍各一份；`BudgetMeter` 只有 Portal 用；`LocaleSwitcher` / `Logo` / `KeyMenu` 没有对应物。

---

## 2026-12-23 · 记忆页面重做（Admin + Portal，docs/08、Portal）

按 `memory-ui-redesign` 方案把「记忆」相关界面统一成同一套说法和组件：事实（条）、项目总结（「已更新 N 次」，不再叫版本）、记忆空间、三种模式「未开启 / 只记录 / 记录并带入」、重要程度「低 / 普通 / 高」（写入 0.2 / 0.5 / 0.8）。共用部分放进 `@helm/ui`：`MemoryStats`、`MemorySummaryCard`、`MemoryFactsTable`、`MemoryFactForm`、`MemoryTrace`（请求详情里的「记忆」块，Admin 与 Portal 共用，原 Admin 的 `MemoryTrace.svelte` 已删除）。两个应用各自的 `memory-labels.ts` 把文案一次性造好，函数参数必须叫 `$t`，否则 i18n 抽取不到。没有改任何 API 或网关行为。

- **对话框**：方案里的 `MemoryFactDialog` 实际是 ui 的 `MemoryFactForm`，由 Admin 和 Portal 各自的 `Modal` 包起来（两个应用的 `Modal` 不在 ui 包里）。打开对话框会向历史记录压入一条，关闭时若是本页压入的就 `history.back()`，否则只替换地址，避免返回键多走一步。
- **记忆空间卡片**：`Card` 不能嵌套，所以每个空间是一张独立的卡，整卡用 `.card-link` 拉伸链接可点；摘要预览经已有的 `listReflections` 懒加载。
- **「已替换」**：一个键同时用于事实状态和搜索结果，zh-hans 取「已替换」，不再另写「已被新事实替换」。重要程度的中间档键名是 `Moderate`。
- **`?fact=` 恢复**：Admin 只在已加载的前 200 行里找，Portal 找前 8 个窗口；找不到的旧链接用 replace 去掉参数。
- **没做**：Admin 的「置顶 / 停用主题 / 标记有用」需要新的后端接口，不在本次范围；Portal 里已有的这些操作保持不变。
- **语言包**：Admin 新增 124 个键、Portal 89 个，七种语言补齐；没有运行 `i18n:sync`（它会清掉约 300 个仍在用的动态键），改用仓库外的脚本只合并新键。zh 里「AgentCrew」加入了与英文同形的白名单。
- **Portal 格式**：Portal 的文件在 main 上本来就不是 prettier 干净的，这次只改动了必要部分，没有整体重排。
- **窄屏**：「最近学到」的时间在统计条里用较小字号并可换行（`StatStrip` 新增 `text` 选项）；在窄卡片（手机）里带单位的数字改用较小字号和小号单位，数字与单位始终在同一行（`.stat-cells` 的容器查询）；很长的总结在宽卡片里分两栏，短的保持一栏。

---

## 2026-12-23 · Portal 与 Admin 界面一致（PR 1：外壳、请求行、详情面包屑、我的密钥、总览、登录；docs/Portal）

外壳、请求行、对话框框架、提示行现在各只有一份，放在 `@helm/ui`：`AppShell`（侧栏、顶栏、手机底栏、更多面板、进度条、骨架、面包屑）、`RequestRows`（Admin 的 `.recent-*` 行，Portal 变体不带密钥列、不带上游账号、不带会话）、`Modal`、`AttentionLine`。两个应用只保留适配层：Admin 的 `RecentRequests`、`Modal` 和 Portal 的 `PortalRequestRows`、`Modal` 只负责映射数据和注入已翻译的文案。`apps/portal/src/lib/shared-components.test.ts` 会在任一应用里再出现旧组件副本时失败。

决定与偏离：(1) 登录页：admin 的登录页是网关渲染的 HTML（`admin-login.ts`），不是 SvelteKit 路由，所以 Portal 登录页复刻它的布局和文案；admin 登录页没有语言控件，Portal 把语言选择放在卡片下方。(2) Portal 请求行不再显示会话；会话在详情页里，`portal-requests.spec.ts` 的断言已改。(3) 请求详情页的返回链接改为顶栏面包屑「请求 › 请求详情」，`from` 参数保留；详情页各段落仍是 Portal 自己的组件（`RequestDetailView`），本 PR 只统一了外壳、对话框和面包屑，段落级共享（能力参数）留待后续。(4) 我的密钥页改成 Admin 密钥页的只读版（`?section=` 四段），Portal 接口不返回密钥名，标题固定为「我的密钥」；限速和并发未设置时写「跟随系统默认（不限）」，因为 Portal 看不到系统默认值本身。(5) 总览：不设预算时去掉底部「不限」条，预算用到 80% 起在标题下出现共享提示行，链接到「我的密钥」。(6) Admin 里没有被引用的旧 `RequestsTable.svelte` 仍保留（`cards-table.test.ts` 在引用它）。
## 2026-12-23 · 会话滚动保留与在线清理（07、10–12）

实测积压清理时，单独的 SQLite 工作线程仍能连续取得写锁。每次完整正文及图片只删一条，后台累计工作约 4 毫秒后在事务外等待工作时间的三倍，单次最多一秒。Linux 磁盘压力升高时延长到一秒。牺牲后台吞吐以减少前台等待，单个大响应的级联删除仍是原子事务。

同库临时接流实例只在进程内生成自己的内部密钥，沿用有效内部用户的权限，不启动后台调度，也不轮换订阅凭证。主实例启动时原子更新内部密钥，避免旧连接排空期间短暂失去身份。此模式限无迁移、凭证有效期充足的短暂切换，进程本地的并发计数不能合并。

长会话达到 10,000 个版本或默认 1 GiB 后仍接收新记录。完整请求定期建立独立起点，旧段按批删除。跨段引用可能让最新链暂时超出目标，优先保证可还原。序号仅作游标，数量另计。整个会话仍按最后活动时间过期。只有 SQLite 卷触及磁盘预留时才暂停可选正文采集，空间恢复后自动继续。

频繁重启可能让固定间隔清理一直等不到首轮。调度改为每分钟检查上次完成时间，按压力和总开关补跑。管理页分别显示逻辑占用、可复用页和磁盘余量。列表及汇总查询移出 SQLite 请求主线程，减轻冷读拖慢流式调用的风险。数据库文件能否缩小取决于实例自身的回收机制。

## 2026-12-22 · 可追溯记忆（08、12–14、Portal）

短中文提问自动带入时，单个重合词可能把北站的寄存柜当作南站的资料。现在用运行环境的中文分词复核主题和所问字段，允许多项问题用不同记录回答。此规则偏保守，改写或生僻词可能少选。主动搜索保留相近候选，供用户查证。

线上验收发现，Responses Lite 重建消息序列会漏掉字符串形式的用户输入和随附记忆。首次请求及续聊均按用户消息保留该字符串。自动匹配时仅凭“项目”“代号”等通用字段不足以带入已固定的事实。单独查找这些字段和排除词仍按原文匹配。用户明确结束任务时，当轮即停止补齐短期目标。

现有会话录制与记忆分开授权。项目名仅作筛选，Portal 不再能自行加入共享项目。OAuth 令牌只读，项目内按 ID 展开要复查版本和当前权限。短期补齐限最近 24 小时，自动带入最多四条事实。遗留总结缺少逐句来源，存在停用项时保守隐藏派生内容，可能少召回。AgentCrew 需要受众绑定的短期 reader，未配置时不读取外部资料。付费重排需单独授权，不能用本次测试推断真实用户留存。

SQLite v63、PostgreSQL v62 保留原记录，不推测历史来源。新历史允许多个版本具有相同正文，产生新写入后不能直接降级到旧的全账号去重逻辑。升级和恢复见 [操作说明](docs/memory-evidence-guide.zh-CN.md)。

---

## 2026-12-21 · 请求列表和详情展示客户端来源（docs/07、12）

网关根据入站 User-Agent 识别客户端，必要时用 Codex 的 Originator 或 X-Codex-Client-Version 补充判断。只把枚举值写入 `DecisionRecord.client_kind` 和遥测表同名列，不保存原始请求头。客户端可以自行改写这些标识，因此结果仅供界面选择图标，不参与鉴权、密钥策略或路由。

SQLite v62 和 Postgres v61 增加可空列，不回填历史记录。管理后台和 Portal 对旧记录及缺少有效标识的请求返回 `unknown`，有 User-Agent 但无法识别的返回 `other`。应用只发送通用 SDK 标识时，界面只能识别到 SDK。

---

## 2026-12-22 · UI v3 原型：画布加卡片（Admin 总览、供应商账号详情、请求详情；Portal 请求详情）

原型分支 `feat/ui-v3-prototype`，不是发布。页面背景是浅灰画布（`#f4f4f6`），内容放进白色卡片（1px 浅边框、圆角 14、无阴影）。一张卡片就是一个完整的对象，不再是两行碎片。

- 共用组件只增不改，全部在 `@helm/ui`：`Card`（标题加可选「· 说明」、右侧操作、底部浅条；不可嵌套，没有 `class` 属性）、`CardGrid`（12 列网格，每张卡片按「页面容器宽度」写跨列数：base / md 40rem / lg 64rem / xl 96rem / xxl 128rem，逐级继承）、`StatStrip variant="cells"`（一张卡片里的一排数字格，格子之间 1px 分隔线）、`Page canvas`、`BrandIcon` 加 `providerIcon()` / `clientIcon()`、`RoutingStage`。`Segmented` 改成灰色轨道加滑动的白色滑块（全局生效，滑块用真实按钮量出宽度，首帧不滑入）。`Disclosure` 新增 `keepMounted`，`RouteTrail` 新增 `showSelection`。
- 画布靠 `main:has(.ui-page[data-canvas='true'])` 变灰（页面可以比窗口短）。要是 `:has` 的兼容性成问题，备选是让外壳读一个 CSS 变量。
- 图标来自 `@lobehub/icons-static-svg`（MIT，静态 SVG，随构建打包为 URL）。图标图案属于各自厂商，只用于指认服务商/客户端。没有图标时用首字母圆片。
- 请求详情的「怎么路由的」是一个路由图：左边请求，中间分类条（规则 → 小模型复核 → 策略，决定的那一步是墨色）加候选行，右边结果；连线按真实 DOM 方块量出来，缩放时重画，连线对读屏隐藏。成功的线是实线，其余是虚线。分类兜底（条）与执行兜底（候选行）仍在两个区域。详细的步骤列表折叠在「Step by step」里，原有 `chain-*` testid 都在，只是要先展开。账号池在命中的那一行下面原地展开，不再在步骤列表里重复。
- 记录里没有「客户端」字段，所以请求节点显示密钥名，并按密钥名猜客户端图标（猜不到就是首字母）。要显示真正的客户端，后端需要记录 user-agent 的归类，这是单独的一项。
- 一条「候选链」里没有的已尝试模型（固定模型、老记录用 lane 名当链）会追加在链后，保证答案行不会丢。
- 总览没有「Top keys」数据（只有按模型汇总），所以超宽屏没有第三张卡片。供应商详情在 2560 是三张并排（额度、本期、趋势）。
- 测试：`layout-budget` 对 `[data-ui=card-grid]` 页面放行「同行卡片」和首屏方块预算，改查「卡片不窄于 22rem」；`request-detail-parity` 把 `<Section` 换成 `<CardGrid` 和 `<Card `。

---

## 2026-12-22 · 总览恢复「按模型的 Token」环形图，并在宽屏与趋势图并排（Admin + Portal）

「按模型的 Token」在管理后台总览、Portal 总览和管理后台密钥详情页都是左边环形图、右边排名列表。列表同时是图例：每行有一个圆点，进度条用该扇区的颜色；环形图画的就是列表折叠后的同一批行（前五名加「其他」），展开列表时环形图仍是六个扇区，被折叠的模型沿用「其他」的灰色。颜色由 `rankModels` 统一分配，与 `modelShareRows` 保持一致。共用组合 `ModelShare` 放在 `@helm/ui`，环形图因依赖 LayerChart 由各应用的 `ModelDonut.svelte` 提供（两份内容相同）。环形图的提示框不限制在图内（`contained={false}`），否则长模型名会被翻到左侧并在页面边缘被截断。没有做「悬停列表行高亮扇区」。

宽屏时「Token 用量趋势」和「按模型的 Token」并成一行（约 3:2，顶边对齐），页面内容宽度低于 103rem 时仍然上下堆叠（1440 的笔记本不变）。这打破了「章节永不同行」的旧规则，所以做成显式的 `SectionRow`：只有放进它的章节才允许同行；`layout-budget` 里「章节共用一行」的检查对同一个 `[data-ui=section-row]` 内的章节放行，其他地方仍然报错。切换点跟随页面容器（`@container page`）而不是视口，和设置页的两列分组同一类写法。两个章节仍无边框、无填充。右侧列的环形图与列表之间的并排／上下堆叠由 `ModelShare` 自己的容器查询决定（36rem），列表不再设置宽度上限。

---

## 2026-12-21 · 补处理观察任务运行期间到达的消息（docs/08）

同一线程的新请求会复用正在运行的观察任务。任务读完消息后才到达的用户输入，可能要等到下一次请求或空闲清理才会被处理。现在，分页任务完成且没有安排后续任务时，会按原有上限再读一页。发现新增用户消息或内容溢出到下一页才重新入队，避免短会话反复提取相同事实。复查在后台执行，失败时记录日志，仍由后续请求或空闲清理补处理。

---

## 2026-12-21 · UI 改版 Phase D1：系统设置（Admin）

设置页改成一页到底：没有左侧栏，没有分组卡片。页头下面是 `SectionNav`（流量控制 / 隐私与内容记录 / 日志记录 / 数据保留与清理 / 维护操作），当前章节写入 `?section=`（id 不变，旧链接可用）。点击章节会 `pushState`（返回键回到上一章），滚动只 `replaceState`；两者都不是真正的导航，所以「离开前未保存」的守卫不会弹出。

- 每个章节是 `Section`（H2），章节内的组是 H3 加细线行。每一行是共用的 `SettingRow`：左边标题加帮助文字，右边控件。所有控件的左边缘落在同一条轴上（18rem 列）：下拉框和数字框填满该列，开关靠左对齐。「保留窗口」一行有开关加天数两个控件，开关在轴上，天数紧随其后。
- 共用组件的增量（只增不改）：`SettingGroup`（可选标题的一组行）、`SettingGroups`（章节内的组容器，页面容器宽度 ≥103rem（1648px，每栏 ≥760px）时分两栏，即 1920 屏幕展开侧栏时两栏，1440 笔记本始终单栏；否则单栏）；`helm.css` 新增 `.setting-group` / `.setting-groups` 规则，并让 `.ui-page .save-bar` 用 `--space-page` 抵消页面内边距。`SettingRow` 本身未改，分类页继续使用旧版布局。
- 文案：帮助文字里的 HTTP 状态码（429/503）、`MAX(...)` 公式和 VACUUM 改成了白话（7 种语言，旧键已删除）。维护操作的两个按钮各成一行，标题是「Delete old data now」「Free up disk space」，帮助文字复用弹窗里的说明。
- 「Clean now」按钮和它的确认弹窗按钮改为红色（删除不可撤销）；「Compact database」保持普通样式。两个确认流程不变。
- 验收后调整：两栏阈值由 107rem 降到 103rem，让 1920（展开侧栏）也分两栏。
- 踩坑：页面很短时 `SectionNav` 滚动监听会在到底时把高亮移到最后一个章节（已有行为）。

## 更早历史总览

2026-12-21 · UI 改版 Phase C（实体详情页：供应商账号、密钥、Portal「我的密钥」）：三页一页到底，标签改成章节，`SectionNav` 写入 `?section=`，旧 `?tab=` 仍可打开并被改写；账号页额度一行一个窗口，密钥页章节顺序为 今天、配置、用量、记忆、请求（请求是无限列表放最后），吊销移入「⋯」菜单；Portal 只有与默认值不同的设置才占一行；踩坑：页面很短时 `SectionNav` 会在到底时高亮最后一个章节（已有行为，e2e 因此不断言高亮）。

2026-12-21 · UI 改版 B1 请求详情（Admin + Portal）：两端共用 `packages/ui/src/request-detail/`（`RequestHero`、`RouteTrail`、`AccountSelection`）；页面一列到底，内容用 `Tabs` 并写入 `?tab=`；候选模型全部编号，超过 12 个先显示 8 个；重试不可用的原因直接显示；数字只在顶部色带出现一次；手机上色带三列、20px 数字以满足布局预算；旧语言包键暂留。

2026-12-21 · UI 改版 P4（Admin 通道、路由规则、请求分类、设置）：共用编辑外壳放在 `packages/ui`（SaveBar、ReorderList、SettingRow），只在有未保存改动时显示保存栏；通道按名称分组，请求分类候选改为拖拽排序（键盘可用）；设置页新增「隐私与内容记录」；踩坑：Svelte `$state` 代理须先 `$state.snapshot` 再 `structuredClone`；旧的「Move up」等语言包键未清理。

2026-12-21 的 P3b 将密钥详情改成控制页，保留了明文密钥只在对话框中短暂显示的约束。同日的 P2a 调整了 Admin 和 Portal 总览及请求列表。2026-12-21 · UI 改版 P2b 请求详情页（Admin + Portal）：顶部结论条 + 上一条/下一条（按 `?from=` 同筛选找邻居）+ `?tab=` 内容标签（replaceState，仅 search 变化时回读地址）；重试/重放不可用时带原因提示；当时详情接口缺 `key_id`（已在 #1166 补上）。

2026-12-20 · Codex 切换模型时保留工具历史和可选推理档位（docs/04、05、07）：`requestCompatibility.openaiResponses.history: vllm` 把历史工具声明移到顶层（同名同类型取当前声明），只在该次上游请求中去掉不可用的推理密文；候选均不兼容时在开启 SSE 前返回 400；Codex 只展示各候选共同支持且不超过密钥上限的推理档位。

2026-12-20 · 在 Codex 和 Claude Code 中展示自定义 lane（docs/04、05、06）：`show_in_codex` / `show_in_claude` 默认关闭，只控制目录展示；窗口取可用候选中最小值（Codex 95% 可用、90% 自动压缩），缺窗口/流式/工具能力的候选隐藏；自定义 lane 用简短通用编程指令；Claude Code 用 `helm-claude/<lane>`，实际窗口仍需在客户端配置。

2026-12-20 · Responses 流进展诊断（docs/05、07）在解析完整帧后立即更新统计，仅在内存中保留相邻增量的摘要，诊断信号不会触发重试或提前断流。详见[流式诊断](docs/07-observability.md#diagnosing-a-responses-stream)。

2026-12-19 · 所有对话 lane 优先使用同协议接口（docs/04、05、06）：先定候选模型，再按入站协议选该模型已声明的接口；托管配置改动后按实际地址和模型重新匹配；同协议接口不可用或不能处理工具/严格 JSON 时沿用供应商默认协议并经中间表示转换；上游已收到请求后沿用原错误和回退规则，避免重复生成或计费。

2026-12-17 · 百炼实时语音（docs/04、05、06、07）：每条连接只接受一次按住说话，仅在收到 session.finished 后按已发送 PCM 时长估价；实时连接按一次请求预留额度并占用并发名额至关闭事件；上游取消时用量可能缺失，因此拒绝带 Token/金额上限的受限密钥；人民币按可覆盖的固定汇率换算；本机模拟只覆盖协议联调，真实效果和计费未验证；同时校准了模型价格（DeepSeek 峰时、OpenRouter 单独报价、异步任务创建时冻结价目）。

2026-12-14 · Anthropic 重试与 Claude Code 恢复会话（docs/02、04、05）：503/529 重试沿用单次最长 10 秒预算，上游要求更久则保留原错误；401 仅在无禁止重试时立即刷新；明确的 `x-should-retry: false` 也停止模型回退；首个流事件前确认失败且有重试提示时按 HTTP 错误返回。

2026-12-12 · 更新模型和媒体协议（docs/04、05、07）：Gemini Pro、Flash 和图片通道分别选用 Carbon、Hydrogen 和 Nano Banana 3。OpenRouter 的 DeepSeek 回退锁定到已核对的快照。Seedream Pro 采用 5.5，Flash 继续使用 5.0。

2026-12-12 · MiniMax 文本通道升级到 M4：`minimax-text` 用 MiniMax-M4（100 万上下文、五档推理），旧 M3.1-Flash 别名仍可显式指定；默认国际站美元价，国内站价格单独配置。

2026-12-12 · GPT-6.3 Astra 配置：上下文 1,050,000，超 272K 用长上下文价；6.2/6.3 Astra 共用 `gpt-astra`（首选 6.3），6.2 Sol 用 `gpt-sol`；Codex 目录同步至 `rust-v0.177.3`，订阅最低客户端 `0.177.0`。

2026-12-11 · 按客户端关联号对账：SQLite 查虚拟列、Postgres 用 JSON 表达式并复用索引；仅汇总已入库遥测，pending_count 返回 null；单笔费用按可往返的十进制求和，历史已舍入的精度无法恢复。

2026-12-11 · 管理后台直播时可在当前浏览器隐藏上游账号标签。

过载时遵守上游 retry-after，有状态的续接请求保留原账号。2026-12-10 起，订阅池过载时优先尝试可用的同池账号，保留失败记录。此前还调整了 SQLite 分批清理、Codex 非流式响应还原、视频尺寸与上游压缩、决策模型轮转、虚拟素材授权、多模态计价、Portal 请求归属校验、供应商与账号管理及自托管免凭据配置。更早工作涵盖 API Key 暂停与吊销、固定配额和预算，客户端身份与版本快照，Codex／Claude／Grok／DeepSeek 协议兼容、模型目录与订阅额度，HTTP/WebSocket/SSE 生命周期、发送后结果不明禁止重放、fallback 与熔断，Memory 观察／注入／压缩／保留，payload/session 持久化、SQLite/Postgres 一致性与资源保护，图片／视频／语音权限及计费，Admin/Portal/i18n，以及构建、CI、Docker、发布与验收。历史默认值和实测以对应提交为准；完整条目可从基线 632e2971db3363b1a2575cba1ed31cbac213634c 的本文件及 Git history 回溯。 Fun-ASR／Paraformer 录音识别、零用量空截断恢复、文件转写下载凭据与预算回执等更早补记一并归入上述历史范围。
