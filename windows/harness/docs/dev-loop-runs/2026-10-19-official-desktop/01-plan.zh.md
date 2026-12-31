# 官方桌面端实施计划

[English](01-plan.md) | 中文

**目标：** 恢复官方桌面端行为，并保留产品自有扩展。

**架构：** 分发适配器启动官方 `runDesktop` 入口。通用钩子选择账号路径和 Session、组合 preload、准备 profile 与服务并处理私有 Host IPC；桌面壳不包含 MyArtHub 业务分支。打包组合上游 builder，不修改依赖模板。

**规格：** [需求](00-requirements.zh.md)。

## 全局约束
不发起付费请求，不批量删除，不安装，不发布，不提交，不推送，不编辑网站。保留现有账号目录，以及图片结果不明时仅查询原记录的恢复机制。

## 任务
- [x] 官方适配器：新增明确的桌面壳入口和带类型的钩子；测试就绪前 Host IPC、未知消息拒绝和过期发送拒绝。负责人：`official_desktop_diff`；文件：`apps/desktop/src/{main,entry,distribution,host-process}.ts`、`tsdown.config.ts`、聚焦测试及 README。
- [x] 产品服务：从 MyArtHub 入口移除工作区和 Host 生命周期；组合官方 preload；准备现有账号 profile，并只迁移能精确识别为旧产品所有的配置。负责人：主代理；文件：`apps/myarthub-desktop/src`、`scripts/build.mjs`、profile/账号/preload 测试、`packages/myarthub/client/cordis.patch.yml`。最终真实窗口交接与完整产品测试通过。
- [x] 打包：组合官方工厂、已验证的运行时描述和产品元数据；明确禁用官方更新并停用私有 NSIS 宏。负责人：`rc2_compatibility`；文件：MyArtHub 打包脚本、配置、测试和上游工厂的有限选项。在品牌适配验收前明确拒绝 NSIS 打包。
- [x] 集成：运行 `node --test apps/myarthub-desktop/tests/*.test.mjs`、聚焦上游测试、`node node_modules/typescript/bin/tsc -b apps/desktop/tsconfig.json`、分发构建和构建检查。使用新的隔离 Electron profile 和本地 fixture（测试前置数据）验证官方载体；不把旧桌面壳的验收结果当作新证据。最终结果：223 项产品测试、207 项桌面壳测试、9 项打包测试、真实界面验证和生产构建通过。
- [x] 维护：更新上游优先的维护说明、双语 README 和源码锁。最终证据、限定范围的验收及发布限制记录在历史 `04-acceptance-report.md` 中（该报告未包含在当前源码检出中）；打包仍需要用户另行指示。

## 共用接口
`runDesktop(distribution?: DesktopDistribution): void` 在不提供适配器时保留普通官方启动行为。适配器提供 `home`、`partition`、`settingsDirectory`、`preload`、`protocol`、`externalIdentity`、profile/Host 准备、同步私有消息认领回调、Host 停止清理，以及 `onWindow(window,{restart(commit):Promise<boolean>})`。官方重启流程确认任务、停止接收新操作并等待干净停止，然后调用 `commit`；取消时不修改凭据。

## 风险审查
私有 IPC 必须在 Host 就绪前可用，因为插件激活会等待原生初始化。稳定应用 origin 需要按账号隔离 Electron Session 和偏好设置路径。产品 profile 配置项属于 bundle，不覆盖用户 patch。上游恢复流程必须还原必需的产品 bundle。产品版本与运行时版本相互独立。缺少官方运行时描述时必须拒绝打包。

## 计划批准
用户已批准架构和实施。并行工作者各自负责不重叠的范围；主代理集成并验证。不重复请求架构批准。
