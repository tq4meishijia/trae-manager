# Trae Manager 实现文档

> 版本：v1.0　日期：2026-12-06
> 适用范围：本文档描述 Trae Manager 的目标实现，作为开发、评审、测试与运维的统一依据。
> 一致性基线：`magpie-community/plugins@packages/trae`（v0.2.65）、`ithtelab/workbuddy-manager`（v2.12.3）。文中所有常量、字段名、行号均取自这两个版本的实际代码；上游变更后需按 §9.3 同步。

---

## 0. 阅读指引

| 角色 | 建议阅读顺序 |
|---|---|
| 产品/项目负责人 | §1 → §2.2 → §10 → §11 |
| 后端开发 | §2 → §3 → §4 → §5 → §6 |
| 前端开发 | §3.3 → §4.2 → §6.4 → §7 |
| 测试 | §5 → §6.3 → §7 |
| 运维 | §8 → §9 → §10 |

文档中 `【E】` 表示引擎侧（Node），`【C】` 表示控制面（Python），`【W】` 表示展示层（Next.js）。

---

## 1. 需求目标

### 1.1 产品定位

Trae Manager 是一个**本地/内网部署的 Trae 账号管理与 OpenAI 兼容网关**：把若干经过明确授权的 Trae 账号组织成池，向内部客户端提供统一的 `/v1/chat/completions` 接口，并提供可视化的账号、密钥、用量、审计管理界面。

**边界（必须写进产品文案与首启提示）**：

- 仅管理**本人或已获得明确书面授权**的账号；
- 默认仅监听 `127.0.0.1`，对外开放需显式配置并二次确认；
- 不提供批量注册、接码、账号交易、对外转售能力，且**不实现**任何绕过风控的功能；
- 本产品不隶属于 Trae / 字节跳动，使用风险由部署者承担。

### 1.2 功能需求

| 编号 | 需求 | 优先级 | 验收要点 |
|---|---|---|---|
| FR-1 | 浏览器 OAuth 纳管账号（CN / Global / 企业三种入口） | P0 | 完成授权后账号自动入库、状态为可用 |
| FR-2 | 账号池调度：按权重、冷却、额度、模型可用性选号 | P0 | 单账号 429 不影响其他请求 |
| FR-3 | 凭据自动续期，同一账号全局单飞 | P0 | 并发 10 请求只触发 1 次 ExchangeToken |
| FR-4 | OpenAI 兼容 `/v1/chat/completions`（流式/非流式） | P0 | 官方 SDK 直连可用，工具调用正确回传 |
| FR-5 | `/v1/models` 返回池级聚合模型目录 | P0 | 只返回至少一个账号可用的模型 |
| FR-6 | 多密钥分发：配额、有效期、IP 白名单、模型白名单 | P1 | 越权请求被 403 拒绝并留痕 |
| FR-7 | 用量展示：credits / 席位池 / 单轮结算 | P1 | 与 Trae 官方页面数值一致（允许 ≤1% 误差） |
| FR-8 | 每日签到（仅 CN），支持定时与手动 | P1 | 9074/9095 正确归类，不重复尝试 |
| FR-9 | 全量审计：每次调用的密钥、IP、模型、状态、首字延迟、Token | P1 | 可按密钥/账号/时间检索 |
| FR-10 | 任务调度：签到、保活、续期、连通性探测 | P2 | 失败可重试、可查看历史 |
| FR-11 | 模型中心：上下文、最大输出、多模态、推理档位、倍率 | P2 | 数据来自实时列表而非硬编码 |
| FR-12 | 多语言（中/英）与深浅色主题 | P2 | 切换后无残留文案 |

### 1.3 非功能需求

| 维度 | 指标 | 说明 |
|---|---|---|
| 首字延迟开销 | ≤ 150 ms（P95） | 网关自身引入的额外延迟，不含上游 |
| 吞吐 | 单实例 ≥ 50 并发流式请求 | 受上游限流约束，非本系统瓶颈 |
| 可用性 | 单账号故障不影响整体 | 池内自动摘除与恢复 |
| 冷启动 | ≤ 5 s（引擎）、≤ 8 s（控制面） | 含凭据解密与池重建 |
| 凭据安全 | 明文仅存于引擎内存 | 静态加密、日志脱敏、不落库 |
| 可观测 | 结构化日志 + 关键指标 | 登录成功率、429 率、解析失败率 |
| 资源占用 | 空闲 ≤ 300 MB（引擎）/ ≤ 250 MB（控制面） | 100 账号规模 |

### 1.4 非目标

- 不做多租户 SaaS、不做计费结算、不做对外售卖；
- 不实现 Trae IDE 的补全、Agent 编排等 IDE 内能力；
- 不替代官方客户端，不修改官方客户端文件（只读，且默认关闭）；
- 不做模型微调、不做 prompt 管理平台。

### 1.5 术语

| 术语 | 含义 |
|---|---|
| realm | Trae 的部署域：`trae-cn`（trae.cn）、`trae-global`（trae.ai） |
| chat function | Trae 侧的服务分组：`chat_v3`、`solo_agent`、`builder_v3` 等，决定模型清单 |
| twin | 企业租户自建模型与预置模型同名时的区分标识，形如 `provider//config_name` |
| Max 变体 | 同一模型的大窗口模式，id 加 `-max` 后缀 |
| 单飞（single-flight） | 同一 key 的并发操作只执行一次，其余等待同一结果 |

---

## 2. 整体架构

### 2.1 架构原则

1. **协议与策略分离**：协议层只回答"怎么和 Trae 说话"，池化、配额、鉴权属于策略层，二者不交叉。
2. **控制面不碰凭据明文**：凭据只在引擎进程内存中解密，控制面只持有引用与摘要。
3. **界面层不碰协议**：前端只调用控制面 REST，永不直连引擎。
4. **上游可替换**：引擎对控制面暴露的接口与 `workbuddy2api` 的 admin 接口**同构**，使 `wb2api.py` 可平替。
5. **状态诚实**：任何"未知"必须渲染为未知，禁止以 0/空数组代替失败。

### 2.2 架构方案对比与选型

| 方案 | 组成 | 优点 | 缺点 | 适用场景 |
|---|---|---|---|---|
| **A. 双运行时**（推荐） | Next.js + FastAPI + Node 引擎 | 协议层零改动复用；控制面沿用成熟实现；故障隔离 | 两套运行时，部署稍重 | 本项目 |
| B. 全 TS 单运行时 | Next.js + Node 引擎同进程 | 单进程、类型统一 | 需重写 10 万行 Python 控制面；放弃已验证的运维能力 | 仅做 MVP 子集时 |
| C. 全 Python | FastAPI 单进程 + Node sidecar | 部署与 A 接近 | 边界模糊，Python 侧要重复实现协议 | 团队无 Node 经验时 |

**推荐 A**。理由：`index.mjs` 是零依赖 ESM，天然适合独立进程；`workbuddy-manager` 的"控制面 + 外挂数据面"模式已被 146 个版本验证；A 允许两侧独立升级与独立重启。

### 2.3 进程与部署拓扑

```
                    ┌──────────────────────────────┐
  浏览器 ──────────▶│ 进程 1  FastAPI  :7864       │
                    │  · 静态托管（Next 导出产物）  │
                    │  · 面板 /api/*                │
                    │  · 对外 /v1/*                 │
                    └───────────┬──────────────────┘
                                │ 内部 HTTP（loopback + Bearer）
                    ┌───────────▼──────────────────┐
                    │ 进程 2  Node 引擎  :8788      │
                    │  · /internal/*                │
                    │  · /v1/*（内部转发用）         │
                    └───────────┬──────────────────┘
                                │ HTTPS
                          Trae 官方服务
```

