# MyArtHub 0.2.2

Baseline: product 0.2.1, DSH 0.2.2-rc.2 (pinned in [source-lock.json](source-lock.json)), Electron 44.7.0. This release promotes the reviewed Windows x64 installer without rebuilding unchanged components.

## Updates / 更新

The installer restart banner now starts in the Windows system directory. It no longer inherits and locks the old installation directory. Existing checksum, confirmation, task shutdown, directory replacement and rollback remain in place. The sidebar update status bridge is retained while channel selection is hidden. All update information and downloads belong to MyArtHub's `https://download.myarthub.top/updates/win-x64/latest.yml` feed.

安装器的重启提示进程改用 Windows 系统目录作为工作目录，避免占用旧安装目录。左下角恢复版本状态提示，更新通道选择保持隐藏，只使用 MyArtHub 更新源。安装失败仍保留旧版和诊断结果。

## Phone connection / 手机互通

Remote `ds-harness-remote@0.6.5` is preinstalled with its Windows dependencies and license files; `remote-lock.json` pins the published archive. The Remote entry uses `https://dsh.r2049.cn`. Its account is independent of MyArtHub. Sign into the same Remote account in the desktop entry and MyArtHub Mobile 0.1.0-beta.2 / 10002; verify the computer fingerprint before first connection. The computer must remain running and online. A disconnected phone does not stop a running task.

打开侧栏 Remote，在电脑和手机“远程主机”中登录同一 Remote 账号，首次连接核对电脑指纹。手机可查看、继续、中断电脑会话，以及回答提问和处理标准工具审批；会话、模型和文件留在电脑。Remote 身份保存在当前 MyArtHub 账号的 DSH_HOME；换号时停止旧 Host。

MyArtHub sign-in does not authenticate to Remote. Use ordinary Remote sign-in on both devices, for example the same GitHub account. The phone's upstream QR-pairing flow still requires DeepSeek sign-in; this release does not replace that account system.

MyArtHub 登录不能代替 Remote 登录。建议两端使用普通 Remote 登录，例如同一 GitHub 账号。手机上游扫码配对仍要求 DeepSeek 登录，本版未接入 MyArtHub 扫码配对。

Image-credit confirmation still requires the Windows dialog. The standard Harness Host accepts phone connections after Remote authorization; CodeX/ACP, remote terminal and remote-tool defaults are disabled for this integration. This release does not add CodingNS, independent data synchronization or a MyArtHub-hosted relay.

生图额度确认仍需在 Windows 弹窗处理。本次不启用外部 Agent、远程交互终端或完整 Git 工作台；不提供两端独立数据同步，不自建中继。

## Validation boundary / 验证边界

The reviewed delivery includes the installer, screenshots, isolated upgrade evidence and a pass/fail/unverified matrix. The real 0.2.1 updater downloaded, installed and automatically restarted to 0.2.2 in an isolated installation while preserving account, session and settings markers. Physical Android interoperability, real Remote authentication, mobile network, forced Relay and company-proxy Remote connections remain unverified. No paid model is used by automated checks.

本次发布已经审核的安装包。隔离安装环境中，真实 0.2.1 更新器完成下载、覆盖安装并自动重启至 0.2.2，账号、会话和设置标记保留。真机互通、真实 Remote 登录、移动网络、强制 Relay 和公司代理下 Remote 连接仍未验证。自动检查不调用付费模型。
