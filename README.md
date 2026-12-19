# GPTtracker

[English](#english) · [简体中文](#简体中文) · [MIT](LICENSE)

## English

GPTtracker is a Windows utility that records **how much of your ChatGPT and Codex allowance remains**, when each limit resets, and how many tokens Codex used on this computer. It stores history in SQLite and exports CSV files for analysis.

Account limits can reflect activity on the web, on mobile, and in cloud tasks. Local logs cover only this computer. For example, a five-point drop in your weekly allowance during a coding session can include other activity. GPTtracker keeps these two data sources separate.

### Quick start

1. Install Node.js 24 or later and sign in to the official Codex CLI with [App Server](https://learn.chatgpt.com/docs/app-server) support. No npm install or separate API key is required.
2. Clone the repository into a private, writable folder outside cloud sync. Double-click `Start.cmd`. Look for `运行中` (running) and a recent `read_ok` event. The first import may take a moment.
3. Press any key to close the launcher. The collector keeps running in the background. Start it again after a reboot, or double-click `EnableAutoStart.cmd` to start silently on Windows logon.

| Windows launcher | Terminal command | Action |
| --- | --- | --- |
| `Start.cmd` | `node tracker.mjs run` | Start collecting. The terminal command runs in the foreground. Press Ctrl+C to stop. |
| `Status.cmd` | `node tracker.mjs status` | Show the last local snapshot, heartbeat, and next poll without querying the account. |
| `Export.cmd` | `node tracker.mjs export` | Write a timestamped folder under `exports/`. |
| `WebToken.cmd` | `node tracker.mjs web-token` | Show the local loopback URL and auth token for the Chrome extension (`web-token rotate` to regenerate). |
| `EnableAutoStart.cmd` | `node tracker.mjs autostart enable` | Register an optional current-user Windows Scheduled Task (25s logon delay, hidden, no admin required, unlimited runtime). |
| `DisableAutoStart.cmd` | `node tracker.mjs autostart disable` | Remove the Windows auto-start Scheduled Task without deleting local data. |
| `Stop.cmd` | `node tracker.mjs stop` | Request shutdown for this profile. Check status to confirm. |
| — | `node tracker.mjs import` | Import local logs offline after stopping the collector. |
| — | `node --test tests.mjs` | Run offline tests with synthetic data. |

The command-line status messages are in Chinese. The collector checks JSONL and Zstandard-compressed logs every minute. It polls account limits about every five minutes if local usage was recorded in the last 15 minutes, otherwise every 30 minutes. It may take an extra reading near a reset. Sleep and network outages can leave gaps.

### Configuration and privacy

- **CLI discovery.** GPTtracker checks `TRACKER_CLI`, the Windows app package, then `codex.exe` on PATH. For `cli_missing`, set `TRACKER_CLI` to the absolute path of a trusted official executable. For `login`, sign in again. Restart the collector after either change.
- **Storage.** The default source is `~/.codex/sessions`. The database is `tracker.sqlite` in the project folder. The collector retains 30 days of records. CSV exports remain until you remove them.
- **Multiple accounts.** Use a separate signed-in `CODEX_HOME` with an absolute path for each account. Custom homes use separate directories under `profiles/`. Use the same environment for all commands. Switching accounts within one home can mix their histories. Older databases are not merged automatically.
- **Optional Chrome web marker (`extension/`).** When running, the collector listens on `127.0.0.1:47821` (override with `TRACKER_WEB_PORT`, or set `off` to disable) with a per-profile random token stored in `web-bridge.token`. Load `extension/` as an unpacked Chrome MV3 extension at `chrome://extensions`, double-click `WebToken.cmd`, and paste the token into the extension popup. Refresh any already-open ChatGPT tabs after loading so the page detector attaches. It only observes generation start/end/cancel and 1-minute heartbeats—never chat text, titles, URLs, or login cookies. When Chrome, the extension, or the local bridge is offline or delayed, intervals are marked `unknown` (never assumed idle). `web_idle` only means no web generation was observed in monitored Chrome tabs; mobile apps, other browsers, incognito tabs, or UI changes are outside its scope, and raw `web_events` counts should not be treated as exact turn counts when the same chat is open in multiple tabs.
- **Sharing.** The official CLI handles authentication and contacts OpenAI. GPTtracker does not send model prompts or store chat text. Usage timestamps and exports can reveal activity patterns. Do not share the entire working folder. See [Privacy](PRIVACY.md) and [Security](SECURITY.md).

### Reading the exports

| File | Interpretation |
| --- | --- |
| `windows.csv` | Account snapshots from direct queries (`rpc`) and local logs (`log`). `delta_pp` measures net percentage points used. Resets, recoveries, and gaps over 35 minutes can leave it blank. `web_status` is `web_idle` (no generation observed in monitored Chrome tabs with continuous live heartbeats), `web_active`, or `unknown` (offline/delayed/gap). |
| `costs.csv` | Local token increments. Input includes cached tokens and output includes reasoning. `standard_usd` estimates equivalent standard API cost. It cannot predict subscription deductions. |
| `web_events.csv` | Minimal ChatGPT web activity markers (`gen_start`, `gen_end`, `gen_cancel`, `heartbeat`) with ephemeral random tab/run IDs. |
| `health.csv` | Polls, errors, and clock gaps. Check `clock_gap` before comparing samples across sleep. |

The price table uses standard rates as of December 17, 2026 for [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra), [GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra), and [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol). Long-context rates apply above 272,000 input tokens per request. Unsupported estimates are blank. Rounded percentages limit precision.

Independent community project, unaffiliated with OpenAI. [Development](AGENTS.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)

---

## 简体中文

GPTtracker 是一款 Windows 本地用量记录工具。它记录 **ChatGPT 和 Codex 的剩余额度、重置时间**，并统计本机 Codex 会话的 Token 消耗。历史记录保存在 SQLite 中，可按需导出 CSV。

账户额度可能同时受到网页、手机和云端任务影响。例如，写代码期间周额度下降了 5 个百分点，其中可能包含网页聊天的消耗。GPTtracker 分开记录账户快照和本机用量，方便对照。

### 快速开始

1. 安装 Node.js 24 或更高版本，登录支持 [App Server](https://learn.chatgpt.com/docs/app-server) 的官方 Codex CLI。无需安装 npm 依赖或另填 API Key。
2. 将仓库克隆到个人独享、可写且不自动同步的文件夹。双击 `Start.cmd`，检查状态是否为“运行中”，最近事件是否有 `read_ok`。首次导入可能需要稍等片刻。
3. 按任意键关闭启动窗口，采集器会继续在后台运行。电脑重启后需重新启动，或双击 `EnableAutoStart.cmd` 开启开机静默自启。

| Windows 入口 | 终端命令 | 作用 |
| --- | --- | --- |
| `Start.cmd` | `node tracker.mjs run` | 启动采集。终端命令在前台运行，按 Ctrl+C 停止。 |
| `Status.cmd` | `node tracker.mjs status` | 查看本地快照、心跳和下次查询时间，不发起账户查询。 |
| `Export.cmd` | `node tracker.mjs export` | 将 CSV 写入 `exports/` 下按时间命名的文件夹。 |
| `WebToken.cmd` | `node tracker.mjs web-token` | 查看供 Chrome 插件填写的本机地址与随机密钥（加 `rotate` 可重新生成）。 |
| `EnableAutoStart.cmd` | `node tracker.mjs autostart enable` | 可选：为当前 Windows 用户注册开机静默自启任务（登录后延迟 25 秒、不弹黑框、无需管理员、不限运行天数、电池可用）。 |
| `DisableAutoStart.cmd` | `node tracker.mjs autostart disable` | 一键取消开机自启任务，不影响本地数据。 |
| `Stop.cmd` | `node tracker.mjs stop` | 请求停止当前配置的采集器，可通过状态窗口确认。 |
| — | `node tracker.mjs import` | 停止后台后，离线补录本机日志。 |
| — | `node --test tests.mjs` | 用合成数据运行离线测试。 |

采集器每分钟检查 JSONL 和 Zstandard 压缩日志。过去 15 分钟有本机用量时，约每 5 分钟查询一次账户额度，否则约每 30 分钟一次。临近重置时可能额外查询。休眠和断网可能导致采样缺口。

### 配置与隐私

- **CLI 查找**依次使用 `TRACKER_CLI`、Windows 应用包和 PATH 中的 `codex.exe`。遇到 `cli_missing`，将 `TRACKER_CLI` 设为可信官方程序的绝对路径。遇到 `login`，请重新登录。完成后重启采集器。
- **存储位置**默认读取 `~/.codex/sessions`，数据库为项目根目录下的 `tracker.sqlite`。数据库滚动保留 30 天，CSV 需手动清理。
- **多账户**请为每个账户使用独立且已登录的 `CODEX_HOME` 绝对路径。自定义目录的数据分别保存在 `profiles/` 下。启动、停止、查看和导出须使用同一环境。在同一配置内切换账户可能混合历史。旧版数据库不会自动合并。
- **可选 Chrome 网页活动标记（`extension/`）**采集器运行时默认在 `127.0.0.1:47821` 启动仅限本机的接收窗口（可用 `TRACKER_WEB_PORT` 改端口或设为 `off` 关闭），并在各自数据目录生成独立随机密钥 `web-bridge.token`。在 Chrome 打开 `chrome://extensions` 开启开发者模式并“加载已解压的扩展程序”指向 `extension/`，双击 `WebToken.cmd` 复制密钥填入插件弹窗即可；加载后请刷新已打开的旧 ChatGPT 标签页以挂载页面检测。插件仅监测网页端“生成开始/结束/取消”和每分钟心跳，不读取聊天正文、标题、网址或登录凭据；Chrome、插件或本地连接离线/延迟补发时，对应区间一律标为 `unknown`（绝不误作空闲）。`web_idle` 仅表示受监测的 Chrome 标签页未观察到网页生成，不能排除手机 App、其他浏览器、无痕窗口或网页改版的影响；同一对话在多标签打开时，原始 `web_events` 条数也不代表精确生成次数。
- **分享前**请注意，官方 CLI 负责登录和联网查询。GPTtracker 不向模型发送提示词，也不保存聊天正文，但用量时间和导出文件可能暴露活动规律。请勿分享整个工作目录。详见[隐私说明](PRIVACY.md)和[安全反馈](SECURITY.md)。

### 如何解读导出数据

| 文件 | 含义 |
| --- | --- |
| `windows.csv` | 账户快照。独立查询标为 `rpc`，本机日志附带的快照标为 `log`。`delta_pp` 是净消耗百分点。遇到重置、回补或超过 35 分钟的间隔时可能留空。`web_status` 根据实时心跳标出 `web_idle`（受监测 Chrome 连续在线且未观察到网页生成）、`web_active`（观察到网页生成）或 `unknown`（断线/延迟补发/缺口）。 |
| `costs.csv` | 本机 Token 增量。输入已含缓存，输出已含推理。`standard_usd` 按标准 API 费率估算，不能用来计算订阅实际扣费。 |
| `web_events.csv` | 极简网页活动标记（`gen_start`、`gen_end`、`gen_cancel`、`heartbeat`）及内存级随机临时标签/运行编号。 |
| `health.csv` | 查询、错误及时间间隔事件。对比休眠前后的样本时请检查 `clock_gap`。 |

估价基准为 2026 年 12 月 17 日的标准费率，覆盖 [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra)、[GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra) 和 [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)。单次输入超过 272,000 Token 时采用长上下文费率。无法可靠估价时金额留空。额度百分比有取整误差。

独立社区项目，与 OpenAI 无隶属关系。[开发指南](AGENTS.md) · [路线图](ROADMAP.md) · [更新记录](CHANGELOG.md) · [MIT 许可证](LICENSE)
