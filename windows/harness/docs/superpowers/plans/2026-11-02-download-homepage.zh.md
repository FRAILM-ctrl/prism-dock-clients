# 下载首页实施计划

[English](2026-11-02-download-homepage.md) | 中文

> **面向代理工作者：** 使用 superpowers:executing-plans 实施这一单独限定范围的任务。

**目标：** 让现有下载域名显示最新版本和可用下载按钮。

**架构：** 根路径和 index Worker 页面渲染现有 R2 稳定更新清单。域名通配路由覆盖带查询参数的链接；明确的无脚本排除路由让安装器和更新流量继续直达 R2。

**技术栈：** Worker ESM、已有 YAML 和 esbuild 依赖、node:test、HTML/CSS。

**规格：** ../specs/2026-11-02-download-homepage-design.md

## 全局约束

生产 Worker 构建前先发布源码。保留已有下载、更新清单、桌面载荷和用户数据。Git 不新增凭据。仅使用现有下载 bucket；启用首页通配路由之前，先创建并验证 R2 路由排除项。

## 审查重点

验证清单切换会更新渲染的版本；拒绝缺失清单、错误 YAML、版本不匹配或外部安装器；正确响应 HEAD 和 405；保证 R2 绕过路由保护安装器和更新路径；检查手机布局和实际公开链接，包括查询参数。

## 任务 1：首页与发布

文件：创建 `apps/myarthub-desktop/download-site/worker.mjs`、`wrangler.jsonc`、`build.mjs`；增加 `tests/download-homepage.test.mjs`；更新 `UPDATES.md`。

接口：Worker `fetch(request, {DOWNLOADS})` 读取 `updates/win-x64/latest.yml`；构建输出打包 Worker 和 SHA256 清单到被忽略的目录。

- [ ] 针对真实稳定 YAML fixture（测试前置数据）、版本变化、错误或缺失更新清单、安全安装器 URL、HEAD/请求方法及确切路由编写聚焦测试；在实施前观察失败。
- [ ] 实施首页、路由配置、构建和所属文档；运行测试并检查本地浏览器预览。
- [ ] 获取一次新的完整分支审查，处理重要发现，然后正常发布源码到 Gitee main。
- [ ] 从干净且已发布的 main 构建，部署 Worker 和确切路由，验证已部署 bundle 哈希与公开响应，保留部署证据。
