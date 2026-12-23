# 实现笔记（Implementation Notes）

> 记录 spec 未覆盖、不得不自己做的决定，被迫的修改、权衡取舍，以及用户应当知道的坑与 TODO。
> **新条目追加在最上方**，格式：`## YYYY-MM-DD · 标题`，并注明所属 spec 章节。
>
> **体积控制规则（必须遵守）**：本文件只保留**最近 10 条**可追踪记录。完整原文可经 git history 回溯。

## 2026-12-23 · 记忆界面第二轮打磨（docs/08、Portal，纯 UI）

在记忆重做之后逐项消除对齐、重复和文案问题（评审列的 D1–D14）。没有改任何 API、网关或存储行为。

- **卡片内边缘一致**：`padding="none"` 的卡片里，表格第一列/最后一列的内边距等于 `--space-card`。`DataTable` 表头的 `px-3` 从类名移到 helm.css，否则 Tailwind 工具类的优先级压过这条规则，表头和单元格对不齐。
- **`wide` 列真正生效**：带 `wide: true` 的列（空间摘要、事实内容）显式 `whitespace-normal`；此前 td 的 `table-mode:whitespace-nowrap` 会把整行撑到约 5000px。事实内容改用 `overflow-wrap:anywhere`，长主题在 390px 下不再把行撑出卡片。
- **统计带**：`MemoryStats`（`StatStrip density="compact"`）在卡片里由调用方给出 `--space-card` 内边距，列间距收到 1rem，数字和时间同一字号，单位不折行（D3）；Admin 列表/空间页、密钥页、Portal 记忆页、Portal 我的密钥五处共用同一组件。
- **Portal 记忆页页眉说明**换成一句话「Read, correct or delete what Helm remembered.」；原句（谁能看到这些事实）与开关卡里的共用说明重复（D13）。
- **运行详情**：在卡片里去掉 `Disclosure` 自带的上下边线（外层卡片就是边框），四个分组的列改用容器查询（`@3xl:` / `@7xl:`），零值行不显示；补齐了从未进入语言文件的 5 个键（`Could use memory`、`Actually used memory`、`Memory use`、`No waiting or stuck jobs`、`Times`），此前中英混排（D7）。
- **总结编辑框**：`MemorySummaryDialog` 没有标签页或筛选，改用 `Modal fit` 按内容定高，文本区固定 `h-[min(22rem,50dvh)]`，不再满屏高下坠一大块空白；单测同步改为断言 fit。
- **证据搜索命中行**：来源、时间、「已替换」之间统一用「·」，被替换的决定显示「开始 → 结束」，无时间的行没有多余的点。
- **布局预算 e2e**：「memory scope page」此前打开一个不存在的空间，新加的 not-found 态让该用例失败；用例现在先 POST 一条事实造出真实空间（临时库），不再依赖 404 页面恰好满足布局预算。
- **删除** 已无人使用的 `.subject-chip` 样式。
- **i18n**：所有新增和修改的文案由人手逐语言写入（脚本只追加键、替换值），没有跑 `pnpm i18n:sync`（它依赖外部翻译服务）；中文之外的五种语言建议请母语者过一遍。

**第二轮（评审 15 项）**：
- **没加载出来就不下结论**：Portal 记忆页、Admin 列表页和空间页里，数字、总结、密钥、事实任何一块读取失败，都显示一句翻译好的话加「再试一次」，不再显示「还没有总结」「还没有记住事实」或空的密钥表。英文残留的根因：失败发生在语言文件还没载入时，`$t()` 在抛错那一刻就求值，得到的是英文键。现在失败只保存键（`problem()`），画到屏幕上时才翻译（`problemText()`）。
- **请求详情的记忆块**：`inbound_status`、`memory_writeback_status`、`mode`、证据类型的值域直接取自 `MemoryDecisionSchema` 并由测试逐个核对；`thread_source` 和跳过原因的值域来自网关代码（`memory-scope.ts`、`inject.ts`），测试里按同一份清单核对。
- **运行详情「没有来源的事实」**：这组数字数的是库里所有事实（含已替换、已删除），所以比页面上的「已记住」多。分组标题改成「全部事实（包括已替换和已删除的）」。没有改后端查询。
- **MCP 对话框**：`?mcp=` 带了未知值时打开第一个标签页（以前静默什么也不显示）。标签只写工具名、顺序 ChatGPT、Claude Code、Codex、JSON、curl；`Modal` 新增 `height` 参数，这个对话框用 `36rem`，仍是固定高度、内容在里面滚动。
- **取舍**：加载占位用 `StatStrip` 的 `placeholders` 画同样的栅格，而不是另做一套骨架，数字到达时卡片不会变高。搜索框的浏览器自带「×」在 helm.css 里对所有 `input[type=search]` 隐藏；清空靠删除文字或 Escape，没有另做清除按钮。
- **配色规则**：进度条有颜色的部分永远表示「已用」（#1210 已把供应商额度条改回已用）；本轮没有新增进度条。

