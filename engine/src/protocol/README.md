# protocol — vendor 自 `packages/trae`（只读区）

## 来源

| 项 | 值 |
|---|---|
| 上游仓库 | `https://github.com/magpie-community/plugins`（目录 `packages/trae`） |
| 版本 | v0.2.65（`package.json` 声明） |
| 上游提交 | `4f57605344c812f104e42cb4e525ad883a22be8f`（2026-12-06 采集） |
| 许可证 | MIT，Copyright (c) 2026 magpie-community contributors（见本目录 `LICENSE`） |
| 落地方式 | 整文件 vendor；仅 `index.mjs` / `fake.mjs` / `nonet.mjs` 增加来源文件头（决策 D-008） |

## 文件

| 文件 | 说明 |
|---|---|
| `index.mjs` | 协议核心（5,375 行）：站点表、OAuth、续期、SSE、工具调用修复、模型、用量、签到。导出 `TraeCNAuthPlugin` / `TraeGlobalAuthPlugin` / `_internal` |
| `fake.mjs` | 假 Trae 服务器（`Bun.serve`），测试专用 |
| `nonet.mjs` | 断网守卫：fetch / http2 只允许回环 |
| `*.test.mjs` | 上游 31 个测试文件（与源码同目录以保持相对导入不变） |
| `LICENSE` | 上游 MIT 许可证原文 |

## 运行

```powershell
cd engine
npm run test:protocol        # 等价于 npx bun test src/protocol
```

当前结果：**31 个文件 / 405 个用例全部通过**（2026-12-06 实测；静态 `test(` 调用 369 处，差额来自循环内动态生成。实现文档 §3.1 记载的 367 为更早版本口径）。

## 硬性规则

1. **禁止修改正文**。包括格式化、重命名、注释修订。上游 diff 是本目录存在的唯一理由。
2. 本地新增能力一律放 `engine/src/pool/`、`engine/src/credentials/`、`engine/src/http/`，通过 `_internal` 导出的函数组合，不写进本目录。
3. 确需拆分模块时只允许增加 **facade 薄封装**（如 `sites.mjs` 重新导出 `_internal.SITES`），不移动原文件（决策 D-008、任务 T-020）。
4. 升级上游必须走 `docs/upstream-sync.md` 的人工移植流程，并跑全量协议回归。

## 已知边界

- 上游文件头自述：协议"未在真实账号上运行过"（worked out from open-source relays）。真实账号四步验证是 M0 的 T-002，尚未执行。
- `fake.mjs` 依赖 `Bun.serve`，因此协议回归只能在 Bun 下跑；引擎运行时零第三方依赖。