- 进程 1 由 `uvicorn` 托管；生产模式下 Next.js 以**静态导出**产物交由 FastAPI 托管，不再单独起 Node 服务。
- 进程 2 仅监听 `127.0.0.1`，以 `TRAE_ENGINE_TOKEN` 校验调用方。
- 开发模式下 Next 以 `next dev` 独立运行（:3000），通过 `rewrites` 代理到 :7864。

### 2.4 分层与依赖规则

| 层 | 允许依赖 | 禁止依赖 |
|---|---|---|
| L1 展示层 | L2 的 REST 契约 | 数据库、引擎、协议代码 |
| L2 控制面 | L3 的内部契约、自身 DB | 直接 import 协议代码 |
| L3 引擎 | 协议层、自身内存态 | 控制面 DB（不得反查） |
| L4 存储 | — | 被上层直接访问（须经仓储层） |

**硬规则**：L3 不得读写控制面数据库；L1 不得出现任何 Trae 端点地址。CI 中以依赖检查脚本强制（见 §7.5）。

### 2.5 目标仓库结构

```
trae-manager/
├── engine/                        【E】Node 20+，ESM
│   ├── src/
│   │   ├── main.mjs               进程入口、HTTP server、优雅停机
│   │   ├── config.mjs             环境变量与默认值
│   │   ├── http/
│   │   │   ├── internal.mjs       /internal/* 路由与鉴权
│   │   │   ├── openai.mjs         /v1/* 路由
│   │   │   └── errors.mjs         错误映射与响应封装
│   │   ├── pool/
│   │   │   ├── index.mjs          池门面：pick/report/mark
│   │   │   ├── selector.mjs       选号算法（权重/冷却/额度/模型）
│   │   │   ├── health.mjs         冷却、熔断、恢复
│   │   │   └── affinity.mjs       会话粘性（session → account）
│   │   ├── credentials/
│   │   │   ├── store.mjs          加密读写、原子替换、文件锁
│   │   │   ├── refresh.mjs        单飞续期、SETTLE 兜底
│   │   │   └── crypto.mjs         AES-256-GCM + 密钥来源
│   │   ├── protocol/              ← vendor 自 packages/trae
│   │   │   ├── sites.mjs          SITES 表（外置为 JSON 亦可）
│   │   │   ├── auth.mjs           toAuth/fromAuth/exchange/renewal
│   │   │   ├── login.mjs          browserSignIn 改造版
│   │   │   ├── chat.mjs           traeMessages/chatBody
│   │   │   ├── stream.mjs         sse/parts/openai
│   │   │   ├── tools.mjs          jsonCall/glmCall/nameCall/looseJSON
│   │   │   ├── models.mjs         liveModels/listOf/batchLists
│   │   │   ├── usage.mjs          credits/seatPool/billing
│   │   │   └── checkin.mjs        签到
│   │   └── obs/
│   │       ├── logger.mjs         结构化日志 + 脱敏
│   │       └── metrics.mjs        指标
│   └── test/
│       ├── fake-trae.mjs          假 Trae（node:http 版）
│       ├── nonet.mjs              断网守卫
│       └── *.test.mjs
├── server/                        【C】Python 3.11+
│   ├── main.py
│   ├── routers/                   accounts keys logs stats models gateway ...
│   ├── services/
│   │   ├── engine.py              ★ 替代 wb2api.py 的引擎适配器
│   │   ├── reload.py              重载编排（沿用）
│   │   ├── cooling.py / grouppool.py / modelcatalog.py
│   │   └── ...
│   └── db.py
├── web/                           【W】Next.js 15
│   ├── app/(main)/{dashboard,accounts,keys,models,logs,tasks,settings}
│   ├── components/common/{accounts,layout,settings}
│   └── lib/                       纯函数 + 测试
├── deploy/
│   ├── docker/ Dockerfile docker-compose.yml
│   ├── systemd/ trae-manager.service trae-engine.service
│   └── windows/ launcher（双进程托管）
└── docs/
```

---

## 3. 核心模块职责

### 3.1 引擎（L3）

| 编号 | 模块 | 职责 | 输入 | 输出 | 关键约束 |
|---|---|---|---|---|---|
| E1 | `pool/selector` | 从池中选出一个可用账号 | model id、session id、排除集 | accountId 或 `NoAccount` | 纯函数，可单测；不发起 IO |
| E2 | `credentials/refresh` | 保证给定账号持有有效 JWT | accountId | `{access, expires, renewed}` | 同账号全局单飞；不并发消费 refresh |
| E3 | `protocol/chat` | OpenAI 请求 → Trae 请求体 | OpenAI body、账号、function | Trae body | 纯函数；不做网络 |
| E4 | `protocol/stream` | Trae SSE → OpenAI chunk | ReadableStream | AsyncIterable\<chunk\> | 支持中止；不缓冲整包 |
| E5 | `protocol/tools` | 多方言工具调用解析与修复 | 文本增量 | tool_calls | 与原实现逐字一致，不改写逻辑 |
| E6 | `protocol/models` | 拉取并缓存模型清单 | 账号、function | ModelEntry[] | 5 min 缓存；失败保留上次 |
| E7 | `protocol/usage` + `checkin` | 用量读取与签到 | 账号 | UsageView / CheckinResult | 区分"读取失败"与"值为 0" |

**E1 选号算法（伪代码）**

```js
pick(model, { exclude = new Set(), session = null } = {}) {
  const now = Date.now()
  const candidates = pool.filter(a =>
    a.status === 'active' &&
    !a.disabled &&
    !exclude.has(a.id) &&
    (a.cooldownUntil ?? 0) <= now &&
    a.hasModel(model) &&                    // 见 E6 的目录
    !a.refusedOnPlan(model, now)            // PLAN_REFUSED_MS = 6h
  )
  if (!candidates.length) throw new NoAccount(model)
  // 会话粘性优先：同一对话尽量落在同一账号（Trae 按 session 计会话）
  const sticky = session && candidates.find(a => a.id === affinity.get(session))
  if (sticky) return sticky
  // 加权随机：权重默认 1，额度充足者权重可放大
  return weightedPick(candidates, a => a.weight * quotaFactor(a))
}
```

> 粘性设计的原因：`chatBody` 中的 `session_id` 是 Trae 计会话与结算的键（`index.mjs:1728`），跨账号漂移会造成会话碎片与结算归属混乱。粘性 TTL 建议 30 min。

### 3.2 控制面（L2）

| 编号 | 模块 | 职责 | 与现有实现的对应 |
|---|---|---|---|
| C1 | `services/engine.py` | 引擎适配器：状态、账号、模型、签到、重载、登录会话 | **替代** `services/wb2api.py`，接口同构 |
| C2 | `services/reload.py` | 重载编排，0.8 s 合并窗口、状态机、读侧自愈 | 直接沿用 |
| C3 | `routers/gateway.py` | `/v1` 鉴权 → IP → 模型映射 → 转发 → 计量 | 沿用，仅改上游目标 |
| C4 | `keysvc` / `security` / `iputil` | 密钥校验、会话鉴权、IP 规则 | 直接沿用 |
| C5 | `services/cooling.py` `grouppool.py` `modelcatalog.py` | 冷却、分组、模型目录 | 沿用，字段按 Trae 领域调整 |
| C6 | `services/taskrun.py` + `dailyplan.py` | 签到/保活/探测的调度与执行 | 沿用骨架，任务类型替换 |