## 2026-12-23 · Opus 5.6、Astra 计价和 ChatGPT 图片（docs/04、05、07）

Opus 5.5 从订阅发现和路由退出，显式旧型号在通配规则前拒绝。Opus 5.6 直连不自动开启 Fast。Astra 6.3 按实际服务档位和总输入选择价格，区分 30 分钟与 12 小时缓存写入。订阅的美元成本是按公开 API 价格估算的等值金额，历史账单不重算。

ChatGPT 图片接口独立于文本目录。自动模式为已取得模型目录的账号增加生图能力，手动白名单保持原样。单张请求省略 n，普通生成和编辑走独立接口，带蒙版的编辑沿用 Responses。发送后不切换账号或重试。上游可能返回不同于请求的尺寸，网关保留原图。

## 2026-12-23 · 供应商页只显示已配置的内容，上游用量改成同一套设计的分组表格（docs/11，Admin 界面）

**只显示已配置的**：没有任何密钥的连接（没有账号、没有环境变量密钥、也不是免密钥）不进默认列表和计数，状态下拉最后多一项「未配置 N」（地址 `status=unset`，仅在 N>0 时出现）。「未配置」视图是待办清单：最后一个配好后（或链接过期）自动回到完整列表，不留空页面，这靠两个读取都完成的标记，避免刷新瞬间误跳。只靠环境变量密钥的连接是正常行（状态「正常」，类型「API Key · 环境变量」），没有「添加 API 密钥」按钮；加密存储不可用时，菜单里不放按不了的项。「OAuth 登录已禁用」的提示只在有订阅账号时显示，并写进「添加提供商」的选项卡里。类型标签、状态和排序控件只在有可选项时显示（带着该参数的链接仍显示，以便清除）。用量、额度、优先级、启用这几列在所有可见行都是「—」时不画。

**取舍**：（1）`keyFamily()`：API Key 连接按 id 里的厂商分组，不再因协议是 `openai` 就归到 OpenAI 下（8.4 上 Kimi、MiniMax 曾被归到 OpenAI；只有 anthropic 协议仍回到 Claude）。线上（协议类型都是 compatible）不变。（2）额度条统一表示「已用」（有颜色的部分＝已用，≥75% 变黄，≥90% 变红，数字写「已用 N%」；用户指出按「剩余」填充会看反，已改回）。账号详情页的 `QuotaRows`、「当前周期」条和「额度详情」对话框相同（`quota-bar.ts` 是阈值与颜色的唯一来源；健康色用 `ink-muted` 灰蓝，不用黑色）；「用量历史」表里的「已用 %」是历史数据，保持不变。（3）`QuotaDetails` 由弹出层改成对话框（行菜单「额度详情」打开，账号详情页的「详情」按钮同样），信息一项不少。

**上游用量**：一张表，按厂商分组，列为账号｜用量｜额度，列表里有数据才显示该列。没有额度也没有用量的账号不逐行列出，只在表尾留一句「另有 N 个账号今天没有用量」，点开列出（地址 `upstream=all`）；需要处理的账号（需重新登录、限流、密钥失效）永远列出并排在组内最前。过期只在卡片头下一行安静说明，不再给每行打标签；读取失败用提示条并保留上一次的数据。账号单元、用量单元、额度条、分组头、状态词和窗口名称抽成共用件（`apps/admin/src/lib/providers/`），两张表共用。行点击进账号页（`?source=upstream`），API Key 行没有页面也没有菜单项，就不画 ⋯。上游测试 id 改为 `upstream-account-row`、`upstream-family-name`、`upstream-quota-cell`，避免和主列表重名。

