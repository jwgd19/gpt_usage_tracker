# 数据与隐私

监测器使用本机官方 Codex CLI 的登录状态查询账户限额。CLI 可能联网并维护自己的会话。监测器没有独立遥测、模型调用、购买或重置功能，不读取登录文件。仓库没有内置用户数据。

## 本地处理

读取 sessions 文件时，程序会在内存中读取日志行并解析相关 JSON。保存的数据包括时间、会话文件名摘要、模型和版本、推理档、Token 计数、窗口百分比、套餐、重置时间、进程心跳和错误类别。聊天正文、账户 ID 和令牌不属于数据库字段。摘要可关联多条记录，时间线可能透露作息。

若启用可选的 Chrome 扩展（`extension/`），扩展仅通过本机回环地址 `127.0.0.1` 与监测器通信，使用各自数据目录下的随机密钥文件 `web-bridge.token` 通过请求头鉴权（不在 URL 中传递密钥），拒绝非扩展网页来源与白名单外字段。扩展只记录生成开始、结束、取消、每分钟心跳、打开的 ChatGPT 标签数、是否生成中以及内存级临时随机编号，不读取聊天正文、页面标题、对话链接或登录 Cookie。扩展离线时记为未知。

数据目录见 Status.cmd。SQLite、WAL、CSV 及 `web-bridge.token` 为未加密本地文件。操作系统、备份工具或云盘可能另存副本。错误输出可能包含本机路径。请限制目录访问权限，勿分享整个工作目录、密钥、真实数据或未经检查的终端截图。

## 保留与删除

正常导入时清理超过 30 天的数据库记录（含网页活动事件）。手动导出、密钥文件、错误日志和官方原始日志不随之清除。先停止对应采集器，确认状态为已停止，按需备份后，仅在对应数据目录移除 tracker.sqlite 及其 -wal、-shm 文件、web-bridge.token、exports 和本地旧版种子文件。项目根目录的 service-error.log 可另行清理。再次运行会从仍然存在的 Codex 日志重新导入。不要为了删除统计数据而删除 Codex 的原始会话或凭据。

## 发布前

检查 `git status --short --ignored` 和 `git diff --cached --name-only`。忽略规则无法保护已跟踪的文件。不要强制添加数据或上传整个工作区压缩包。提交者名称与邮箱会出现在 Git 历史中，按需在本机配置公开昵称和 [GitHub noreply 邮箱](https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-email-preferences/setting-your-commit-email-address)。
