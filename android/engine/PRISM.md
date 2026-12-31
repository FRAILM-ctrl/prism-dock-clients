# Prism Dock 0.7.9+25 · GW18

远程主机 → 扫码配对电脑：电脑 Remote 插件的 DSH Go 页生成配对二维码，手机扫码或从相册识别，核对电脑指纹后，在电脑输入手机显示的 8 位验证码。仅使用 Remote 设备身份，不要求或传递网站和模型账号。配对完成后切换到电脑主机，非本地聊天记录自动合并。

网站账号在访问凭证到期前、返回前台及重启恢复时按需续期；安全存储保留站点会话、授权编号和本机签名密钥，退出或撤销后清除。旧版本需重新登录一次。

Responses 等待响应头和流中空闲的上限改为 180 秒。超时主动取消本次转发，保留手动重试保护；账号变更和退出携带网站来源。

网站拒绝请求时，手机转接只保留状态码与固定分类；失败请求的重放保护支持按单次错误放行手动重试，不放行并发请求。

流式转发补充 Accept、逐段刷新与空响应、超时反馈；账号页显示本机最近请求阶段，仅内存保存，不含对话内容和凭据。

登录网站账号后，使用设备证明向 /client-gateway/android/api/client/android/authorize 申请“Prism Dock · Android”专属计费记录。网站密钥管理可查看用量、禁用和删除，不能查看或复制原始 Key。会话续期不重建授权；被禁用或过期须显式重新登录。账号模式不读取普通 API Key，模型调用仅发送公开设备标识和一次性签名。聊天使用 /v1/models 原始 ID（包括 @ 分组后缀），创作沿用同一编号。包括手工填写本站 Key 在内的本站接口统一使用 /client-gateway/android 前缀，失败不改走公开路径。第三方提供商、本机回环、独立 Remote 配对不改。

Prism Dock 隐藏聊天和伙伴的语音通话入口、通话设置、专用字幕模型下载和相关提示。保留底层通话实现、普通语音输入和消息朗读。

网站账号的图片与视频生成插件：聊天 + 的生成项和设置中的图像与视频打开原生创作页。通过 /site/api/catalog/{id} 读取当前账号线路有权使用的服务，任务通过 /site/api/tasks 和 reference 恢复；每次确认仅提交一次。只保存分账号回执和下载成品，未确认的任务只查询。手动 Key 和第三方服务保留原有媒体设置。

Android GW18 公开测试衍生版。基于 DSH Go 1.9.2 的 Android/Flutter 源码，保留原作者版权和 AGPL-3.0 许可（LICENSE），第三方和美术素材分别见 THIRD_PARTY_NOTICES.md 和 ASSETS.md。非上游官方产品。此 Android 源码包不含原版网站、其他平台、文档展示图与截图基线。桌宠兼容标识不变，使用独立绘制的方舟主题和 Prism Dock 标识。

变更：独立运行的单个 ARM64 APK。沿用 0.4.0 引擎的应用 ID，网站标识源为 independent-site/ui/art/mark.svg。桌面、系统启动画面、应用标识和名称换成 Prism Dock；不依赖原客户端，移除跨包回复操作和权限，停用上游更新。原主包的登录、历史和桌面同步不会自动迁移，在本应用登录网站账号后按授权目录自动连接模型，也可使用网站 API Key。每次连接只给本机引擎一枚随机临时密钥，退出即关闭本机转接。详见 docs/architecture.md。

源码构建：配置 Flutter 和 Android SDK、JDK 21，在 app 下执行 flutter pub get，按上游生成本地化。runtime/build-runtime.sh 可构建运行数据；本地测试也可将 DSH Go 1.9.2 的官方 ARM64 APK 作为参数传给 tools/import_engine.ps1，脚本校验锁定的摘要并导入运行文件，随后通过 WSL 运行 tooling/check_runtime_bundle.py arm64。在 app 运行 flutter build apk --debug --flavor arm64 --target-platform android-arm64。不要分发签名私钥、local.properties、账号或缓存。
