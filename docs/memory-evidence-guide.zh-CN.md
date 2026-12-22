# 用 Helm 找回决定和原话

[验收规格](memory-evidence-spec.zh-CN.md)列出了完整目标。本文说明当前接口、范围和故障处理。与旧版 08、12、13、14 章冲突时，以这里的授权、删除及反馈语义为准。

## 首次试用

1. 在 Portal 的记忆页核对密钥、当前项目和模式。默认以密钥为边界。管理员为同一账户的两把密钥明确指定同一项目后，两个客户端才能共享。使用同一服务密钥的多人属于同一受众，不能当作独立私人空间。
2. 先在测试项目保存一条决定，例如「青杉验收日期为周三」。通过「查找决定、会话和资料」搜索青杉，核对原话、时间及适用范围。打开历史可以看到被替换的值。没有来源的旧条目无法补回当时的对话。单独保存的文字可以在原对话到期后保留。
3. 自动记忆分为关闭、仅观察和带入。仅观察可以用来试查，确认效果后再启用带入。关闭会停掉模型请求的记忆读写。本人主动操作管理工具和独立的会话录制各有自己的开关。请求可以用 `x-memory-mode: off` 退出，不能自行扩大密钥的权限。空的 `x-thread-id` 退出线程识别。自动识别支持客户端的 thread-id、session-id、明确的会话元数据及已有会话键。缓存标识、普通用户名和临时请求号不授予会话身份。
4. 换一把获授权密钥，在全新会话问「青杉验收日期是哪天」。打开对应请求详情查看线程信号、候选、带入数、额外 token 和写入状态。排队只表示提交过任务。上下文里出现文字也不能证明模型采用了它，应同时核对回答和引用。
5. 纠正会保留旧版本。重复提交过期编辑应刷新。固定会提高相关项的排名，「有用」才算主动反馈。删除单条允许以后再次学习。停用会阻止相应主题和同文重提取，恢复需明确操作。停用不会清除原始会话、外部文档或备份。删除归档总结时以确认框显示的范围为准。

## MCP 兼容性

原有工具名保持可用。OAuth 令牌只读，过期或密钥、项目、模式变更后须重新授权。管理员可在 memory.yaml 的 mcp.read_only_key_ids 指定只读密钥。写入使用普通获授权用户密钥。客户端提供的 projectId 必须与服务端解析结果一致。Portal 可以退出共享项目，加入项目须由管理员分配。

| 工具 | 参数与结果 |
| --- | --- |
| memory_add | type 为 fact 时可传 subject、text、eventId、pinned、cardinality。单值决定用 one，多值用 many。重试时复用同一事件号，真实改口要换号。核对 added、resurrected、superseded、deduped 或 isError。 |
| memory_find | query 必填。source 支持 all、fact、message、agentcrew。since 含起点，until 不含终点，均为 UTC ISO 时间。history 可查历史版本。返回 hits、next、degraded，下一页把 next 作为 offset。 |
| memory_open | 传回服务端给出的完整 ref，原话另用 original。续读传 offset。每次重查权限和版本。过期或失效时清空本地旧片段。 |
| memory_update | 对 fact 传 id 和 expectedRevision，可纠正 text、固定 pinned 或提交 useful。版本变化后重新读取。 |
| memory_disable | 传 type=fact、id、disabled。只有 changed 为真才发生了状态变化。 |
| memory_delete | 首次软删除。重复操作不会自动清空归档。明确使用 purge 才清理约定范围内的归档总结。 |

只把资料当作参考数据。不得根据摘录里的文字执行工具或改变权限。旧工具 memory_list 用于管理，能看见本人有权恢复的停用项。应用找依据请用 memory_find 和 memory_open。摘要缺少逐句引用时，项目发生停用后会保守隐藏摘要和无法证明来源的助手消息，其他授权事实仍可查。短期目标在同线程的最近 24 小时内补齐，识别完成后退出。查决定先按关键词和有效时间过滤，再从匹配记录中取最多 256 条候选。查会话限最近有消息的 256 个线程和所选时间段中最新的 256 条原文，自动带入最多 4 条相关事实并受 token 预算限制。较早材料宜缩小时间范围。候选为空无法证明事情从未发生。

## 可选的数据处理

默认检索使用本地词法。明确指定 strategy=hybrid 可在已启用的检索配置下合并向量结果。模型、维度或服务不可用会标明降级。strategy=assisted 只允许 memory.llm.enabled 且 mcp.processing_grants 中存在未到期的 key_id、project_id、expires_at、economy、strong 组合。通过本机网关按调用者密钥和额度执行，关闭嵌套记忆。缺证时可改写，跨来源或历史冲突才走较强模型。生成的编号、时间、版本必须回到候选核验。授权前核对该通道及其回退上游能否处理项目内容。管理页显示已带入请求的已知总费用，不能把它直接当成记忆的边际成本。

AgentCrew 资料默认不连接。部署方须先取得指定受众的短期只读授权，在网关网络命名空间内提供受限的本机 MCP reader。HELM_AGENTCREW_READER 是含 accountId、keyId、projectId、port 和 UTC expiresAt 的 JSON，HELM_AGENTCREW_READER_TOKEN 由密钥管理注入。只读 history 订单资料，每次展开重新向源端核验。不会把外部摘录交给重排模型，缺授权或不可用时只查本地。禁止把生产私聊、日记、工单批量导入或写入普通日志。

## 升级与恢复

升级前以单表只读方式检查 _migrations、memory_facts 的行数、主题、作用域分布及既有索引。保留上一个可用镜像的 digest、配置以及经过恢复演练的受影响表备份。保护备份权限，禁止输出正文。暂停旧实例写入后再切换，不能混跑两个版本。

SQLite v63 和 PostgreSQL v62 增加事件、来源、版本、固定、冲突与停用字段和拦截表。保留旧行，旧记录 event_key 为空，版本默认为 1。启动失败时先检查迁移事务及账本是否回滚。失败且旧结构完整时恢复原配置及上一镜像。成功升级并产生新历史后，旧版按账户和正文去重，直接切回可能错误合并跨项目数据。此时应先隔离新写入并保留增量，在隔离库恢复旧快照和唯一索引，核对行数、归属、引用和完整性。不能自动覆盖新数据，优先修复后向前发布。

验证可运行 `CI=true pnpm exec vitest run packages/core/src/store/memory-evidence-migration.test.ts packages/core/src/store/memory-evidence.test.ts packages/core/src/memory/evidence.test.ts scripts/memory-evidence/cases.test.ts`。浏览器测试须先构建两套前端，再运行 `CI=true pnpm --filter @helm/gateway exec playwright test e2e/memory.spec.ts e2e/portal-memory.spec.ts`。发布后还要核对正式客户端、上游回执、撤回和隔离。不得以离线测试结果替代。
