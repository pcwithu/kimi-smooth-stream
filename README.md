# Kimi Code 丝滑流式输出补丁（kimi-smooth-stream）

给 Kimi Code 桌面版（Windows）加上更平滑的流式回复效果：回复正文和思考过程文字都按可调节奏逐字显现，新出现的字带柔和渐入，同时自动管理思考块的展开/折叠。

全部是本地 Node.js 脚本：不联网、不收集数据、不装插件、不占后台进程、不花模型 token，自动备份原版，可一键还原。

## 功能

- **丝滑流式输出**：回复正文和思考过程文字按固定节奏逐字显现；输出很快时自动提速追赶，不拖尾。
- **柔和渐入**：新显现的字符约 150 ms 从浅到深出现。
- **不改页面文字**：DOM 里始终是完整文本，只把还没轮到的字符用 CSS Custom Highlight 变透明；复制、搜索、历史记录都不受影响。
- **思考块管理**：输出中可自动展开/折叠，完成后可保持展开或自动折叠；手动点过的思考块不再被自动干预。
- **底部跟随修复**：自动切换已结束的思考块后，如果视角原本贴在底部，会拉回底部继续跟随新内容。
- **设置面板**：`Alt+Shift+S` 打开，改动即时生效并保存。

## 系统要求

- Windows，已安装 Kimi Code 桌面版
- Node.js（终端能运行 `node --version` 即可；没有的话去 https://nodejs.org 装 LTS 版）

## 安装

1. 下载本仓库（点 Code → Download ZIP，或 `git clone`）；也可以到 Releases 页面下载打包好的 `kimi-smooth-stream.zip`。
2. **完全退出 Kimi Code**（右下角托盘图标也要退出，确保任务管理器里没有 Kimi Code 进程）。
3. 打开终端，进入本文件夹，运行：

   ```bash
   node install.mjs
   ```

   看到 `"ok": true` 和 `"sha256After"` 即成功。脚本写入前会先在临时副本上做 `node --check` 语法校验，校验不通过不会改动 `boot.js`。

4. 重新启动 Kimi Code，发一条消息验证：回复文字按节奏逐字显现；按 `Alt+Shift+S` 可以看到"丝滑流式输出"设置面板。

安装脚本会自动查找 Kimi Code 安装目录下的 `resources\desktop-dist\boot.js`（依次尝试 `D:\Agents\Kimi Code`、`C:\Agents\Kimi Code`、`D:\Kimi Code`、`C:\Kimi Code`、`E:\Kimi Code`、`F:\Kimi Code`、`%LOCALAPPDATA%\Programs\Kimi Code`、`Program Files\Kimi Code`）。原版自动备份到 `%USERPROFILE%\.kimi-code\kimi-smooth-stream-backup\boot.js`。

### 安装目录不在默认位置

先找到有 `Kimi Code.exe` 的安装目录，设置环境变量后再运行（把路径换成实际路径）：

```bat
:: cmd
set KIMI_DESKTOP_DIST=C:\你的路径\Kimi Code\resources\desktop-dist
node install.mjs
```

PowerShell 用 `$env:KIMI_DESKTOP_DIST='...'`。

## 使用

按 `Alt+Shift+S` 打开/关闭设置面板（面板在窗口右上角，也可以点右上角 × 关闭）：

| 选项 | 取值 | 说明 |
|---|---|---|
| 启用 | 开 / 关 | 总开关 |
| 平滑节奏 | 实时 / 均衡 / 丝滑 | 实时＝关闭平滑，按 Kimi 原始速度显示；均衡＝基础 130 字/秒；丝滑＝基础 65 字/秒（默认）。输出很快时会自动提速追赶 |
| 渐入效果 | 开 / 关 | 新显现的字符约 150 ms 从 33% 到 95% 柔和渐入 |
| 思考（输出中） | 展开 / 折叠 | 思考内容正在输出时默认展开还是折叠 |
| 思考（完成后） | 保持展开 / 自动折叠 | 思考结束后是否自动收起 |
| 减弱动画 | 跟随系统 / 强制平滑 / 强制关闭 | 系统开启"减弱动态效果"时的处理方式 |

设置存在 `localStorage['kimi-smooth-stream:v1']`，即时生效并保存。

`window.__kimiSmoothStream` 提供脚本接口：`version`、`settings`、`set(patch)`、`togglePanel()`、`stats()`。

## 还原

在本文件夹运行：

```bash
node restore.mjs
```

只移除 `boot.js` 里本补丁的标记块，不影响其它补丁（如 `kimi-usage-patch`）。想直接还原到首次安装前的备份，运行 `node restore.mjs --from-backup`（会覆盖整个 `boot.js`，之后装过的其它 boot.js 补丁也会被一起还原掉）。

## 与其它 boot.js 补丁共存

本补丁只读写自己的一对标记块 `/*==kimi-smooth-stream:start==*/` … `/*==kimi-smooth-stream:end==*/`，脚本以分号开头、追加在 `boot.js` 末尾。可以和 `kimi-usage-patch` 等同样向 `boot.js` 追加标记块的补丁同时使用；重复运行 `node install.mjs` 是幂等的（先剥离旧块再写入新块）。

## Kimi Code 更新后

Kimi Code 自动更新会覆盖 `boot.js`，补丁会失效。更新后重新运行一次 `node install.mjs` 即可。

## 工作原理

Kimi 的 markstream 渲染器本身已经按约 20 fps 批量提交流式内容。本补丁不改写 DOM 文本：每个正在输出的 `.markdown-renderer`（回复正文）和 `.think-text`（思考块 `<pre>`）维护一个字符游标，已显现的字符正常显示，尚未显现的字符通过 CSS Custom Highlight 变透明；每帧按"基础速度"和"积压字数 / tau"中的较大值推进游标，空闲后自动收尾。只有 Kimi 自己提交新批次时页面高度才会变化。

流式判定只看最后两个 `.a-msg` 内的 `.markdown-renderer` / `.think-text`；页面载入后的静默期、切换会话、同批出现多个新作用域、单批增长超过 1200 字等非流式场景直接完整显示，历史消息不重放动画。

## 兼容性与注意事项

- 只在 Windows + 当前版本 Kimi Code 上测试过；其他版本可能不兼容。
- 只作用于回复正文（`.markdown-renderer`）与思考过程文本（`.think-text`），按钮、无障碍隐藏文本等界面文字不参与，历史消息不重放动画。
- 单批新增超过 1200 字的整段重建（例如切换会话、重试、回看历史）直接显示完整内容，不播放动画。
- 补丁修改的是 Kimi Code 安装目录下的 `boot.js`，请自行评估风险；用 `restore.mjs` 可随时还原。
- 备份在 `%USERPROFILE%\.kimi-code\kimi-smooth-stream-backup\`，不要删除。
- 本地开发用的测试脚本（含本机路径与会话 ID）不随仓库发布。

## 让 AI 帮你安装

把本仓库/压缩包解压后，对 Kimi Code 或其他 AI 助手说：

> 请阅读 `给AI的安装说明.md`，按步骤帮我安装 Kimi Code 丝滑流式输出补丁。

## 文档

- `使用说明.txt` —— 详细安装/使用/还原/常见问题
- `给AI的安装说明.md` —— 给 AI 助手的安装指引
- `更新日志.txt` —— 全部版本迭代记录

## License

MIT，见 `LICENSE`。
