---
description: "专属桌面配置中的 MyArtHub 官方模型路由与对话生图。"
kind: "package-bundle"
---

# @myarthub/desktop-plugin

[English](README.md) | 中文

## 概述

MyArtHub 专属客户端预装本包，提供官方模型选择、对话生图、视频画布导航及账号操作。用户保留个人供应商和已有对话选择。原生客户端负责绑定 Session 的请求和费用确认，单独运行 DSH 无法提供该授权。

## 目录

- [使用本包](#use-this-package)
- [实现说明](#understand-the-implementation)
- [进一步阅读](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与待完善事项](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## 使用本包

桌面发行初始化保留配置并挂载模型适配及默认模型条目。本包的 bundle patch 为空，单独安装 bundle 不会配置独立运行环境。使用[桌面发行](../../../apps/myarthub-desktop/README.zh.md)提供受保护的原生连接。

<a id="understand-the-implementation"></a>
## 实现说明

<details>
<summary>实现内部说明</summary>

原生发行负责凭证、任务记录和内嵌页面，宿主负责受限模型适配及生图工具。客户端部分使用已有侧栏、中央面板和工具扩展位置，并应用可移除配色层。本地工具和对话执行仍由 DSH 原有服务提供。

</details>

<a id="further-exploration"></a>
## 进一步阅读

[发行源码](../../../apps/myarthub-desktop/src/plugin.mjs)定义工具行为，[客户端扩展](../../../apps/myarthub-desktop/src/client-ui.mjs)实现图片卡片及导航。

<a id="model-experience"></a>
## 模型体验

### 官方模型与生图工具

#### 模型看到的内容

适配器保留受支持的请求历史、工具、思考及多模态字段。`myarthub_generate_image` 工具说明单张生成、原生授权及原任务恢复，schema 接受提示词及可选尺寸、质量。工具以 JSON 返回任务标识、状态、耗时和所属图片元数据，不返回桌面凭证或供应商 Key。

#### Token 影响

工具定义增加输入 token。完成的工具元数据仅通过原有工具结果记录进入后续请求，配色和导航变化不增加模型输入。

#### KV Cache 影响

已有记录前缀保持不变，新工具结果追加上下文。用户切换模型使用对应模型的缓存，替换配置时保留当前请求的适配快照。

## 已知限制与待完善事项

<a id="known-limitations-and-deferred-work"></a>

- 本包需要专属原生连接。历史图片恢复依赖完整的账号所属操作记录及仍保留的服务端素材。真实付费供应商和 macOS 验收与本地模拟验证分开进行。

### 开发备注

无。
