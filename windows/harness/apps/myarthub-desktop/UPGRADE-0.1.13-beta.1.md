# 0.1.13-beta.1 · 内核升级与公司代理测试

此版本基于官方 `dsh-v0.2.2-rc.2`，固定于 [source-lock.json](source-lock.json) 记录的提交，不跟随 main。上游标签和工具链版本也见该源码锁定记录。MyArtHub 0.1.12 的产品差异从原来的 rc.5 基线重放到此标签；未复用旧内核、Host、原生模块或 renderer。

## 安装与数据

测试版名为 **MyArtHub Preview**，Windows x64，版本 **0.1.13-beta.1**，未签名。它具有独立应用标识、安装目录、`myarthub-preview` 协议、`MyArtHub-Preview` 用户目录及更新缓存，可与正式版并存。不自动复制或读取正式版账号、凭据、个人模型或会话。正式版及其更新清单保持不变。

应用显示和更新检查使用 `0.1.13-beta.1`；官方模型接口仍使用本版本实现的稳定协议兼容版本 `0.1.12`，与线上三段数字校验及配置最低版本比较保持一致。它不宣称支持未来稳定客户端的新协议。

新内核使用官方会话迁移机制，旧代会话文件保留。正式升级时应先备份账号目录；本测试版仅用副本验证迁移，不能承诺旧内核读取新格式。未签名提示与公司软件安装策略由本机管理员处理。

## 网络行为

登录页的“网络设置”、账号菜单及通用设置打开同一窗口。自动模式默认启用，优先使用 `http_proxy` / `HTTP_PROXY`、`https_proxy` / `HTTPS_PROXY`、`all_proxy` / `ALL_PROXY`；小写优先、空值和绕过匹配复用固定上游实现。没有显式代理时跟随 Windows 系统代理及 PAC，`no_proxy` / `NO_PROXY` 仍可绕过；本机回环地址始终直连。无效显式配置报错，不静默直连。

手动模式支持 HTTP 或 HTTPS CONNECT 代理、可选认证及主机/域名/端口绕过列表，不支持 SOCKS 或 CIDR。密码只以系统保护存储密文保存在本机用户目录；读取设置不会返回密码，修改代理地址或账号后必须重新输入。直连模式明确禁用 MyArtHub 业务代理。

保存后须从托盘退出再重新打开，当前请求和认证快照不切换、不自动重发。连接检测只访问官网 `/api/live` 与下载站首页，显示实际来源、代理解析结果、阶段、状态及耗时，代理解析和请求均有截止时间，不调用模型。TLS 校验保持开启，企业根证书须进入 Windows 信任存储。

登录、Cookie 凭据交换、刷新、模型配置、三种文本协议、生图、参考图上传、查询、素材下载、浏览器票据与更新均使用主进程 Chromium 网络栈。上传具有一次操作专属的 Cookie/认证缓存，完成后清理；业务请求不携带环境 Cookie。代理认证回调只匹配当前请求的代理地址，不向 Host、模型或日志传递密码。个人模型、联网工具、HTTP MCP 和子进程保留新版内核代理能力，不承诺跟随系统 PAC。

## 保留与移除的差异

完整文件清单见 [upstream-differences.json](upstream-differences.json)。产品层继续拥有 MyArtHub 账号、官方模型、图片授权/计费回执、操作恢复、品牌和独立更新源。官方 main/preload/Host 保留生命周期、迁移、诊断、窗口和原生功能；只增加类型明确的发行集成钩子。

rc.5 的 `fork`/独立 Host 启动、Office 技能环境变量补丁和 `tools` 全文件替换已移除。新版使用官方 spawn、运行时发现、原生工具执行器、插件/附件/侧栏/会话接口；未覆盖新内核已有的主题、更新通道、拖放及操作诊断实现。新增更新传输钩子只为产品选择会话与认证，普通官方发行的默认路径不变。

## 公司网络测试步骤

1. 安装并打开 **MyArtHub Preview**，确认正式版仍在，且测试版显示登录页。
2. 不设置 CMD 环境变量，先以“自动”检测。若公司未在 Windows 配置代理，在“手动代理”填写 IT 提供的 HTTP/HTTPS 主机、端口及必要认证；保存后从托盘退出并重启。
3. 两个固定检测目标均可达后，用同一 MyArtHub 账号登录，检查官方模型是否加载。
4. 分别测试流式聊天、停止生成、带参考图生成/编辑、查询已有任务、下载结果、打开网站入口，以及检查软件更新。真实模型操作按现有规则计费；本地自动验收全部使用模拟服务，费用为零。
5. 退出、重开，检查登录和个人选择；断网恢复时，对结果未知的生图只查询原操作，不再次提交。
6. 如失败，提供版本、网络模式、生效来源、检测阶段/状态和不含敏感信息的错误文字；不要提供代理密码、账号密码或登录令牌。