**C1 适配器契约（Python 侧）**

```python
class EngineClient:
    def status(self) -> PoolSnapshot: ...
    def list_accounts(self) -> list[AccountView]: ...
    def add_account(self, cred: dict) -> AccountView: ...
    def delete_account(self, account_id: str) -> None: ...
    def usage(self, account_id: str) -> UsageView: ...
    def checkin(self, account_id: str) -> CheckinResult: ...
    def models(self, realm: str | None = None) -> list[ModelEntry]: ...
    def reload(self) -> ReloadState: ...
    def login_start(self, realm: str, enterprise: bool = False) -> LoginSession: ...
    def login_poll(self, sid: str) -> LoginSession: ...
```

### 3.3 展示层（L1）

| 编号 | 模块 | 职责 | 借鉴来源 |
|---|---|---|---|
| W1 | `app/(main)/accounts` | 账号列表、添加、登录轮询、冷却、分组、批量导入导出 | `workbuddy-manager/web/app/(main)/accounts` |
| W2 | `app/(main)/dashboard` | 池健康度、额度分布、实时 QPS、异常账号 | 同上 `dashboard` |
| W3 | `app/(main)/models` | 模型目录：上下文、最大输出、多模态、推理档位、倍率 | 同上 `models` |
| W4 | `components/common/layout` | `PageHeader` `StatCard` `SectionTabs` `CommandPalette` `EmptyState` `ConfirmDialog` | 原样复用 |

**状态四态约定**（`lib/async-state.ts`）：每个数据区块必须显式建模 `loading | ok | failed | empty`，并在 UI 上可区分。禁止 `data ?? []` 直接渲染。

---

## 4. 关键接口与数据结构

### 4.1 内部契约（控制面 ↔ 引擎）

统一前缀 `/internal`，`Authorization: Bearer $TRAE_ENGINE_TOKEN`，仅 loopback。

#### `GET /internal/status`

```json
{
  "realm": "trae-cn",
  "startedAt": "2026-12-06T03:00:00.000Z",
  "accounts": { "total": 12, "active": 10, "cooling": 1, "expired": 1 },
  "requests": { "inflight": 3, "total": 18234, "failed1h": 12 },
  "latency": { "firstTokenP95Ms": 820 },
  "version": "1.0.0"
}
```

#### `GET /internal/accounts`

```json
{
  "accounts": [
    {
      "id": "acc_01HX...",
      "realm": "trae-cn",
      "uid": "123456789",
      "name": "user@example.com",
      "plan": "Pro",
      "status": "active",
      "weight": 1,
      "enterprise": false,
      "expiresAt": 1765000000000,
      "cooldownUntil": null,
      "lastError": null,
      "models": 14,
      "credits": { "limit": 500, "used": 120, "unlimited": false, "until": 1766000000000 }
    }
  ]
}
```

> 响应**不得**包含 `access` / `refresh` / `devicePrivateKey`。

#### `POST /internal/accounts`

请求体为加密前的 `AuthRecord`（见 §4.3）。返回同上结构。

#### `POST /internal/accounts/{id}/checkin`

```json
{ "result": "claimed", "credits": 100, "at": "2026-12-06T00:10:03.000Z" }
```

`result` 取值：`claimed | done | inactive | ineligible | failed`（与 `index.mjs` 的 `auth.checkin` 语义一致）。

#### `GET /internal/accounts/{id}/usage`

```json
{
  "signIn": "kept",
  "plan": "Pro",
  "windows": [
    {
      "name": "Credits",
      "display": "120 / 500",
      "limit": 500,
      "used": 24,
      "amount": 120,
      "unit": "credits",
      "resetsAt": "2026-12-31T16:00:00.000Z"
    }
  ]
}
```

`used` 为百分比，`amount` 为绝对值；两者语义不同，不可混用（沿用 `seatUsageWindow` 的约定）。

#### `GET /internal/models`

```json
{
  "models": [
    {
      "id": "DeepSeek-V4-Pro",
      "name": "DeepSeek V4 Pro",
      "function": "chat_v3",
      "context": 200000,
      "maxOutput": 32000,
      "multimodal": false,
      "reasoningLevels": ["low", "medium", "high"],
      "rate": 0.8,
      "accounts": 9
    }
  ]
}
```

#### `POST /internal/login/start` → `GET /internal/login/{sid}`

```json
{ "sid": "ls_01HX...", "url": "https://www.trae.cn/authorization?...", "expiresAt": 1765000600000 }
```

```json
{ "sid": "ls_01HX...", "status": "pending|success|failed|expired",
  "account": { "id": "acc_01HX...", "uid": "123", "name": "..." },
  "error": null }
```

#### `POST /internal/reload`

```json
{ "ok": true, "accounts": 12, "tookMs": 240 }
```

### 4.2 对外接口

#### 4.2.1 网关（OpenAI 兼容）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/v1/chat/completions` | 流式/非流式；支持 `tools`、`tool_choice`、`reasoning_effort` |
| GET | `/v1/models` | 按密钥的模型白名单过滤 |
| POST | `/v1/embeddings` | **不支持**，返回 501（Trae 无此能力） |

错误响应统一为 OpenAI 形态：

```json
{ "error": { "message": "...", "type": "invalid_request_error", "code": "model_not_found" } }
```

#### 4.2.2 面板 API（节选）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/auth/login` | 面板登录，返回 HttpOnly Cookie |
| GET | `/api/accounts` | 列表（分页、筛选、排序） |
| POST | `/api/accounts/login/start` | 发起纳管，返回授权 URL |
| GET | `/api/accounts/login/{sid}` | 轮询结果（前端 2 s 间隔） |
| POST | `/api/accounts/{id}/checkin` | 手动签到 |
| POST | `/api/accounts/{id}/disable` | 临时禁用（改名 `.disabled` 语义改为池内标记） |
| GET | `/api/keys` / `POST /api/keys` | 密钥管理 |
| GET | `/api/logs` | 调用日志（按密钥/账号/时间/状态） |
| GET | `/api/stats/summary` | 汇总统计 |
| GET | `/api/models` | 模型目录 |
| POST | `/api/settings/reload` | 触发引擎重载 |

### 4.3 核心数据结构

#### AuthRecord（凭据，加密后落盘）

源自 `index.mjs:585`（`toAuth`），字段不可增删，否则 `fromAuth` 会丢信息：

```ts
type AuthRecord = {
  type: "oauth";
  access: string;              // Cloud-IDE-JWT
  refresh: string;             // 一次性 refresh token
  expires: number;             // ms epoch
  accountId: string;           // 展示名
  uid: string;
  clientId: string;            // CN: ono9krqynydwx5
  deviceId: string;            // CN 16 位数字 / Global 19 位
  machineId: string;           // 32 hex
  devicePublicKey?: string;    // P-256
  devicePrivateKey?: string;   // P-256，敏感
  api?: string;                // 模型主机覆盖（企业）
  region?: string;             // global: "us" | "sg"
  host?: string;               // 企业 console
  authHost?: string;
  account?: Record<string, unknown>;  // 租户信息
  consoleChat?: false;         // 4245 粘性标记
};
```

#### ModelEntry（模型条目）

源自 `get_detail_param` 的 `config_info_list`，关键字段：

