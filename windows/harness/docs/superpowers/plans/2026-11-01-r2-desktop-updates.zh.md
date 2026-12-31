# MyArtHub R2 桌面更新实施计划

[English](2026-11-01-r2-desktop-updates.md) | 中文

> **面向代理工作者：** 必需子技能：使用 superpowers:executing-plans 逐项实施本计划。步骤以复选框（`- [ ]`）跟踪。

**目标：** 交付以 R2 分发的应用内更新，并为 0.1.10 提供 Gitee 过渡通道。

**架构：** 保留已固定的 updater 和安装器。新安装包使用 R2 generic feed；该更新源与旧 Gitee 更新源提供相同的绝对 URL 元数据。

**技术栈：** Electron 44.7.0、electron-updater 6.8.9、electron-builder 26.17.0、Node 24.21.0、pnpm 11.28.5、R2 和 Gitee。

**规格：** [已批准设计](../specs/2026-11-01-r2-desktop-updates-design.zh.md)。

## 全局约束

- 产品版本为 0.1.11；内核及完整现有源码补丁链保持固定。
- 生产构建输入必须是干净、已发布且合并的 `origin/main`。
- 保留账号和 profile 数据，分别确认下载与重启，并让任务正常收尾后停止。
- 在切换可变更新清单之前，先上传不可变产物并通过匿名下载核验哈希。
- Git 不包含凭据，不安装到宿主用户环境，不调用付费模型，不修改后端。

## 审查重点

- 旧客户端必须能解析绝对 R2 URL，不能将其重新拼接到 Gitee。
- 版本、路径、文件名、scheme 或 origin 不匹配时，必须拒绝生成元数据。
- 安装版 updater 配置和打包摘要均使用 R2/latest。
- 用户取消、哈希不匹配和资源缺失时，必须阻止安装或清单切换。
- 不完整上传的发布不能通过任一稳定更新源对外可见。

### 任务 1：配置并说明 R2 发布

**文件：** `apps/myarthub-desktop/src/client-update-config.mjs`、`package.json`、`scripts/prepare-client-update.mjs`、旧 `scripts/prepare-gitee-update.mjs`、`tests/client-update.test.mjs`、`tests/packaging.test.mjs`、`tests/prepare-official-runtime.test.mjs`、所属 README/UPDATES/PACKAGING 文档和 builder JSDoc。

**接口：** `createClientUpdateManifest({ version, installer, downloadUrl, now })` 返回包含真实大小和 base64 SHA512 的 YAML。保留旧生成器 export 与 CLI（命令行界面）。R2 产物 URL 必须属于该发布版本；继续支持旧 MyArtHub Gitee 发行 URL。

- [ ] 增加 R2 元数据、旧版和新版 generic-provider URL 解析、拒绝 URL，以及 0.1.11 R2 builder 配置的测试；运行聚焦测试并观察预期失败。
- [ ] 实施最小配置、生成器和版本修改，并更新所属文档。
- [ ] 运行聚焦测试、桌面端测试、相关上游 updater/coordinator/schedule/shutdown 测试、change-scope 和必需文档检查。预期：相关行为检查通过；明确报告无关的既有文档失败。
- [ ] 审查完整差异；提交并发布功能分支，快进 main，确认远端 main 等于已审查提交。

### 任务 2：构建并验收已发布源码的安装包

**接口：** 使用已发布 main 的确切提交；产出安装器、blockmap、发布清单、校验和、封存运行时与验收证据。

- [ ] 新建干净的发布检出；按锁文件安装依赖，刷新完整上游差异清单，并运行生产构建和产品构建。预期：已发布源码和文件树保持干净，全部生产构建检查通过。
- [ ] 组合新的固定版本运行时输入与生产依赖闭包，封存后使用官方钩子打包到新输出目录。
- [ ] 验收真实打包 Host 和界面、旧版及新版更新源的元数据解析与经验证下载、独立确认和重启交接，以及完整解包文件一致性。预期：不调用付费模型，不访问用户数据；哈希不匹配或取消均阻止后续操作。
- [ ] 生成一份脱敏发布清单，将源码、文件树、原生文件树、源码锁、运行时和产物哈希绑定，记录未签名状态及安装测试限制。

### 任务 3：发布产物和两个稳定更新清单

**接口：** 仅使用已验收产物。发布 R2 版本目录中的安装器、blockmap、清单、校验和，然后发布 R2 `updates/win-x64/latest.yml` 和 Gitee `updates:win-x64/latest.yml` 过渡清单。

- [ ] 上传不可变产物，匿名下载并核验全部哈希。预期：每个对象与已验收的本地产物完全一致。
- [ ] 使用不缓存元数据切换 R2 清单，再发布相同的 Gitee 过渡清单，不替换 main 历史。若分支已存在，保留其已有内容。
- [ ] 确认两个匿名更新清单可解析、标示 0.1.11，并指向已验证的 R2 安装器。删除临时上传 Worker，并确认其已不存在。
- [ ] 记录最终源码、产物和更新清单验证，报告真实限制和下载 URL。
