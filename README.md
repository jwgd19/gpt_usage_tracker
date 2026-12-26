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
| `Report.cmd` | `node report.mjs` | Generate a private offline dashboard and two window reconciliation CSVs. The Windows launcher also opens the dashboard. |
| `WebToken.cmd` | `node tracker.mjs web-token` | Show the local loopback URL and auth token for the Chrome extension (`web-token rotate` to regenerate). |
| `EnableAutoStart.cmd` | `node tracker.mjs autostart enable` | Register an optional current-user Windows Scheduled Task (25s logon delay, hidden, no admin required, unlimited runtime). |
| `DisableAutoStart.cmd` | `node tracker.mjs autostart disable` | Remove the Windows auto-start Scheduled Task without deleting local data. |
| `Stop.cmd` | `node tracker.mjs stop` | Request shutdown for this profile. Check status to confirm. |
| — | `node tracker.mjs import` | Import local logs offline after stopping the collector. |
| — | `node --test tests.mjs` | Run offline tests with synthetic data. |

The command-line status messages are in Chinese. The collector checks JSONL and Zstandard-compressed logs every minute. It polls account limits about every five minutes if local usage was recorded in the last 15 minutes, otherwise every 30 minutes. It may take an extra reading near a reset. Sleep and network outages can leave gaps.

### Configuration and privacy