```ts
type ModelEntry = {
  config_name: string;
  config_source?: number;          // 1 预置 / 2 租户自建
  provider?: string;
  status?: boolean;
  usage?: string;                  // 非 "chat_completion" 的条目会被过滤
  is_custom_model?: boolean;
  is_invisible_to_user?: boolean;
  multimodal?: boolean;
  display_config?: { is_custom_model?: boolean; multimodal?: boolean };
  model_detail_list?: Array<{ model_name: string; max_tokens?: number; provider?: string }>;
  context_window_tokens?: { dev?: number; max?: number };
  display_contact_config?: string; // JSON 字符串，含 consumption_rate / 折扣 / 峰谷
  reasoning_effort_config?: unknown;
  custom_config?: {                 // 企业自定义模型直连用
    base_url: string; ak: string; auth_type: number; status: boolean;
    client_connect?: unknown; custom_model_id?: string; is_custom_base_url?: boolean;
  };
};
```

派生规则（与 `index.mjs:3997` 一致）：

- `chatModel()` 过滤：`usage !== "chat_completion"`、`config_switch === false`、`/^custom_model/`、`is_custom_model === true`、`is_invisible_to_user === true` 一律排除；
- `devModel()`：`model_detail_list` 中 `__dev$` 结尾的条目，作为 `model_name` 发送；
- `maxModel()`：`__max$` 条目且 `context_window_tokens.max > .dev` 时生成 `-max` 变体；
- `twinId()`：`provider + "//" + config_name`，仅在与预置同名时启用。

#### ChatRequest（发往 Trae 的请求体）

源自 `chatBody`（`index.mjs:1708`）：

```ts
type TraeChatBody = {
  messages: Array<{ role: string; content: Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> }>;
  function: string;                // chat_v3 / solo_agent / ...
  config_name: string;
  model: string;
  model_name?: string;             // __dev 名
  stream: true;                    // Trae 恒为 SSE
  request_id: string;              // UUID
  session_id: string;              // 会话键，影响计费归属
  reasoning_effort?: string;
  max_tokens?: number;             // 受条目 max_tokens 上限约束
  user_message_context?: { model_info: { prompt_max_tokens: number } };
  config_source?: number;          // 企业模型
  is_custom_model?: boolean;
  provider?: string;
  enterprise_custom_hyper_params?: { max_tokens?: number; prompt_max_tokens?: number; multimodal?: boolean };
  temperature?: number;
  tools?: unknown[];
  tool_choice?: string;
  parallel_tool_calls?: boolean;
};
```

#### PoolSnapshot / AccountView

```ts
type AccountView = {
  id: string; realm: "trae-cn" | "trae-global";
  uid: string; name: string; plan: string | null;
  status: "active" | "cooling" | "expired" | "disabled" | "error";
  weight: number; enterprise: boolean;
  expiresAt: number; cooldownUntil: number | null;
  lastError: { code: string; message: string; at: number } | null;
  credits: { limit: number; used: number; unlimited: boolean; until: number } | null;
  models: number;
};
```

### 4.4 与现有代码的映射

| 本系统能力 | 现有实现位置 | 复用方式 |
|---|---|---|
| 站点表 | `index.mjs:29–400` `SITES` | 抽为 `protocol/sites.mjs`，值不改 |
| 凭据序列化 | `index.mjs:585` `toAuth` / `610` `fromAuth` | 逐字迁移 |
| Token 交换 | `index.mjs:690` `exchange` / `733` `proofOf` | 逐字迁移 |
| 续期 | `index.mjs:807` `renewal` | 迁移 + 外层加单飞锁 |
| 浏览器登录 | `index.mjs:882` `browserSignIn` | 改造为"生成 URL + 轮询"，回调改由控制面接收 |
| 请求头 | `index.mjs:967` `ideHeaders` / `1008` `ugHeaders` | 逐字迁移 |
| 消息翻译 | `index.mjs:1306` `traeMessages` | 逐字迁移 |
| 请求体 | `index.mjs:1708` `chatBody` | 逐字迁移 |
| SSE 解析 | `index.mjs:2069` 起 | 逐字迁移 |
| 工具调用修复 | `index.mjs:2701–3960` | 逐字迁移，**不改逻辑** |
| 模型清单 | `index.mjs:4002` `chatModel` / `:4033` `maxModel` / `:4001` `twinId` | 迁移 + 池级聚合 |
| 推理档位 | `index.mjs:4171` `levelsOf` / `:4201` `effortOf` | 逐字迁移 |
| 用量 | `index.mjs:4218` `credits` / `:4296` `seatPoolOf` / `:4323` `seatSpentOf` / `:4397` `tokenSeatOf` | 逐字迁移 |
| 签到 | `index.mjs` `auth.checkin` | 迁移 + 调度 |
| 上游适配 | `server/services/wb2api.py` | 换实现，保留方法签名 |
| 重载 | `server/services/reload.py` | 原样复用 |
| 网关 | `server/routers/gateway.py` | 原样复用，改转发目标 |

---

## 5. 主要业务流程

### 5.1 登录纳管

```
用户        面板(W)         控制面(C)              引擎(E)             Trae
 │  点"添加"  │                │                     │                  │
 ├───────────▶│ POST /login/start                    │                  │
 │            ├───────────────▶│ POST /internal/login/start            │
 │            │                ├────────────────────▶│ newDevice()      │
 │            │                │                     │ 生成 device/machine
 │            │                │◀── {sid, url} ──────┤                  │
 │            │◀── {sid, url} ─┤                     │                  │
 │  打开 URL  ├──────────────────────────────────────────────────────────▶│
 │  授权      │                │                     │                  │
 │            │                │  浏览器 302 → /api/oauth/trae/callback  │
 │            │                │◀────────────────────────────────────────┤
 │            │                │  {userJwt, refreshToken, state}         │
 │            │                ├────────────────────▶│ signedIn()       │
 │            │                │                     ├─────────────────▶│ 校验/换 token
 │            │                │                     │◀── account ──────┤
 │            │                │                     │ toAuth() → 加密落盘
 │            │                │◀── {status:success,account}             │
 │ 轮询 2s    ├───────────────▶│ GET /login/{sid}    │                  │
 │            │◀── success ────┤                     │ 建池 + 拉模型清单  │
 │            │                │ reload()（合并窗口） │                  │
```

**要点**

- `SIGN_IN_TIMEOUT = 10 min`（`index.mjs:466`），超时后 `status = expired`，需重新发起；
- 回调参数是 `userJwt` + `refreshToken`，**不是授权码**，无 PKCE；
- 企业入口使用 `console.enterprise.trae.cn/authorization`，回调额外带 `userInfo` / `host`；
- 登录成功后必须**立即**拉一次模型清单，否则首个请求会同步等待（增加首字延迟）。

### 5.2 推理请求（含失败转移）

```
客户端 → C: /v1/chat/completions
  C: 校验 Key → IP 规则 → 模型别名 → 转发 E
  E: pick(model, session)
     ├─ 无可用账号 → 429 { code: "pool_exhausted" }
     └─ 有 → fresh(account)  ← 到期则单飞续期
           ├─ 续期失败(Expired) → 摘除该号 → 换下一个（最多 N=3 次）
           └─ 成功 → chatBody() → POST llm_utils_chat
                 ├─ 401/1001 → 标记 expired → 换号重试
                 ├─ 4008/1005 → 标记"该模型不可用" → 换号重试
                 ├─ 4245 → 企业号降级到消费网关 → 重试一次
                 ├─ 429 → 冷却(cooldown) → 换号重试
                 └─ 200 → parts(sse) → openai() → 流式回传
  C: 结束后异步写 request_logs + usage_hourly（不阻塞响应）
```

**重试上限**：`MAX_ATTEMPTS = 3`，且同一账号不重复尝试；全池失败时返回最后一次的真实错误，而非笼统 500。

