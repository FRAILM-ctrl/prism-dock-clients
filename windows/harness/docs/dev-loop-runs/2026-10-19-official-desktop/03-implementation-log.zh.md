# 实施记录

[English](03-implementation-log.md) | 中文

## 基线
原候选版本使用私有工作区窗口、preload 和 Host fork。此前重试与图片恢复的结果适用于该候选版本，不能自动视为官方桌面壳迁移的验收结果。

## 官方载体
产品入口调用 `runDesktop`；官方 main 负责工作区、原生桥接、稳定 origin、浏览器 guest、菜单、托盘、恢复和 Host 生命周期。通用钩子选择产品标识、账号路径和 Session、preload 及生命周期服务。官方入口保持独立于分发版本。账号认证通过 Node fetch 交换 Host 票据，因为 Electron Session.fetch 拒绝手动重定向；欢迎窗口连接只使用账号 Session。

Host 产品事件在就绪前同步认领。停止期间仍允许向当前子进程回复，以便取消操作清理 Host 的 27 分钟 RPC 定时器；断开连接和过期子进程无法回复。未知消息保留官方拒绝行为。重启流程协调停止接收新操作、等待产品工作收尾及 Host 干净退出，然后才提交凭据修改。

## 产品集成
原私有 main 缩减为标识与生命周期接入，业务函数移至 `services.mjs`。Profile 准备保留账号 SHA256 路径、第三方插件、bundle 顺序、个人供应商和默认值选择，以及用户原始 YAML。只在以排他方式备份原始字节后，才把旧产品所有的配置迁移至产品 bundle。无法转换的配置直接报错，不替换原配置。默认模型通过 Cordis Service.init 激活，并等待原生初始化。

组合 preload 导入官方 preload，只向可信主 frame 增加命名产品操作。独立且绑定确切文件的登录 preload 不暴露工作区或图片 API。登录由主进程并发锁保护，并在网络和持久化之后检查所属窗口。产品工作会被追踪，并在取消后等待收尾，包括恢复回执写入和原生保存对话框。生命周期命令不等待自身。保存对话框无法通过伪造信号取消；停止流程等待真实结果，之后阻止过期写入。

## 打包适配器
产品组合官方 electron-builder/app-builder-lib 26.17.0。官方工厂接受明确省略策略的选项，普通官方配置仍保留其必填要求。产品版本不改写内核版本。禁用更新发布和官方策略元数据。准备输入及输出路径必须明确；拒绝已有 stage 或输出。

运行时准备复制到新 stage，排除缓存产品插件，刷新当前插件，准备官方 manifest/CLI（命令行界面），并写入和验证官方运行时描述。生成的 CLI 使用 MyArtHub 可执行文件和 PATH 所有权。旧私有复制、资源及 NSIS 模板钩子拒绝执行。在官方安装器品牌适配验收之前阻止 NSIS 打包。源码验收期间没有构建目录包或安装器；之后授权的目录打包记录在历史 `06-package-report.md` 中（该报告未包含在当前源码检出中）。

## 最终验证
- 修正交接问题后的完整产品 Node 测试：223 通过、0 失败、0 跳过。
- 官方载体最终选集：6 个文件、207 项测试独立通过（`host-process`、`main-startup`、`welcome-startup`、`preload-app`、`web-document`、`backend-controller`）。此前 198 项的选集不是最终数量。
- 官方打包：2 个文件、9 项测试在 15 秒超时限制下独立通过。此前与完整运行时复制并发运行时，一个 fixture 超过默认 5 秒预算；该次未计为通过。
- `node node_modules/typescript/bin/tsc -b apps/desktop/tsconfig.json`：退出码 0。
- `node --import tsx/esm scripts/build.ts --scope check`：Host 和 Client 两项聚合检查通过。
- 界面验证后的最终非 fixture 产品构建：退出码 0。直接检查产物，确认包含生产 origin `https://myarthub.top`，不包含固定 fixture origin `127.0.0.1:43995`。
- 在 `apps/myarthub-desktop/.desktop-build/official-rc2-20261019-01` 准备并验证了新 stage：内核 rc.2，314 个共享包。这是完整性证据，不是完整可执行程序冒烟测试。
- 最终完整上游 Git 树审计：16,297 条路径，11 个已有文件发生实质修改；官方 366 个锁文件 importer 不变，MyArtHub importer 与其 manifest 一致，读取期间没有文件改变。JSON 证据为 `.data/upstream-differences-rc2.json`。
- 对实际已准备 stage 的打包输入检查：退出码 0，产品 0.1.9／内核 0.2.1-rc.2／builder 26.17.0，`packaged:false`。没有创建目录包、安装器或输出目录。

