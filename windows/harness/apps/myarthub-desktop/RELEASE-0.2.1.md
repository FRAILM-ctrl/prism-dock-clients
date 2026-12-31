# MyArtHub 0.2.1

This Windows x64 maintenance release fixes reference-image upload and image submission. It retains DSH 0.2.2-rc.2, Electron 44.7.0, the stable application identity and existing account/session storage.

参考图上传使用整次图片操作的 25 分钟预算，并继续服从取消和更早的父级截止时间。登录交换与原上传回执查询保留 30 秒限制。上传结果未知时只查询原回执，不自动重传或补交生成。

提交使用服务器报价返回的完整规范参数，包括按比例选择时补齐的默认 1K 分辨率，并持久化相同参数用于原任务恢复。缺少必填字段或不符合单图数量的报价在提交之前终止。

## Build and verification

Use the maintenance path in [PACKAGING.md](PACKAGING.md): authenticate the published 0.2.0 installer against its recorded SHA256, retain the unchanged kernel/native/renderer/preload and installer components, rebuild the product entry and update the product manifest and executable metadata. Record the source commit, retained components and artifact checks with the release.

Run the product suite, build/type checks, recorded conversation replays and the actual candidate package's isolated Host/workspace proofs. The upload regression must include a real Chromium transfer longer than 30 seconds, a normalized quote, one submission and receipt-only recovery. Use local fixtures without customer credentials or paid requests.

## Publication

Publish the installer, blockmap, source inventory and release hashes under an immutable 0.2.1/source-commit path. Verify anonymous artifact downloads before promoting the R2 stable feed and the legacy Gitee compatibility feed. The download homepage reads that feed and needs no deployment.

本次仅发布桌面客户端，不更新或重启网站服务，不调整历史账务，不重试已有未知任务。安装包保持现有未签名分发方式；本机隔离数据目录验证不等于独立 Windows 虚拟机升级验证。