- **CLI discovery.** GPTtracker checks `TRACKER_CLI`, the Windows app package, then `codex.exe` on PATH. For `cli_missing`, set `TRACKER_CLI` to the absolute path of a trusted official executable. For `login`, sign in again. Restart the collector after either change.
- **Storage.** The default source is `~/.codex/sessions`. The database is `tracker.sqlite` in the project folder. Usage, web events, official history and quality evidence are retained until manual removal. Routine health records and inactive cursors expire after 30 days. Local log scans still look back 30 days. CSV exports remain until you remove them.
- **Multiple accounts.** Use a separate signed-in `CODEX_HOME` with an absolute path for each account. Custom homes use separate directories under `profiles/`. Use the same environment for all commands. Switching accounts within one home can mix their histories. Older databases are not merged automatically.
- **Optional Chrome web marker (`extension/`).** When running, the collector listens on `127.0.0.1:47821` (override with `TRACKER_WEB_PORT`, or set `off` to disable) with a per-profile random token stored in `web-bridge.token`. Load `extension/` as an unpacked Chrome MV3 extension at `chrome://extensions`, double-click `WebToken.cmd`, and paste the token into the extension popup. Refresh any already-open ChatGPT tabs after loading so the page detector attaches. It detects generation through stop-button changes and minute heartbeats. Lost coverage can produce `unknown`. `web_idle` only means no web generation was observed in monitored Chrome tabs; mobile apps, other browsers, incognito tabs, or UI changes are outside its scope, and raw `web_events` counts should not be treated as exact turn counts when the same chat is open in multiple tabs.
- **Usage history (on by default once paired).** With the same account and workspace in Chrome and Codex, open [Usage → Analytics](https://chatgpt.com/settings/usage?tab=analytics). The extension observes only the page’s own window history fetch. No extra account requests. Check the popup for last sync, source cutoff and coverage. Refresh if the page used cached data. Turning off history clears pending history batches and leaves activity markers enabled. See [Privacy](PRIVACY.md).
- **Upgrade to 0.2.0.** Stop the old collector, wait for shutdown, and back up the data directory before opening the new version. Start the new collector, reload the unpacked extension and refresh existing ChatGPT tabs. The first database open upgrades the schema to v3. Keep the entire project together, including `extension/history-schema.mjs`.
- **Sharing.** The official CLI handles authentication and contacts OpenAI. GPTtracker does not send model prompts or store chat text. Usage timestamps and exports can reveal activity patterns. Do not share the entire working folder. See [Privacy](PRIVACY.md) and [Security](SECURITY.md).

### Window reconciliation

Run `Report.cmd` after syncing Usage → Analytics. The standalone report reads the selected profile's existing v3 database in a read-only transaction. It works while the collector is running and makes no account requests. Look in `exports/report-…/` for `report.html`, `reconciliation_5h.csv` and `reconciliation_weekly.csv`. Re-run to refresh. Reports contain private usage patterns and should stay local.

Select a bar to inspect the window, its coverage and the local workload. Official history may lag behind RPC readings. The report uses the latest revision and counts local events from the start up to, but excluding, the earlier of the window end and source cutoff. The five-hour Astra comparison uses the desktop share as a proxy and compares fixed weights against the API estimate. It cannot identify a plan's billing rule or prove exclusive Codex use.

### Reading the exports

| File | Interpretation |
| --- | --- |
| `windows.csv` | Account snapshots from direct queries (`rpc`) and local logs (`log`). `delta_pp` measures net percentage points used. Resets, recoveries, and gaps over 35 minutes can leave it blank. `web_status` is `web_idle` (no generation observed in monitored Chrome tabs with continuous live heartbeats), `web_active`, or `unknown` (offline/delayed/gap). |
| `costs.csv` | Local token increments. Input includes cached tokens and output includes reasoning. `standard_usd` estimates equivalent standard API cost. It cannot predict subscription deductions. |
| `web_events.csv` | Minimal ChatGPT web activity markers (`gen_start`, `gen_end`, `gen_cancel`, `heartbeat`) with ephemeral random tab/run IDs. |
| `official_windows.csv` | Latest revision per window length and start. Times in Unix milliseconds. 100 basis points = 1 percentage point. Check overlap, reset, completeness and approximation flags. |
| `official_breakdowns.csv` | Join within the same export by `snapshot_id`. Compare dimensions individually. Never sum across them. |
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
| `Report.cmd` | `node report.mjs` | 生成离线看板与两份对账 CSV。双击启动器还会打开报告。 |
| `WebToken.cmd` | `node tracker.mjs web-token` | 查看供 Chrome 插件填写的本机地址与随机密钥（加 `rotate` 可重新生成）。 |
| `EnableAutoStart.cmd` | `node tracker.mjs autostart enable` | 可选：为当前 Windows 用户注册开机静默自启任务（登录后延迟 25 秒、不弹黑框、无需管理员、不限运行天数、电池可用）。 |
| `DisableAutoStart.cmd` | `node tracker.mjs autostart disable` | 一键取消开机自启任务，不影响本地数据。 |
| `Stop.cmd` | `node tracker.mjs stop` | 请求停止当前配置的采集器，可通过状态窗口确认。 |
| — | `node tracker.mjs import` | 停止后台后，离线补录本机日志。 |
| — | `node --test tests.mjs` | 用合成数据运行离线测试。 |

采集器每分钟检查 JSONL 和 Zstandard 压缩日志。过去 15 分钟有本机用量时，约每 5 分钟查询一次账户额度，否则约每 30 分钟一次。临近重置时可能额外查询。休眠和断网可能导致采样缺口。

### 配置与隐私

- **CLI 查找**依次使用 `TRACKER_CLI`、Windows 应用包和 PATH 中的 `codex.exe`。遇到 `cli_missing`，将 `TRACKER_CLI` 设为可信官方程序的绝对路径。遇到 `login`，请重新登录。完成后重启采集器。
- **存储位置**默认读取 `~/.codex/sessions`，数据库为项目根目录下的 `tracker.sqlite`。用量、网页事件、官方历史和关键质量记录长期保留。普通健康记录与过期游标保留 30 天，本机日志仍只回看 30 天。CSV 需手动清理。
- **多账户**请为每个账户使用独立且已登录的 `CODEX_HOME` 绝对路径。自定义目录的数据分别保存在 `profiles/` 下。启动、停止、查看和导出须使用同一环境。在同一配置内切换账户可能混合历史。旧版数据库不会自动合并。
- **可选 Chrome 网页活动标记（`extension/`）**采集器运行时默认在 `127.0.0.1:47821` 启动仅限本机的接收窗口（可用 `TRACKER_WEB_PORT` 改端口或设为 `off` 关闭），并在各自数据目录生成独立随机密钥 `web-bridge.token`。在 Chrome 打开 `chrome://extensions` 开启开发者模式并“加载已解压的扩展程序”指向 `extension/`，双击 `WebToken.cmd` 复制密钥填入插件弹窗即可；加载后请刷新已打开的旧 ChatGPT 标签页以挂载页面检测。扩展通过停止按钮变化和每分钟心跳判断网页活动，覆盖不足可能标为 `unknown`。`web_idle` 仅表示受监测的 Chrome 标签页未观察到网页生成，不能排除手机 App、其他浏览器、无痕窗口或网页改版的影响；同一对话在多标签打开时，原始 `web_events` 条数也不代表精确生成次数。
- **官方历史同步**配对后默认开启。确认网页和 Codex 账号及工作区一致，打开 [Usage → Analytics](https://chatgpt.com/settings/usage?tab=analytics)。扩展仅观察页面已有的窗口历史请求，不额外查询账户。弹窗显示最近入库、官方截止时间和覆盖状态。缓存命中可能没有新请求，可刷新页面。关闭开关会清空未发送的历史，网页活动标记继续工作。
- **升级至 0.2.0** 先停止旧采集器，等待退出，备份数据目录。保留完整项目（含 `extension/history-schema.mjs`），再启动新版、在 Chrome 扩展管理页重新加载扩展并刷新已有 ChatGPT 标签。新版首次打开数据库时自动升级到 v3。旧版已清理的数据无法凭空恢复。
- **分享前**请注意，官方 CLI 负责登录和联网查询。GPTtracker 不向模型发送提示词，也不保存聊天正文，但用量时间和导出文件可能暴露活动规律。请勿分享整个工作目录。详见[隐私说明](PRIVACY.md)和[安全反馈](SECURITY.md)。

### 窗口对账与离线看板

3B-1.2 在报告层处理时间漂移，原始快照和常规历史导出保持原样。只归并相同周期内孤立的一对正常时长窗口，要求起点和终点差均在双方容差以内（最多 60 秒），官方数据截止不同，且未在同一批历史中并存。保留截止较新的窗口，CSV 的 `prior_snapshot`、`prior_start` 和 `shift_ms` 便于回查。归并属于推断，其余重叠继续复核。

活动段以本机首末 Token 增量为界，两端各扩展 150 秒或更大的官方边界容差，限制在已观测窗口内。它是活动时间的估计。活动段网页心跳缺失或活跃仍限制候选，段内中断与日志错误需复核。批次覆盖为否和整窗网页覆盖不足仍记在 `context_notes`，另查本窗是否有覆盖起点、完整记账和 RPC 等证据。缺失的批次标志仍保守处理。

3B-1.3 保留整窗 `rpc_max_gap_min` 用于诊断。活动段必须至少有一次 RPC，`active_rpc_max_gap_min` 包含活动段两端。同一窗口内还需有严格早于首条、晚于末条 Token 增量的最近快照。`rpc_before_activity` 和 `rpc_after_activity` 记录其 UTC 毫秒时间。两快照之间的最大实际采样间隔 `rpc_bracket_max_gap_min` 与活动段最大间隔都不能超过 35 分钟。期间不能跨中断、出现用量回落或缺失重置时间，重置时间相差最多 5 秒。整窗重置冲突与 Token 边界保护仍有效。活动段及前后快照范围以外的停机只作标注。

4B 在 5 小时页展示纯 6.3 Astra 的每日趋势和可点击散点。可切换加权 Token、桌面扣点、每 1% 效率。7 日基准按前七个本地自然日的工作量合计除以扣点合计，不含当日，可使用范围外历史，使用相同质量筛选。至少三个有效日才计算，偏离为当日效率相对该基准的变化。没有扣点的日期不参与基准。来源份额独立汇总已结束、记账完整、来源对齐且无重叠的窗口，不要求有本机 Token。未做倍率校准或自动预警。

如果候选为零，先在对账 CSV 中筛选 `events > 0`，再按 `bucket` 和 `reasons` 查看每窗的全部限制。`active_rpc_ok` 和 `active_rpc_reason` 只说明 RPC 检查结果。探索样本可以绘图。活动段网页心跳完整只能说明该段的网页覆盖情况，无法补足账户采样。多个限制可能同时出现，不能把原因计数相加当成窗口数。

在 Chrome 打开 Usage → Analytics 同步历史，然后双击 `Report.cmd`。命令行也可用 `node report.mjs` 或 `npm run report`。报告只读当前配置已有的 v3 库，不执行导入、迁移或账户查询。采集器可以继续运行。每次生成一个独立的 `exports/report-…/` 目录，打开旧文件不会自动刷新。

- `report.html` 在本地浏览器打开。切换五小时和周窗口，选择使用端、模型、发起方式或会话来源。点击柱形或表格行查看同窗 RPC、Token、网页活动和质量标记。首屏数量按全部历史统计，图表和长上下文对照使用所选范围，状态筛选只影响明细表。
- `reconciliation_5h.csv` 和 `reconciliation_weekly.csv` 每个逻辑窗口各一行。时间戳为 UTC 毫秒，报告按浏览器本地时区显示。按最新修订从起点算到窗口终点和官方截止中较早者，含起点、不含终点。分组列为 JSON 基点映射，各自独立核对。空值表示未知。心跳覆盖率、缓存比、长上下文工作量占比以 0 到 1 表示。边界容差已知时，`inner_work` 和 `outer_work` 分别收窄、放宽窗口两端，同时不越过官方截止。
- 先检查窗口重叠、重置冲突、来源分项误差和采集中断，再区分证据不足的展示或探索样本。状态只作筛查，所有窗口仍可复核。网页活动通过现有分类器判断，覆盖率由实时心跳估计，二者相互独立。
- 速度优先保留本轮明确的 `turn_context.service_tier`，也支持同一会话中先于 Token 生效、模型与推理档一致的 `thread_settings_applied.thread_settings.service_tier`。两者冲突或都无有效证据时留空。`default` 表示客户端默认档，无法据此确认服务端实际执行速度。
- 需要补历史速度时，运行 `node repair-speed.mjs` 只读预览。停止采集器后运行 `node repair-speed.mjs --apply`，完成后重新启动。工具先在当前数据目录的 `exports/speed-backup-*/` 生成并校验完整 SQLite 备份，再给原始日志逐字段匹配的空速度记录补值，并在读取位置一致时补齐相关游标的速度状态。备份包含私有数据，请勿上传。
- 分析规则 3B.1.1 检查本机单模型窗口的桌面扣点是否超过该模型全端总量。允许误差取 1 基点和桌面扣点的 1% 中较小者。这是本地筛查规则。模型缺失、合计不符或超限时在 CSV 的 `model_conflict` 中给出原因，保留原始数据但排除效率计算。纯桌面多模型拆算还要求双方有正值的模型集合一致。
- 每日加权 Token = `fixed_work × 125000`，即未缓存输入 + 0.05 × 缓存输入 + 5 × 输出。按所选 5 小时窗口的本地开始日归组，合计加权 Token 除以同组桌面扣点得到每 1% 对应的工作量。默认包含候选和探索样本，可单独切换是否纳入采集中断窗口。无匹配或分母为零时不计算比值。
- `fixed_work` 仅对 GPT-6.3 Astra 采用每百万未缓存输入、缓存输入和输出 8、0.4、40 的固定权重。与 `api_usd` 分列，后者沿用原有估价。两种口径均不另加推理 Token，缓存写入未报告时按现有估价假设计算并标记，明确有额外写入或缺失缓存输入时不做估价。桌面扣点只使用 `desktop_app`，不将未知来源分给定时任务。对照图按总扣点除以总工作量，仅用于检验计量假设。

### 如何解读导出数据

| 文件 | 含义 |
| --- | --- |
| `windows.csv` | 账户快照。独立查询标为 `rpc`，本机日志附带的快照标为 `log`。`delta_pp` 是净消耗百分点。遇到重置、回补或超过 35 分钟的间隔时可能留空。`web_status` 根据实时心跳标出 `web_idle`（受监测 Chrome 连续在线且未观察到网页生成）、`web_active`（观察到网页生成）或 `unknown`（断线/延迟补发/缺口）。 |
| `costs.csv` | 本机 Token 增量。输入已含缓存，输出已含推理。`standard_usd` 按标准 API 费率估算，不能用来计算订阅实际扣费。 |
| `web_events.csv` | 极简网页活动标记（`gen_start`、`gen_end`、`gen_cancel`、`heartbeat`）及内存级随机临时标签/运行编号。 |
| `official_windows.csv` | 按窗口长度和起点取最新修订。时间为 Unix 毫秒，100 基点等于 1 个百分点。请检查覆盖、近似、记账完整性和复核标志。 |
| `official_breakdowns.csv` | 在同次导出内按 `snapshot_id` 关联。来源、模型、发起方式、会话来源分别统计，不能跨维度相加。 |
| `health.csv` | 查询、错误及时间间隔事件。对比休眠前后的样本时请检查 `clock_gap`。 |

官方历史与实时快照分开保存。先按官方截止时间，再按观察时间选取版本。提前重置可能改变结束时间。起点变动造成的重叠标为 `overlap_review=1`。窗口内 RPC 重置时间存在明显差异时 `reset_review=1`，无可比样本留空。复核标记不能判定账户身份。分组状态区分有数据（present）、空（empty）、缺失（missing）、无效（invalid）。Unknown 不能直接归给定时任务，桌面用量也不保证全由本机 Codex 产生。

估价基准为 2026 年 12 月 17 日的标准费率，覆盖 [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra)、[GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra) 和 [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol)。单次输入超过 272,000 Token 时采用长上下文费率。无法可靠估价时金额留空。额度百分比有取整误差。

独立社区项目，与 OpenAI 无隶属关系。[开发指南](AGENTS.md) · [路线图](ROADMAP.md) · [更新记录](CHANGELOG.md) · [MIT 许可证](LICENSE)
