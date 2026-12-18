# 更新记录

## 未发布（Phase 2）

- 新增 SQLite `PRAGMA user_version` 自动迁移机制，支持从 Phase 1 旧库无损升级并自动刷新 `costs` 视图。
- 新增仅限本机 `127.0.0.1` 的 HTTP 接收模块（`bridge.mjs`）、按配置隔离的随机密钥认证及 `WebToken.cmd` / `web-token` 命令。
- 新增零构建 Chrome MV3 网页活动标记扩展（`extension/`），最小化记录生成开始/结束/取消与每分钟心跳；扩展离线或休眠缺口标为 `unknown`，导出新增 `web_events.csv` 并在 `windows.csv` 追加 `web_status` 列。

## 0.1.0

- Windows 后台采集、官方 CLI 只读额度查询、JSONL 和 Zstandard 日志导入、SQLite 存储及 CSV 导出。
- 支持分模型与长上下文标准价格估算、独立窗口重置识别。
- CLI 动态定位、按 Codex 配置目录隔离数据，移除自动导入种子快照的旧版行为。
- 附离线测试、隐私说明及 MIT 许可证。