公司实测通过前，不发布正式版，不修改正式下载首页、稳定清单或正式版数据。此测试包的检查更新使用独立 beta 源；没有已发布的 beta 清单时可以返回“暂时无法检查”，不影响业务连通性诊断。

## 本地验证记录（2026-11-12）

- 产品测试 **262 项全部通过，无跳过**；覆盖代理选择、保护存储、IPC、三种协议、流式取消、上传隔离、生图操作恢复、账号退出与安装器适配。模拟服务不产生模型费用。
- 官方本地 profile 完整产物构建、Desktop 类型检查及 host/client 汇总类型检查通过；相关官方 Desktop 测试 318 项通过，后续受修改影响的 main/preload 225 项及 installer-packaging 8 项已单独复跑通过。
- 历史会话与凭据迁移相关测试 178 项通过、1 项条件跳过。另用已安装的 0.1.12 Host 生成全新隔离会话，新版成品 Host 能列出并读取其副本，保留原代文件内容，并能新建会话、加载官方模型目录及正常关闭。
- 成品界面验证通过：登录前网络设置与检测、经代理登录、兼容线上校验的模型配置请求、账号展示、网站票据入口、实际图片工具注册、模拟流式对话与标题生成、隔离会话持久化。此验证使用真实打包主进程、Host 和插件，联网目标全部由本地模拟服务承接。
- 成品运行时已检查不包含准备阶段下载缓存；更新文件使用独立 `preview/win-x64` beta 源与 `myarthub-preview-updater` 缓存。原生模块、离线插件安装及 Office 文件转换／重算检查通过。
- NSIS 测试包在独立目录静默安装成功；安装后的真实 EXE、主进程、Host 与插件再次通过上述完整界面和旧会话兼容检查，正式版二进制仍为 0.1.12。此测试版不覆盖正式安装，也不自动导入其数据。

验证环境是当前 Windows 主机与独立测试目录、进程和用户数据，**没有独立 Windows 虚拟机**。实际公司 PAC、代理认证与企业证书仍需按上面的步骤测试；本地模拟结果不替代公司网络验收。没有自动导入正式版用户资料，也没有承诺旧内核能读取新格式。

<a id="build-inputs"></a>
## Build inputs

Build in an isolated checkout of the pinned source plus the inventoried product patch. All output placeholders must be absolute, new, task-owned directories. Keep the short external path on Windows so Python does not exceed legacy path limits. Commands below run from the repository root; they neither publish nor replace an installed stable app.

The installer requires Microsoft MSVC x86 tools and a Windows SDK. A self-contained official toolchain may be selected with `VSINSTALLDIR` when it contains `VC/Auxiliary/Build/vcvars32.bat`; otherwise the official `vswhere` discovery is used. Compiler flags, native source and resource generation remain official. Build tools stay outside the packaged product.

```powershell
$env:DSH_BUILD_CLIENT_PROFILE='local'
node node_modules/pnpm/bin/pnpm.cjs run build:artifacts
node apps/myarthub-desktop/scripts/build.mjs
node --import tsx apps/myarthub-desktop/scripts/prepare-upgrade-payload.mjs --out <short-external>
node node_modules/pnpm/bin/pnpm.cjs exec tsx apps/desktop/scripts/pack-local-packages.ts --out <packed-dsh> --concurrency 6
node node_modules/pnpm/bin/pnpm.cjs --dir apps/desktop-host pack --pack-destination <packed-dsh>
node node_modules/pnpm/bin/pnpm.cjs exec tsx scripts/release/pack.ts --family vendor --out <packed-vendor> --concurrency 4
node node_modules/pnpm/bin/pnpm.cjs --dir native/system run build:ts
node node_modules/pnpm/bin/pnpm.cjs --dir native/system/packages/entry pack --pack-destination <packed-native>
node --import tsx apps/desktop/scripts/prepare-package-set.ts --from <packed-dsh> --from <packed-vendor> --from <packed-native> --out <package-set>
node --import tsx apps/myarthub-desktop/scripts/prepare-runtime-closure.mjs --package-set <package-set> --external-source <short-external> --out <closure>
node --import tsx apps/myarthub-desktop/scripts/prepare-official-runtime.mjs --source <closure> --external-source <short-external> --stage <new-stage-inside-product>
node apps/myarthub-desktop/scripts/package-windows.mjs --runtime <stage-dsh> --external-runtime <stage-runtime> --electron <installed-electron-dist> --out <new-output>
```

Run `node --test apps/myarthub-desktop/tests/*.test.mjs`, the affected official Desktop Vitest suites and Desktop TypeScript build. `network-electron.test.mjs` creates isolated TLS services and real HTTP/HTTPS/CONNECT/PAC/authenticated proxies; direct fake origins fail. Its certificate exception is confined to fixture sessions; production has no certificate exception. Run packaged Host/workspace proofs against the actual artifact; source tests alone do not qualify an installer. Record installation, migration and company-network checks separately and state any environment unavailable for validation.