## 界面调查
浏览器插件不可用；使用已有 Playwright 1.61.1，没有安装依赖。其自定义可执行文件路径需要明确注入 Electron loader；shell 引号中的 Windows 应用路径不得以反斜杠结尾。初期失败保留在仓库外的 visualization 目录。独立使用 loader 启动后，1616 ms 内到达真实登录表单。

首次完整登录暴露的问题是：在创建官方工作区之前销毁唯一的登录窗口，会触发 Electron 默认的全部窗口关闭退出行为。现在登录窗口保留到官方 `onWindow` 钩子创建替代窗口。真实 Electron 回归在最终完整产品测试中通过。

最终运行 `official-shell-20261019-06` 退出码为 0。它验证受保护登录、按账号隔离的 Session、`dsh-app://app`、原生文件路径与目录桥接、外链派发、没有 Node 或产品 API 的真实隔离浏览器 guest、本地 Responses 回复、操作系统窗口标题 MyArtHub、sandbox，以及桌面和紧凑布局截图。目录选择器与操作系统外部打开在 Electron API 调用处被替身替代；这不构成手动系统对话框或真实浏览器启动验收。两个本地模型调用分别包含对话与标题工作，不是付费供应商证据。

原界面标题断言错误地要求固定 DeepSeek 标题，而官方文档跟随对话标题。现在分别检查对话文档标题和原生 MyArtHub 窗口标题。截图在完成之后采集。两张图片都有实际内容，没有错误蒙层或混乱重叠。

仍有一条主进程错误日志：未配置策略处理器时，官方强制更新 preload 请求 `dsh-desktop:mandatory-status`。官方 preload 明确处理了该拒绝。原始日志与说明保留在 `proof.json` 中；未预期的已采集控制台错误为空。这不表示所有日志均无错误，也不表示所有官方视觉品牌均已替换。

## 验收

下列原始验收报告和 HTML 摘要未包含在当前源码检出中。本记录保留其历史结论；这些结论不能替代缺失的报告。

历史 `04-acceptance-report.md` 对 Windows 源码候选给出 PASS_WITH_NOTES，历史 `06-package-report.md`（未包含在当前源码检出中）记录了之后授权的未签名目录和 ZIP 产物及其隔离检查。`05-pr-summary.html` 审查摘要链接证据与发布限制。NSIS 品牌适配、独立二进制更新和剩余端到端、平台、安装检查没有被豁免。产品维护说明要求每次打包请求都采用相同的上游优先方法，并刷新完整差异清单。

## 范围
没有修改网站源码、真实账号 profile、付费供应商、已安装客户端、签名、Git 提交或推送，以及已发布产物。保留用户已有修改与此前产物。

## 后续安装器适配
用户之后授权完成官方 NSIS 适配与验收。MyArtHub 图案、名称和 roaming 数据保留规则组合上游安装器；普通官方默认值保持不变。真实构建暴露并修复了两个集成问题：`npmRebuild:false` 会跳过 `beforeBuild`，隔离发布设置没有 Windows 工具链环境。第三个新输出目录构建到达工具链发现阶段，随后因缺少 Visual Studio C++ Build Tools 而停止（`vswhere` 未返回实例）。

用户随后授权安装缺失的 C++ 工具链和 Windows SDK。安装退出码为 0，原生辅助程序和回归完成编译，build 05 产出未签名 NSIS EXE。实际内嵌资源检查、归档完整性、9,760 个文件字节比对、46,215 个文件的官方运行时验证、原生检查和隔离登录通过。聚焦的 16 项产品测试和 15 项官方安装器测试重跑通过。此前完整产品测试有 225 项通过。保留 build 04 未复现的复制错误。不声称已完成安装、升级或卸载验收；历史 `07-installer-acceptance.md`（未包含在当前源码检出中）记录产物及隔离 Windows 的要求。