**流式已开始后的失败**：HTTP 状态码已发出，无法更改。此时向流内写入：

```
data: {"error":{"message":"upstream aborted","type":"upstream_error"}}\n\n
data: [DONE]\n\n
```

并在日志中标记 `truncated=true`。

### 5.3 续期（单飞）

```
fresh(account):
  if (expires - now > LEAD_MS) return { access, renewed: false }   // LEAD_MS = 10 min
  key = account.id
  if (inflight.has(key)) return inflight.get(key)                  // 等待同一 Promise
  p = doRenew(account)
  inflight.set(key, p)
  try { return await p } finally { inflight.delete(key) }

doRenew:
  POST {authHost}/trae/api/v3/oauth/ExchangeToken
       body 含 P-256 DeviceProof（proofOf 生成）
  ├─ 200 → 更新 access/expires → 加密落盘 → 返回 renewed: true
  ├─ refresh 被拒 → 依次等待 SETTLE_MS [250,500,750] 后重读存储
  │                若存储中的 token 已变（另一进程刷过）→ 采用新值，不登出
  │                否则 → 标记 expired
  └─ 网络错误 → 保留原状态，返回临时错误（不标记 expired）
```

> `SETTLE_MS` 的存在原因见 `index.mjs` 注释（plugins#1909）：两个进程同时消费同一 refresh token 时，Trae 只认其中一个；后到者应读取胜出者写入的新 token，而不是误判为登出。

### 5.4 模型清单（缓存与失效）

```
readList(account):
  rec = readAt.get(account.id)
  if (!rec)                  → runRead()            // 首次
  else if (rec.p)            → await rec.p          // 合并进行中的读
  else if (now - rec.at >= REREAD_MS) → runRead()   // 5 min 过期
  else if (strict && rec.expired)     → runRead()   // 严格模式重读
  else                       → rec                  // 用缓存

runRead 失败时：
  - 保留 lastGood（上次成功的清单）
  - 标记 failed，供 UI 显示"数据可能过期"
  - 不将清单置空（避免模型"消失"）
```

**池级聚合**：`/v1/models` 返回"至少一个活跃账号可用"的并集；每个模型的 `accounts` 字段表示可用账号数，供选号参考。

### 5.5 用量与签到

**用量**按 realm 与账号类型分流（与 `index.mjs` 一致）：

| 账号类型 | 数据源 | 单位 | 窗口 |
|---|---|---|---|
| CN 个人 | `api.trae.cn/trae/api/v2/pay/ide_user_ent_usage` | credits | Credits |
| CN 企业（金额） | `console.enterprise.trae.cn/.../get_personal_quota` + `get_user_model_usage` | 元 | Seat Usage |
| CN 企业（Token） | 同上，`ProductType ∈ {210,220,230,310}` | tokens（×1e4） | Seat Usage |
| Global | 对应 region 的 usage 页 | $ | Credits |

**关键边界**：`seatSpentOf` 在"读取失败"与"多席位无法区分"时返回 `null`，UI 必须显示 `? / ¥total` 而不是 `0 / ¥total`。

**签到**：仅 CN。每日首次执行时先读 `status`，`checked_in=false` 才 `claim`；结果映射：

| 返回 | 含义 | 后续动作 |
|---|---|---|
| `claimed` | 本次签到成功 | 记录积分 |
| `done` | 今日已签 | 不重复 |
| `inactive` | 页面未开放 | 今日不再尝试 |
| `ineligible` | 9074/9095 | 今日不再尝试；9074 记入设备冲突统计 |
| `failed` | 网络/登录问题 | 当日稍后重试，最多 3 次 |

### 5.6 重载

触发场景：账号增删改、配置变更、手动点击。

```
reload():
  若已有 worker 在跑 → 置 pending，直接返回
  合并窗口 0.8s 内的多次请求合并为一次
  执行：POST /internal/reload → 引擎重读凭据、重建池、清缓存
  状态机：idle → running → ok/failed，写 last_at / last_message
  读侧自愈：pending=true 但 worker 已死 → 自动复位（避免前端永久转圈）
```

---

## 6. 异常处理与边界情况

### 6.1 错误分类与码表

| Trae 码 | 判定来源 | 含义 | 引擎动作 | 对客户端 |
|---|---|---|---|---|
| `1001` / `401` | `CN_LAPSED`（`index.mjs:671`） | 登录失效 | 标记 expired，换号 | 全池失效才 401 |
| `4008` / `1005` | `CN_QUOTA`（`index.mjs:674`） | 额度不足 / 套餐不含该模型 | 冷却或标记模型不可用 | 429 或 403 |
| `4245` | `consoleRefuses` | 企业 console 不收 chat | 置 `consoleChat=false` 并落盘，降级消费网关 | 重试成功后无感 |
| `9074` | 签到 | 设备不被接受 | 记录设备冲突 | 任务标记 ineligible |
| `9095` | 签到 | 今日已签 | 视为 done | — |
| `4001` / `4023` / `4222` | 企业 | 参数/配置/预置模型被拒 | 不重试 | 502 + 诊断信息 |
| HTTP 429 | 上游限流 | 频率超限 | 冷却 60 s 起（指数退避，上限 15 min） | 换号重试 |
| HTTP 5xx | 上游故障 | 服务异常 | 重试 1 次后换号 | 502 |
| 网络超时 | 本地 | 连接/读取超时 | 重试 1 次 | 504 |

### 6.2 重试与降级策略

| 场景 | 策略 | 上限 |
|---|---|---|
| 单次请求换号 | 同账号不重复；每次换号重新 pick（排除已试） | 3 次 |
| 续期失败 | 不立即判死，先读存储确认是否他进程已刷新 | 1 次 |
| 模型清单读取失败 | 用 `lastGood`，标记过期 | 持续 |
| 用量读取失败 | 返回 `null` 字段，UI 显示未知 | 不重试 |
| 签到失败 | 当日重试，间隔 ≥ 30 min | 3 次 |
| 引擎不可达 | 控制面熔断 30 s，期间返回 503 + `Retry-After` | — |

### 6.3 边界情况清单

| # | 场景 | 预期行为 | 实现位置 |
|---|---|---|---|
| B1 | 池为空 | `/v1/*` 返回 503 `pool_empty`；面板引导添加账号 | E1 / W1 |
| B2 | 全部账号冷却 | 429 + `Retry-After: <最早恢复秒数>` | E1 |
| B3 | 请求的模型无任何账号可用 | 404 `model_not_found`，并列出可用模型 | E1 |
| B4 | 模型在 A 号不可用、B 号可用 | 自动转移到 B，不报错 | E1 + 6.1 |
| B5 | 流式已开始后上游断开 | 流内 error 事件 + `[DONE]`，日志 `truncated` | E4 |
| B6 | 客户端中途断开 | `AbortSignal` 向上游传播，释放连接与并发额度 | E4 / C3 |
| B7 | 同一账号并发续期 | 单飞，只有 1 次 ExchangeToken | E2 |
| B8 | refresh 被另一进程消费 | SETTLE 重读后采用新 token，不登出 | E2 |
| B9 | JWT 因时钟偏移提前失效 | 请求返回 401 → 强制续期一次 → 再失败才摘除 | E2 |
| B10 | 企业号 4245 后重启进程 | `consoleChat=false` 已落盘，不再试探 console | E2 + AuthRecord |
| B11 | 签到跨天（时区） | 以 `Asia/Shanghai` 计算自然日 | C6 |
| B12 | 多账号共用同一设备号 | 启动自检告警；签到 9095 时提示设备冲突 | E7 |
| B13 | 凭据文件被并发改写 | 文件锁 + 原子替换（写临时文件 + rename） | E2 |
| B14 | 加密密钥丢失 | 启动失败并给出明确指引，不静默重建（否则全部账号失效） | E2 |
| B15 | 磁盘写满 | 落盘失败 → 内存态继续服务 + 告警；不返回 500 给客户端 | E2 |
| B16 | 模型清单返回空 | 视为失败，保留 `lastGood`，不把模型清空 | E6 |
| B17 | `max_tokens` 超过条目上限 | 取 `min(请求值, 条目上限)` | E3 |
| B18 | 企业模型单轮被截断在 2000 | `continued()` 续写，最多 `CUT_ROUNDS=16` 轮 | E5 |
| B19 | 工具调用参数不是合法 JSON | 走 `looseJSON`/`repairJSON` 修复；仍失败则降级为文本 | E5 |
| B20 | 客户端传 `stream=false` | 引擎仍以 SSE 请求上游，聚合后一次性返回 | E4 |
| B21 | 面板与引擎版本不一致 | 握手时校验 `schemaVersion`，不匹配则拒绝启动并提示升级 | C1 |
| B22 | 时间回拨导致 `expires` 异常 | 以服务端时间为准，偏差 > 5 min 告警 | E2 |

