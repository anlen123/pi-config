# AGENTS.md

## 沟通规则

1. 尽量用中文回答。
2. 解决问题后，需要总结一下再告诉用户。
3. 如果网络请求不通，可以尝试用pc命令，他会链接宿主机的代理，如果还不行就当作网络超时。
4. 每次代码优化完成后，自动进行commit和push，并且commit必须是中文的内容，但是如果分支是master，则需要告诉用户是否要commit和push,如果不是则直接commit和push
5. 想找项目仓库可以到 `~/oppo/_repos` 中查看。

## DataLand 仓库最简调用链路

- **SQL / 数据研发主链路**：
  `dataland-code-agent` / `dataland-warehouse-agent` → (HTTP MCP `/mcp`) → `dataland-mcp-server` → (OpenAPI `/open-api/adhoc/*`) → `dataland-analysis-web` → (ESA Dubbo + RocketMQ) → `dataland-sql`
- **指标链路**：
  `dataland-code-agent` / `dataland-warehouse-agent` → (HTTP MCP `ophin.oppoer.me/mcp`) → `dataland-metrics` → (ESA Dubbo) → `analysis-web` / `data-access-web` / `offline-web`
- **元数据 / 离线 / 实时接口**：
  `dataland-mcp-server` → (OpenAPI) → `dataland-data-access-web` / `dataland-offline-web` / `ostream` / `dam.oppoer.me`
- **运维排障链路**：
  `dataland-code-agent` (A2A) / `dataland-mcp-server` (SSE) → `dataland-ops-agent` → (OpenAPI) → DataLand 各环境服务
- **可观测链路**：
  各 Agent & `dataland-mcp-gateway` → `langfuse_v3` ↔ `langfuse_analysis` (`/analysis`)
- **完整架构与仓库说明**：详见 `/root/oppo/_repos/ARCHITECTURE.md`

## 子代理派活路由（强制）

派活不是可选项：命中下表就直接用 `subagent` 派给对应子代理，不要自己写完再说"顺手做了"。

| 触发条件 | 派给 |
|---|---|
| 中文润色 / 改写 / 翻译文档，或需要落盘改文案 | 要改文件 → `agy-writer`；只给建议 → `agy` |
| 联网查官方文档、版本状态、最佳实践 | `agy`（重要结论可再用内置 `researcher` 交叉验证） |
| 写代码 / 写脚本 / 补测试 | `qoder-writer`，或 workflow 模板 `scripts/pi-boss/dev-with-review.js` |
| 要零误报的代码评审、方案论证 | `qoder` |
| 需要 MCP(dataland) / pi-lens / 多轮澄清 / 边聊边改 | 自己做，不派 |

执行细则：

1. 派活 brief 必须自包含：目标 / 约束（只读？改哪些文件？）/ 输出格式 / 验收标准。外部 CLI 不能追问、不能 resume。
2. 子代理说"已验证/已测试"只算自称通过，关键命令必须自己复跑后才算数。
3. 一次派多路（≥3）用 workflow 模板 `scripts/pi-boss/research-pack.js`，不要连点多个 `subagent`。
4. 汇报时说明谁干的（agy / qoder / 自己），以及哪些结论是自己复验过的。
