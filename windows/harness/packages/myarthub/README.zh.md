---
description: "MyArtHub 桌面集成包，提供官方模型、会话图片及客户端导航。"
kind: "package-group"
---

# myarthub/ — 桌面集成

[English](README.md) | 中文

## 概述

本组将专用 MyArtHub 桌面客户端连接到官方模型、会话图片生成及客户端导航。client 包承载桌面 bundle。其使用的模型、工具及会话 API 由共享 DSH 包负责。

## 目录

- [包列表](#packages)
- [相关文档](#related-documentation)
- [开发备注](#dev-note)

-----

<a id="packages"></a>
## 包列表

包 README 说明桌面环境要求及用户可见的行为。

| 包 | 职责 |
|---|---|
| [`client`](client/README.zh.md) | 官方模型选择、会话图片生成及桌面 UI 扩展 |

<a id="related-documentation"></a>
## 相关文档

- [桌面发行版](../../apps/myarthub-desktop/README.zh.md) — 原生应用及组装。
- [LLM 流式处理](../../docs/subsystems/llm-streaming.zh.md) — 共享模型请求及适配器 API。
- [工具](../../docs/subsystems/tools.zh.md) — 作用域注册及工具执行。
- [会话](../../docs/subsystems/conversation.zh.md) — 会话及客户端扩展 API。

<a id="dev-note"></a>
## 开发备注

无。