**评审后的修改**：额度详情显示已用百分比、不带秒、标题带账号名、底部有「关闭」；用量写「22 Token」，费用未知时连分隔点一起省略；账号详情不重复厂商名，每个厂商都只有一个账号时不画分组头；账号、厂商名与服务商名相同的细节行不重复；所有提供商相关文案统一「账号」（繁体「帳號」，记忆范围、登录用户自己的「账户」菜单和「整个账户」保留原义）；账号名按自然顺序排（Key 7 在 Key 10 前）；Card 头部只有一个图标按钮时不换行（`.ui-card-head:has(> .ui-card-actions > .btn-icon:only-child)`，有文字按钮的卡片行为不变）；手机行里用量和额度与账号名左对齐，⋯ 在名字那一行（只用 CSS 和账号单元上的 `data-row-identity`，未改 `DataTable`）；关闭额度详情后焦点回到行的 ⋯ 按钮。**总览**：环境变量密钥/免密钥且没有池账号的连接算正常账号（`readyConnections`，池里已有账号的连接不重复计），数量为 0 时不再显示「0 个账号正常」。**布局预算**：首屏有 KPI 统计条（`[data-ui=stat-strip]`，顶部在 600px 内）算作首屏内容，上限不变；新增「总览带清单」用例（提供商读取返回空配置）。

**已知限制**：窄屏（390）手机行是靠 CSS 在不改 `DataTable` 的前提下排版的；若以后 `DataTable` 改了单元结构，需要同步 `helm.css` 里 `[data-row-identity]` 的规则。「{n} calls」在 n=1 时仍写作「1 calls」（原有文案键，未改复数）。

---

## 2026-12-23 · 缩短 CI 等待时间，避免慢机器误报超时（docs/10、12）

快速测试曾在全部用例通过、刚打印完汇总时撞上七分钟上限。现在分两组与类型检查、静态检查和完整构建并行跑，按托管机实际可用的 CPU 数分配进程。文件增减会改变分组，两组都构建 Admin 静态资源并生成 Portal 的 SvelteKit 配置，保证静态页面测试随时可跑。两组结果分别计入 `PR / verify`，任一组失败、取消或跳过都不能通过。

Store 契约按遥测、记忆和其余接口拆成三个文件，两种数据库仍执行相同断言。需要反复建库的测试在各自进程里迁移一次空库，保留带 pgvector 的内存快照，每次从快照打开独立的 PGlite 实例。验证迁移本身的用例仍从头执行迁移。测试步骤的时限按预计耗时的约两倍设置，实际耗时以 GitHub 托管机为准。

## 2026-12-23 · 自动刷新时保留当前内容（docs/07、08、11、Portal）

请求列表和 Portal 记忆页按已经浏览的深度取数。每次请求最多读取 200 条请求记录或 100 条记忆，超过上限就分批读取，全部成功后一起更新。列表越长，单次刷新需要的读取次数越多。切换筛选条件仍会重新加载，旧响应不能覆盖新筛选。定时刷新不显示旋转图标，手动点击保留反馈。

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

## 更早历史总览

此前将 Admin 总览、供应商用量和请求详情改为画布与卡片布局，Portal 同步调整。
2026-12-21 · 请求列表和详情展示客户端来源（docs/07、12）：网关按入站 User-Agent（必要时加 Codex 的 Originator 或 X-Codex-Client-Version）识别客户端，只把枚举值写入 `DecisionRecord.client_kind` 和遥测同名列（SQLite v62、Postgres v61，可空，不回填）；该值只用来选图标，不参与鉴权或路由；旧记录和无效标识为 `unknown`，无法识别的为 `other`。
2026-12-22 · 总览恢复「按模型的 Token」环形图（Admin + Portal）：列表兼作图例，环形图画列表折叠后的同一批行（前五名加「其他」），颜色由 `rankModels` 统一分配；共用 `ModelShare` 在 `@helm/ui`，环形图因依赖 LayerChart 仍由各应用的 `ModelDonut.svelte` 提供。宽屏（页面容器 ≥ 103rem）与趋势图并成显式的 `SectionRow`（约 3:2），layout-budget 只对它放行同行章节。没有做「悬停列表行高亮扇区」。
2026-12-21 · 观察任务完成后，若没有后续任务，按原上限再读一页，仅在有新增用户消息或内容溢出时重新入队。复查失败留待后续请求或空闲清理补处理（docs/08）。
2026-12-21 · 系统设置改为单页分节，地址栏保留章节位置，维护操作沿用二次确认。此前的界面改版统一了详情页、编辑器和账号隐私显示，密钥明文只在对话框中短暂显示。路由和协议调整涵盖同协议优先、Codex 工具历史、自定义通道、Responses 流诊断、Anthropic 重试和会话恢复、百炼实时语音、模型目录更新和客户端关联号对账。完整记录见 Git 历史。
