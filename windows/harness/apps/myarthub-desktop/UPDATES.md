# Prism Dock Windows 更新

Prism Dock 0.3.5 及以后版本仅检查 https://download.shenqivip.com/updates/v1/windows-x64.json 。更新由用户确认后下载，验证清单签名、大小和 SHA-256 后再由用户手动安装。清单签名不是 Windows 安装包发布者签名。操作方式见 [桌面客户端说明](README.zh.md)。请勿使用以下历史命令发布 Prism Dock。

## MyArtHub 历史更新记录

客户端从 Cloudflare R2 下载更新，使用独立的 MyArtHub 稳定通道，不查询官方更新或强制更新服务。

下载域名首页由 [download-site](download-site/wrangler.jsonc) 的 Cloudflare Worker 提供，渲染 `/` 和 `/index.html`，从同一桶的稳定清单读取版本、大小和下载地址；发布新清单后首页自动同步。元数据不可用时显示重试页面，不提供未经核验的下载按钮。部署时先创建 [R2 路由排除项](download-site/r2-route-exclusions.json)，确认 `/releases/*` 和 `/updates/*` 无关联脚本，再启用域名通配 Worker 路由，以兼容带查询参数的分享链接。安装包和更新路径继续由 R2 直接提供。首页部署前，先将源码合入并推送 `origin/main`，在干净检出中运行 `node apps/myarthub-desktop/download-site/build.mjs --out <新的忽略输出目录>`，依据生成的部署清单上传 Worker、绑定现有桶及上述路由，再取回部署代码核验 SHA256，并复核首页、安装包和新旧更新入口；首页清单与桌面安装包原有发布清单分别保留。

- 稳定清单：`https://download.myarthub.top/updates/win-x64/latest.yml`。
- 安装包：`https://download.myarthub.top/releases/<产品版本>/<源码提交>/<安装包文件名>`，已发布路径不可覆盖。
- 当前产品版本由 [package.json](package.json) 定义，为 `0.2.2`；[source-lock.json](source-lock.json) 中的内核版本不参与产品版本比较。
- 账号菜单“检查 MyArtHub 更新”检查新版本；用户选择下载后，在软件内显示进度并校验 SHA512。下载完成后需再次确认重启安装；取消确认可继续使用。自动检查不自动下载，普通退出不自动安装。
- 确认更新会先停止现有任务并关闭 Host；准备失败时不启动安装器。安装保留现有账号目录、设置和对话。首次安装、真实升级后的保留行为仍需在隔离 Windows 环境验收。

## 兼容 0.1.10

已安装的 0.1.10 使用 `https://gitee.com/myarthub/myarthub-harness/raw/updates/win-x64/latest.yml`。维护仓库 `updates` 分支中的 `win-x64/latest.yml`，与 R2 稳定清单发布相同内容，使用绝对 R2 安装包地址。旧客户端通过原入口下载当前稳定版，升级后改用内置 R2 通道，无需修改用户配置。保留 Gitee 兼容入口，直到停止支持旧客户端。

## 发布流程

生产安装包对应的代码必须已推送到远端仓库，并记录构建提交。按 [PACKAGING.md](PACKAGING.md) 仅构建和验收受影响组件，保留未改动的生产补丁，不混入无关本地修改。安装包、清单和发布记录必须使用同一产品版本。

1. 将安装包、对应 `.blockmap`、源码与产物哈希清单上传至 R2 的版本和提交目录。安装包使用 `Cache-Control: public, max-age=31536000, immutable`。
2. 匿名下载并核验每个文件的字节数与哈希后，在仓库根目录生成更新清单：

   ```powershell
   node apps/myarthub-desktop/scripts/prepare-client-update.mjs --installer "D:\release\MyArtHub-0.2.0-windows-x64-unsigned.exe" --download-url "https://download.myarthub.top/releases/0.2.0/abcdef12/MyArtHub-0.2.0-windows-x64-unsigned.exe" --out "D:\release\latest.yml"
   ```

3. 将清单发布到 R2 `updates/win-x64/latest.yml`，设置 `Cache-Control: no-cache, no-store, must-revalidate`；再将同一文件推送到 Gitee 兼容分支。匿名取得两个入口，核验版本、SHA512、大小和安装包 URL 一致。
4. 保留旧清单与所有已引用的安装包和 blockmap；失败时恢复上一份可用清单。客户端禁止降级，恢复清单不会让已升级用户自动降级。

脚本读取当前产品版本并对实际安装包计算 SHA512 和大小，生成 `version`、`files`、`path`、`sha512` 和 `releaseDate`。仅接受本站版本化 R2 路径，或同版本 MyArtHub Gitee Release 的安装包 URL；文件名必须一致，不接受认证信息、查询参数或片段。输出必须是新文件。脚本只写本地文件，不上传或推送；旧的 `prepare-gitee-update.mjs` 命令仍可使用。包装命令保持 `--publish never`。

## 验收范围

发布前需验证新旧客户端均能检查到相同版本、下载内容与本地一致、校验失败不可安装、取消确认不退出、确认后才进入安全重启。清单缺失和网络失败应允许稍后重试，不切换到官方源。真实已安装客户端的首次安装、升级与卸载验收必须使用隔离 Windows 环境，避免覆盖本机已有安装和用户数据。当前安装包未签名；SHA512 校验不等同于发布者签名。
