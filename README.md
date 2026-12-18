# GPTtracker

[English](#english) · [简体中文](#简体中文) · [MIT](LICENSE)

## English

GPTtracker is a Windows utility that records **how much of your ChatGPT and Codex allowance remains**, when each limit resets, and how many tokens Codex used on this computer. It stores history in SQLite and exports CSV files for analysis.

Account limits can reflect activity on the web, on mobile, and in cloud tasks. Local logs cover only this computer. For example, a five-point drop in your weekly allowance during a coding session can include other activity. GPTtracker keeps these two data sources separate.

### Quick start

1. Install Node.js 24 or later and sign in to the official Codex CLI with [App Server](https://learn.chatgpt.com/docs/app-server) support. No npm install or separate API key is required.
2. Clone the repository into a private, writable folder outside cloud sync. Double-click `Start.cmd`. Look for `运行中` (running) and a recent `read_ok` event. The first import may take a moment.
3. Press any key to close the launcher. The collector keeps running in the background. Start it again after a reboot.

| Windows launcher | Terminal command | Action |
| --- | --- | --- |
| `Start.cmd` | `node tracker.mjs run` | Start collecting. The terminal command runs in the foreground. Press Ctrl+C to stop. |
| `Status.cmd` | `node tracker.mjs status` | Show the last local snapshot, heartbeat, and next poll without querying the account. |
| `Export.cmd` | `node tracker.mjs export` | Write a timestamped folder under `exports/`. |
| `Stop.cmd` | `node tracker.mjs stop` | Request shutdown for this profile. Check status to confirm. |
| — | `node tracker.mjs import` | Import local logs offline after stopping the collector. |
| — | `node --test tests.mjs` | Run offline tests with synthetic data. |

The command-line status messages are in Chinese. The collector checks JSONL and Zstandard-compressed logs every minute. It polls account limits about every five minutes if local usage was recorded in the last 15 minutes, otherwise every 30 minutes. It may take an extra reading near a reset. Sleep and network outages can leave gaps.

### Configuration and privacy

- **CLI discovery.** GPTtracker checks `TRACKER_CLI`, the Windows app package, then `codex.exe` on PATH. For `cli_missing`, set `TRACKER_CLI` to the absolute path of a trusted official executable. For `login`, sign in again. Restart the collector after either change.
- **Storage.** The default source is `~/.codex/sessions`. The database is `tracker.sqlite` in the project folder. The collector retains 30 days of records. CSV exports remain until you remove them.
- **Multiple accounts.** Use a separate signed-in `CODEX_HOME` with an absolute path for each account. Custom homes use separate directories under `profiles/`. Use the same environment for all commands. Switching accounts within one home can mix their histories. Older databases are not merged automatically.
- **Sharing.** The official CLI handles authentication and contacts OpenAI. GPTtracker does not send model prompts or store chat text. Usage timestamps and exports can reveal activity patterns. Do not share the entire working folder. See [Privacy](PRIVACY.md) and [Security](SECURITY.md).

### Reading the exports

| File | Interpretation |
| --- | --- |
| `windows.csv` | Account snapshots from direct queries (`rpc`) and local logs (`log`). `delta_pp` measures net percentage points used. Resets, recoveries, and gaps over 35 minutes can leave it blank. |
| `costs.csv` | Local token increments. Input includes cached tokens and output includes reasoning. `standard_usd` estimates equivalent standard API cost. It cannot predict subscription deductions. |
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
3. 按任意键关闭启动窗口，采集器会继续在后台运行。电脑重启后需重新启动。

| Windows 入口 | 终端命令 | 作用 |
| --- | --- | --- |
| `Start.cmd` | `node tracker.mjs run` | 启动采集。终端命令在前台运行，按 Ctrl+C 停止。 |
| `Status.cmd` | `node tracker.mjs status` | 查看本地快照、心跳和下次查询时间，不发起账户查询。 |
| `Export.cmd` | `node tracker.mjs export` | 将 CSV 写入 `exports/` 下按时间命名的文件夹。 |
| `Stop.cmd` | `node tracker.mjs stop` | 请求停止当前配置的采集器，可通过状态窗口确认。 |
| — | `node tracker.mjs import` | 停止后台后，离线补录本机日志。 |
| — | `node --test tests.mjs` | 用合成数据运行离线测试。 |

采集器每分钟检查 JSONL 和 Zstandard 压缩日志。过去 15 分钟有本机用量时，约每 5 分钟查询一次账户额度，否则约每 30 分钟一次。临近重置时可能额外查询。休眠和断网可能导致采样缺口。

### 配置与隐私

- **CLI 查找**依次使用 `TRACKER_CLI`、Windows 应用包和 PATH 中的 `codex.exe`。遇到 `cli_missing`，将 `TRACKER_CLI` 设为可信官方程序的绝对路径。遇到 `login`，请重新登录。完成后重启采集器。
- **存储位置**默认读取 `~/.codex/sessions`，数据库为项目根目录下的 `tracker.sqlite`。数据库滚动保留 30 天，CSV 需手动清理。
- **多账户**请为每个账户使用独立且已登录的 `CODEX_HOME` 绝对路径。自定义目录的数据分别保存在 `profiles/` 下。启动、停止、查看和导出须使用同一环境。在同一配置内切换账户可能混合历史。旧版数据库不会自动合并。
- **分享前**请注意，官方 CLI 负责登录和联网查询。GPTtracker 不向模型发送提示词，也不保存聊天正文，但用量时间和导出文件可能暴露活动规律。请勿分享整个工作目录。详见[隐私说明](PRIVACY.md)和[安全反馈](SECURITY.md)。

### 如何解读导出数据

| 文件 | 含义 |
| --- | --- |
| `windows.csv` | 账户快照。独立查询标为 `rpc`，本机日志附带的快照标为 `log`。`delta_pp` 是净消耗百分点。遇到重置、回补或超过 35 分钟的间隔时可能留空。 |
| `costs.csv` | 本机 Token 增量。输入已含缓存，输出已含推理。`standard_usd` 按标准 API 费率估算，不能用来计算订阅实际扣费。 |
| `health.csv` | 查询、错误及时间间隔事件。对比休眠前后的样本时请检查 `clock_gap`。 |

估价基准为 2026 年 12 月 17 日的标准费率，覆盖 [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra)、[GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra) 和 [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)。单次输入超过 272,000 Token 时采用长上下文费率。无法可靠估价时金额留空。额度百分比有取整误差。

独立社区项目，与 OpenAI 无隶属关系。[开发指南](AGENTS.md) · [路线图](ROADMAP.md) · [更新记录](CHANGELOG.md) · [MIT 许可证](LICENSE)
