# STATUS — 当前状态

> 最后更新：2026-12-06T15:00:00+08:00
> 对应提交：e69ec05261ac5e30afab40bd7d9c782efc86e4a2（交互式登录）

## 阶段

**M0 真实账号验证已通过；M1 引擎进行中**——本地实例运行中，真实账号完成登录、模型清单（88 个）、含工具调用对话与用量读取；内部协议端点（models/usage/checkin）已接线，`/v1` OpenAI 网关尚待实现。

## 已完成

| 项 | 证据 |
|---|---|
| 合规边界确认为 **S1**（T-001，解除 BLK-01） | `PROJECT.md` §4.1 边界确认条目；决策 D-006 |
| vendor `packages/trae` v0.2.65 到 `engine/src/protocol/`（T-003） | 31 个测试文件 / 405 用例全部通过；`index.mjs` 去头 SHA-256 与上游一致；来源 `4f57605` |
| 引擎骨架：配置校验、内部 HTTP（Bearer）、优雅停机 | `engine/src/main.mjs`、`config.mjs`、`http/internal.mjs`；冒烟测试通过 |
| 凭据加密存储（T-004）：AES-256-GCM + AAD 绑定 + 文件锁 + 原子替换 | `engine/src/credentials/`；单测覆盖并发/篡改/坏密钥 |
| 交互式登录（T-006）：`start` 返回 sid + 授权 URL，前端 2 s 轮询；10 min 超时、终态保留 15 min、迟到结果不改写、落盘失败单独报错 | `engine/src/login/`、`engine/src/http/dev-login.mjs`；7 个登录单测 + 6 个 HTTP 用例；56/56 全通过（2026-12-06T14:45） |
| 选号纯函数（T-007 前半）：权重/冷却/模型/套餐拒绝/会话粘性 | `engine/src/pool/`；B1–B4 行为单测覆盖 |
| 测试运行器决策（T-013） | 决策 D-007：Bun 1.4.5 仅 devDependency |
| 上游同步机制 | `docs/upstream-sync.md`；协议目录 README 固化"只读"规则 |
| **T-002 真实账号四步验证**：登录 → 模型清单 88 个 → 非流式工具调用返回 `finish_reason=tool_calls`、`get_weather({"city":"北京"})` → 用量 `Credits` 2100/已用 40.23 | 账号 `acc_3678285702365226`（trae-cn）；证据见 `VERIFICATION.md` 2026-12-06T14:50 起各行 |
| 内部协议端点：`/internal/models`（池级并集，按账号缓存模型数）、`/internal/accounts/{id}/models|usage|checkin`（用量/签到），凭据不足或读取失败显式报错 | `engine/src/upstream/plugin.mjs`、`engine/src/http/internal.mjs`；61/61 单测通过 |

## 进行中

- **T-007** 选号接入请求路径（纯函数已就绪，尚未被网关调用）。
- **T-008** OpenAI 兼容网关（`/v1/chat/completions`、`/v1/models`）：协议层已验证可返回 OpenAI 分片，网关尚未落地。
- **T-011** 用量三口径：CN credits 已真实读取；Global 美元、企业席位池与真实签到尚未验证。

## 阻塞

| 编号 | 事项 | 影响 | 解除条件 |
|---|---|---|---|
| — | 无 | — | — |

BLK-01（合规边界）已于 2026-12-06 解除（D-006）；BLK-02（真实账号）已于 2026-12-06 解除（真实登录 + 四步验证通过）。

## 已知差异

| 差异 | 说明 | 处置 |
|---|---|---|
| 控制面与前端不存在 | `server/`、`web/`、`deploy/` 仍只有 `.gitkeep` | 按 TASKS M3–M5 逐项落地 |
| `protocol/` 未按九个模块拆分 | 整文件 vendor + 31 个测试同目录（D-008） | T-020 以 facade 薄封装补齐，不改原文件 |
| 协议端点部分仍以 501 占位 | 宁可显式"未实现"，不返回空数据 | 登录/模型/用量/签到已实现；其余随网关任务接线 |
| 实现文档记载 367 用例 | 0.2.65 运行时为 405 用例（静态 `test(` 369 处） | 口径差异，已记入 `upstream-sync.md` |
| 提交签名被仓库级关闭 | 本机未安装 GPG（D-004） | T-018 |
| 仓库已公开 | 公开的是代码与文档，不是服务（D-005） | T-019 提交前审计 |

## 下一步

1. **T-008** OpenAI 网关（`/v1/chat/completions` 流式/非流式、工具调用、中止；`/v1/models` 读池级并集）。
2. **T-005** 单飞续期（验收：10 并发只触发 1 次 `ExchangeToken`；refresh 被他人消费时不登出）。
3. **T-007** 选号接入网关请求路径（现有纯函数）。
4. **T-011** Global 美元 / 企业席位池 / 真实签到验证（CN credits 已完成）。