### 6.4 状态诚实原则

前端每个数据区块必须能区分：

| 状态 | 渲染 |
|---|---|
| `loading` | 骨架屏，不显示 0 |
| `ok` | 正常值 |
| `empty` | 空态文案 + 引导动作 |
| `failed` | 错误条 + 重试按钮，**保留上次成功值并标注"可能过期"** |

禁止写法：`{data?.length || 0}`、`{credits ?? 0}`、`{error && null}`。

---

## 7. 测试与验收方案

### 7.1 测试分层

| 层 | 范围 | 工具 | 目标覆盖率 | 运行时机 |
|---|---|---|---|---|
| 单元 | 选号、冷却、额度、错误分类、模型派生、工具解析 | `node:test`（引擎）/ `pytest`（控制面）/ `node:test`（前端纯函数） | 引擎 ≥ 70%，前端 lib ≥ 80% | 每次提交 |
| 协议回归 | 登录、续期、请求体、SSE、工具调用、用量 | 假 Trae 服务器 | 关键路径 100% | 每次提交 |
| 集成 | 控制面 ↔ 引擎契约 | `pytest` + 假引擎 | 全接口 | 每次提交 |
| 端到端 | 面板操作 → 网关调用 | Playwright | 主流程 5 条 | 每日 |
| 真实环境 | 真实账号冒烟 | 手工脚本 | 见 §7.4 | 发版前 |

### 7.2 协议回归（关键设计）

现有 `packages/trae` 的测试基建可直接借鉴，但**需做一处适配**：

> 原测试使用 `bun:test` + `Bun.serve`（`fake.mjs:18`），而引擎运行在 Node。两种处理方式：
> - **方式 1（推荐）**：测试仍在 Bun 下运行，仅作为 devDependency；运行时不依赖 Bun。CI 需装 Bun。
> - **方式 2**：将 `fake.mjs` 改写为 `node:http` + `node:test`，与运行时统一。
>
> 选择方式 1 的理由：31 个测试文件、367 个用例无需改动，迁移成本为 0；Bun 仅存在于 CI 与本地测试环境，不进入交付物。若团队拒绝引入 Bun，则采用方式 2，预估 2 人日。

**断网守卫**（`nonet.mjs` 的核心思路，必须保留）：

```js
// 任何测试都不得触达真实 Trae：fetch / http2 只允许 loopback
const local = loopbackURL
const realFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  if (!local(u)) throw new Error("a test asked " + u + " with no fake in place")
  return realFetch(input, init)
}
http2.connect = (origin, ...rest) => {
  if (!local(String(origin))) throw new Error("a test connected to " + origin)
  return connect(origin, ...rest)
}
// 会话盐也重定向到临时目录，避免污染本机
process.env.MAGPIE_TRAE_SESSION_SALT = join(mkdtempSync(join(tmpdir(), "trae-test-salt-")), "trae-session-salt")
```

这条守卫的价值：**防止测试把真实 token 发到生产域名**。任何新增测试文件必须在首行 `import "./nonet.mjs"`。

### 7.3 关键用例清单

| 编号 | 用例 | 断言 |
|---|---|---|
| T-01 | 登录回调缺少 `userJwt` | 返回 failed，不落盘 |
| T-02 | 登录超时 10 min | 状态置 expired，释放端口 |
| T-03 | 续期单飞（10 并发） | 上游只收到 1 次 ExchangeToken |
| T-04 | refresh 被并发消费 | 采用存储中新值，账号仍 active |
| T-05 | 401 换号重试 | 客户端最终 200，日志记录 2 次尝试 |
| T-06 | 全池 429 | 客户端 429，`Retry-After` 为最早恢复时间 |
| T-07 | 工具调用方言（GLM/Kimi/XML/DSML） | 均能解析为 `tool_calls` |
| T-08 | 企业模型 2000 截断 | 自动续写至完整，轮数 ≤ 16 |
| T-09 | 模型清单读取失败 | 返回 lastGood，标记 `failed` |
| T-10 | 用量多席位无法区分 | 返回 `null`，UI 显示 `?` |
| T-11 | 签到 9095 | `done`，不重复 claim |
| T-12 | 客户端中途断开 | 上游请求被 abort，并发计数归零 |
| T-13 | 面板与引擎 schemaVersion 不匹配 | 启动失败并提示 |
| T-14 | 加密密钥错误 | 启动失败，不覆盖原文件 |
| T-15 | 密钥越权访问模型 | 403，日志记录 `denied` 原因 |

### 7.4 验收标准

**P0 门槛（不满足不予发布）**

1. 真实账号完成：登录 → 模型清单 → 一轮含工具调用的对话 → 用量读取，4 步全通；
2. 3 账号并发 20 请求，无 401 泄漏、无串号（响应内容与账号无交叉）；
3. 流式长回复（> 4,000 token）不截断；
4. 客户端中断后 5 s 内上游连接释放；
5. 凭据文件中无明文 token（`grep` 校验）；
6. 面板所有数据区块四态齐全（人工走查清单）。

**P1 门槛**

7. 用量数值与 Trae 官方页面一致（credits 完全一致；金额误差 ≤ 1%）；
8. 签到连续 3 天成功率 100%（单账号）；
9. 审计日志可按密钥、账号、时间三维检索，字段完整率 100%；
10. 连续运行 72 h 无内存增长（增长 ≤ 5%）。

### 7.5 CI 流水线

```
lint → typecheck → unit(engine) → unit(server) → unit(web)
     → protocol-regression（Bun）→ contract-test（假引擎）
     → build（web 静态导出 + 镜像）→ e2e（Playwright）
     → 依赖规则检查（L1 不得引用 L3；L3 不得引用 DB）
```

依赖检查脚本示例：

```bash
# 前端不得出现 Trae 端点
! grep -rE "trae\.(cn|ai)|mchost\.guru" web/ --include=*.ts --include=*.tsx
# 引擎不得引用控制面数据库
! grep -rE "sqlite|psycopg" engine/src/
```

---

## 8. 部署配置

### 8.1 运行环境

| 组件 | 要求 | 说明 |
|---|---|---|
| Node | ≥ 20 LTS | 需 `fetch`、`AbortSignal`、`node:crypto` P-256 |
| Python | ≥ 3.11 | 控制面 |
| SQLite | ≥ 3.35 | 需 `RETURNING`、JSON1 |
| 内存 | ≥ 1 GB | 100 账号规模建议 2 GB |
| 网络 | 可访问 Trae 域名 | 企业部署需放行 `console.enterprise.*` |

### 8.2 目录布局

```
/opt/trae-manager/
├── engine/                 Node 引擎代码
├── server/                 控制面代码
├── web/                    Next 静态导出产物（out/）
├── data/
│   ├── trae.db             SQLite
│   ├── creds/              加密凭据（每账号一文件）
│   ├── backups/            自动备份
│   └── logs/               应用日志
└── config/
    ├── config.json         控制面配置
    └── engine.json         引擎配置（可选，环境变量优先）
```

### 8.3 环境变量

**引擎**

| 变量 | 默认 | 说明 |
|---|---|---|
| `TRAE_ENGINE_PORT` | `8788` | 监听端口（仅 loopback） |
| `TRAE_ENGINE_TOKEN` | 必填 | 控制面调用凭据 |
| `TRAE_DATA_DIR` | `/opt/trae-manager/data` | 数据目录 |
| `TRAE_CRED_KEY` | 必填 | 32 字节 base64，AES-256-GCM 主密钥 |
| `TRAE_CRED_KEY_FILE` | — | 从文件读取主密钥（优先于 `TRAE_CRED_KEY`） |
| `TRAE_DEFAULT_REALM` | `trae-cn` | 默认 realm |
| `TRAE_MAX_ATTEMPTS` | `3` | 单请求换号上限 |
| `TRAE_COOLDOWN_BASE_MS` | `60000` | 冷却基数（指数退避） |
| `TRAE_COOLDOWN_MAX_MS` | `900000` | 冷却上限 |
| `MAGPIE_TRAE_SESSION_SALT` | `~/.config/magpie/trae-session-salt` | 会话 id 派生盐，**必须固定**，否则会话漂移 |
| `MAGPIE_TRAE_DEBUG` | `0` | 打印请求/响应摘要（脱敏），排障用 |

**控制面**

| 变量 | 默认 | 说明 |
|---|---|---|
| `TM_PORT` | `7864` | 面板端口 |
| `TM_ENGINE_URL` | `http://127.0.0.1:8788` | 引擎地址 |
| `TM_ENGINE_TOKEN` | 必填 | 与引擎一致 |
| `TM_ADMIN_PASSWORD_HASH` | 首启生成 | PBKDF2 哈希 |
| `TM_SESSION_SECRET` | 首启生成 | Cookie 签名密钥 |
| `TM_TRUST_PROXY` | `0` | 是否信任 `X-Forwarded-For` |
| `TM_PUBLIC_BASE_URL` | — | OAuth 回调基址，反代场景必填 |

### 8.4 部署形态对比

| 形态 | 适用 | 优点 | 缺点 |
|---|---|---|---|
| **Docker Compose**（推荐） | 服务器 / NAS | 一致性好、升级简单 | 需 Docker |
| systemd | 裸机 Linux | 轻量、无容器开销 | 依赖管理需手工 |
| Windows 安装包 | 个人桌面 | 双击即用 | 双进程托管复杂 |
| 绿色单文件 | 便携 | 无安装 | 体积大，更新需替换 |

**Windows 形态**参考 `workbuddy-manager/windows/launcher`（WinForms，23 文件）：需扩展为托管两个进程——健康检查两个端口、统一日志、退出时按序停止（先控制面后引擎）。

### 8.5 升级与回滚

```
升级：
  1. 备份 data/（SQLite + creds/）
  2. 停止控制面（引擎保持运行，避免中断在途请求）
  3. 替换代码 → 执行 DB 迁移（增量、可重入）
  4. 启动控制面 → 握手校验 schemaVersion
  5. 重启引擎（此时在途请求已排空）

回滚：
  1. 停止两侧
  2. 恢复备份目录
  3. 回退代码
  4. 启动（迁移脚本需支持降级检查：版本高于代码则拒绝启动并提示）
```

---

## 9. 兼容性影响

### 9.1 运行时

| 项 | 影响 | 处理 |
|---|---|---|
| Node 版本 | `index.mjs` 依赖 `fetch`、`AbortSignal`、`randomUUID` | 声明 `engines.node >= 20` |
| Bun 依赖 | 测试用 `bun:test` / `Bun.serve` | 仅 devDependency；运行时不引入 |
| ESM | 全部 `.mjs`，无 CJS | 引擎 `"type": "module"` |
| Python | 控制面要求 3.11+（`workbuddy-manager` 既有约束） | 镜像固定 3.12 |
| SQLite | 迁移脚本使用 `ALTER TABLE`，需 3.35+ | 启动时校验版本 |

### 9.2 Trae 侧兼容

| 维度 | 差异 | 处理 |
|---|---|---|
| realm | CN / Global 的 hosts、模型、货币、签到能力不同 | `SITES` 表驱动，禁止硬编码分支 |
| Global 区域 | SG（`coresg-normal`）/ US（`coreva-normal`），由 `AIRegion` 决定 | 从登录结果读取，随凭据保存 |
| 企业账号 | 三种计费（credits / 金额席位 / Token 席位）、可能 4245 | 按 §5.5 分流；4245 粘性落盘 |
| 客户端版本 | `SITES` 中硬编码 `ideVersion` / `clientVersion` | 外置为配置，升级只改配置 |
| 模型清单 | 不同 function 的清单不同，同名模型可能重复 | `chatModel` 过滤 + `twinId` 区分 |

### 9.3 上游代码同步

`packages/trae` 变更频率约每日一次。建立同步机制：

```
每周（或发版前）：
  1. git log --oneline <last>..origin/main -- packages/trae
  2. 逐条判断影响：sites / auth / chat / stream / tools / models / usage
  3. 仅当触及 protocol/* 时执行移植，并跑全量协议回归
  4. 记录移植日志（docs/upstream-sync.md）：commit、影响、处理方式
```

**禁止**直接 `git merge` 上游仓库（目录结构与宿主契约已变），必须人工移植。

### 9.4 面板兼容

| 项 | 影响 | 处理 |
|---|---|---|
| Next 静态导出 | 不能使用动态 SSR、Server Actions | 全部页面为客户端组件；数据经 REST 获取 |
| 路由前缀 | 反代子路径部署 | 沿用 `base-path.ts` 的 `BASE_PATH` |
| DB 迁移 | 从 `workbuddy` 表结构裁剪 | 保留增量迁移框架，禁止修改已发布迁移 |
| i18n | 5 语言裁剪为 2 | 保留 key 结构，删除多余 locale 文件 |

### 9.5 客户端兼容

| 客户端 | 兼容性 | 说明 |
|---|---|---|
| OpenAI 官方 SDK（Python/Node） | ✅ | `base_url` 指向 `/v1` |
| LangChain / LlamaIndex | ✅ | 标准 chat completions |
| Cherry Studio / ChatBox 等 | ✅ | 需支持自定义 base URL |
| Anthropic 协议 | ⚠️ 可选 | 需额外 `/v1/messages` 适配层（`workbuddy-manager` 有 `anthropic.py` 可借鉴），本期不做 |
| `/v1/embeddings` | ❌ | 明确返回 501 |

---

## 10. 潜在风险

| # | 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|---|
| R1 | **合规/ToS**：账号池对外提供接口可能违反 Trae 协议 | 高 | 封号、法律 | 严格限定 S1/S2 边界（§1.1）；不实现对外售卖功能 |
| R2 | 协议变更导致登录/推理失效 | 高（按月） | 服务中断 | 站点表外置 + 上游巡检 + 快速回滚 |
| R3 | 凭据泄漏（refresh token + 私钥） | 中 | 账号被完全接管 | 加密存储、日志脱敏、仅 loopback、最小权限 |
| R4 | 并发续期导致掉登录 | 中 | 账号需重登 | 全局单飞 + SETTLE 兜底 |
| R5 | 设备号冲突导致签到失败 | 中 | 额度损失 | 按账号隔离设备；启动自检 |
| R6 | 流式透传引入缓冲，首字延迟劣化 | 中 | 体验下降 | 禁用缓冲、压测首字 P95 |
| R7 | 双运行时部署失败率高 | 中 | 用户装不上 | 单文件打包 + 启动器健康检查 + 一键诊断 |
| R8 | 上游高频变更导致维护成本超预期 | 高 | 人力 | 预留 0.3–0.5 人长期投入 |
| R9 | SQLite 在并发写入下锁等待 | 低 | 日志写入延迟 | WAL 模式 + 异步批量写 |
| R10 | 加密主密钥丢失 | 低 | 全部账号需重登 | 启动检测 + 明确指引 + 备份提醒 |

**风险处置原则**：R1 为**一票否决项**，须在产品立项时书面确认边界；R2/R8 为持续性成本，须纳入排期；其余为工程问题，按上表缓解。

---

## 11. 实施步骤

### 11.1 里程碑

| 阶段 | 周期 | 交付物 | DoD |
|---|---|---|---|
| M0 验证 | 1 周 | 验证报告 + 可行性结论 | §7.4 P0 第 1 条通过；合规边界书面确认 |
| M1 引擎骨架 | 2 周 | 引擎可登录、可单账号对话 | 协议回归全绿；单账号端到端可用 |
| M2 池化与网关 | 2 周 | 多账号调度 + `/v1` 完整 | 3 账号并发无串号；换号重试正确 |
| M3 控制面 | 2 周 | 面板可纳管、可看状态 | 账号页 CRUD + 登录轮询可用 |
| M4 完整功能 | 2 周 | 密钥、审计、任务、模型中心 | §7.4 P1 前 3 条通过 |
| M5 交付 | 1 周 | 部署包、文档、运维手册 | 三种部署形态各跑通一次 |

### 11.2 任务分解（M1–M2）

| 任务 | 产出 | 依赖 | 估时 |
|---|---|---|---|
| vendor 协议层并拆分模块 | `protocol/*` | — | 2 d |
| 凭据加密存储 + 文件锁 | `credentials/store` | — | 2 d |
| 单飞续期 | `credentials/refresh` | store | 1.5 d |
| 登录流程改造（URL + 轮询） | `protocol/login` + `/internal/login/*` | store | 2 d |
| 选号算法 + 冷却 | `pool/*` | — | 2 d |
| OpenAI 网关 | `http/openai` | pool, protocol | 3 d |
| 失败分类与重试 | `http/errors` | 上述 | 1.5 d |
| 模型目录聚合 | `protocol/models` + `/internal/models` | protocol | 2 d |
| 用量与签到接口 | `/internal/accounts/{id}/usage` 与 `/checkin` | protocol | 2 d |
| 协议回归测试 | `test/*` | 全部 | 3 d |

### 11.3 开发约定

1. `protocol/*` 中的函数**保持原样**（含注释与命名），仅在文件头注明来源与版本，便于上游 diff；
2. 所有对外暴露的函数必须有 JSDoc 类型注释；
3. 新增逻辑不得写入 `protocol/*`，一律放在 `pool/` `credentials/` `http/`；
4. 每个 PR 必须包含对应测试；协议相关改动必须附"上游对应 commit"；
5. 提交信息格式：`<scope>: <summary>`，scope ∈ `engine|server|web|deploy|docs`。

---

## 附录 A：关键常量（与源码一致）

| 常量 | 值 | 位置 | 含义 |
|---|---|---|---|
| `LEAD_MS` | 10 min | `index.mjs:468` | 到期前多久开始续期 |
| `SIGN_IN_TIMEOUT` | 10 min | `index.mjs:466` | 登录会话超时 |
| `REREAD_MS` | 5 min | `index.mjs:476` | 模型清单/套餐缓存时长 |
| `PLAN_REFUSED_MS` | 6 h | `index.mjs:479` | 套餐不含某模型的记忆时长 |
| `TRAE_CUT` | 2000 | `index.mjs:3365` | 企业模型单轮截断阈值 |
| `CUT_ROUNDS` | 16 | `index.mjs:3428` | 截断续写最大轮数 |
| `BILLING_WAIT` | `{stream:400, body:2500}` | `index.mjs:2153` | 结算读取等待 |
| `SETTLE_MS` | `[250,500,750]` | `index.mjs:5602` | refresh 冲突兜底等待 |
| `PAYGO_UNLIMITED` | `1e9` | `index.mjs:4288` | 按量付费"无上限"哨兵 |
| `CN_LAPSED` | `[1001,"1001",401,"401"]` | `index.mjs:671` | 登录失效码 |
| `CN_QUOTA` | `[4008,"4008",1005,"1005"]` | `index.mjs:674` | 额度/套餐码 |
| `TOKEN_PRODUCTS` | `{210,220,230,310}` | `index.mjs` | Token 计费的企业产品类型 |

## 附录 B：源码索引

| 主题 | 位置 |
|---|---|
| 站点表 | `packages/trae/index.mjs:29–400` |
| `toAuth` / `fromAuth` | `:585` / `:610` |
| `exchange` / `proofOf` / `renewal` | `:690` / `:733` / `:807` |
| `browserSignIn` | `:882` |
| `ideHeaders` / `ugHeaders` | `:967` / `:1008` |
| `clientStoragePaths` / `clientDecode` | `:1116` / `:1232` |
| `traeMessages` | `:1306` |
| `chatBody` | `:1708` |
| `directOf` / `directBody` | `:1820` / `:1849` |
| SSE 与工具调用 | `:2069–3960` |
| `chatModel` / `twinId` / `maxModel` | `:4002` / `:4001` / `:4033` |
| `levelsOf` / `effortOf` | `:4171` / `:4201` |
| `credits` / `seatPoolOf` / `seatSpentOf` / `tokenSeatOf` | `:4218` / `:4296` / `:4323` / `:4397` |
| `makePlugin`（hook 契约） | `:4436` |
| 测试脚手架 | `packages/trae/fake.mjs` |
| 断网守卫 | `packages/trae/nonet.mjs` |
| 上游适配器 | `workbuddy-manager/server/services/wb2api.py` |
| 重载编排 | `workbuddy-manager/server/services/reload.py` |
| 网关 | `workbuddy-manager/server/routers/gateway.py` |
| 表结构 | `workbuddy-manager/server/db.py:100–557` |

## 附录 C：待决事项

| # | 事项 | 建议 | 决策人 |
|---|---|---|---|
| D1 | 产品边界（S1/S2/S3） | 定为 S1，保留 S2 配置开关 | 项目负责人 |
| D2 | 测试运行器（Bun vs Node） | 方式 1（保留 Bun 仅测试） | 技术负责人 |
| D3 | 前端构建（静态导出 vs SSR） | 静态导出，便于单进程部署 | 前端负责人 |
| D4 | 是否支持 Anthropic 协议 | 本期不做，预留路由 | 产品 |
| D5 | 企业版能力是否纳入首版 | 纳入读取，不做写入 | 产品 |
