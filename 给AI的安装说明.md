# 给 AI 助手的安装说明：Kimi Code 丝滑流式输出补丁

你正在帮用户给 Windows 上的 Kimi Code 安装一个本地补丁（当前目录就是补丁根目录，含
`install.mjs`、`restore.mjs`、`src/smooth-stream.js`）：

- 补丁功能：让回复正文和思考过程文字平滑逐字显现、新字柔和渐入；自动管理思考块展开/折叠；
  修复自动切换思考块后页面停在思考区不跟随的问题。
- 做法：在 `resources/desktop-dist/boot.js` 末尾追加一段带标记块
  （`/*==kimi-smooth-stream:start==*/` … `/*==kimi-smooth-stream:end==*/`）的脚本，
  不改页面文字，可完整移除。

补丁不改任何配置、不联网、不收集数据、不装插件、不占后台进程。

## 环境要求
- Windows，已安装 Kimi Code
- Node.js（终端能运行 `node --version` 即可；没有的话先让用户安装 Node.js LTS）

## 步骤
1. 确认当前目录里有 `install.mjs`、`restore.mjs`、`src/smooth-stream.js`。
2. 请用户完全退出 Kimi Code（包括托盘图标）。可以用 `tasklist | findstr /i "Kimi Code"` 检查，
   仍有进程就请用户自己退出，不要强杀正在工作的会话。
3. 在当前目录运行 `node install.mjs`。
   - 成功输出包含 `"ok": true`、`"bootPath"`、`"bytesBefore"`、`"bytesAfter"` 和 `"sha256After"`。
   - 脚本写入前会在临时文件上做 `node --check` 语法校验，校验失败会直接退出且不改动 `boot.js`。
   - 如果提示"找不到 Kimi Code 的 resources/desktop-dist"：让用户找到有 `Kimi Code.exe`
     的安装目录，然后设置环境变量再运行（把路径换成实际路径）：
     - cmd：`set KIMI_DESKTOP_DIST=安装目录\resources\desktop-dist` 然后 `node install.mjs`
     - PowerShell：`$env:KIMI_DESKTOP_DIST='安装目录\resources\desktop-dist'` 然后 `node install.mjs`
   - 如果提示写入失败：请用户完全退出 Kimi Code 后重试；如果 Kimi Code 装在
     `C:\Program Files` 下，需要用管理员权限打开终端。
4. 可选验证：对输出里的 `bootPath` 运行 `node --check "<boot.js 路径>"`，应无输出且退出码为 0。
5. 请用户重新启动 Kimi Code，发一条消息，验证：
   - 回复正文和思考过程文字都按节奏逐字显现，新字有柔和渐入；
   - 按 `Alt+Shift+S` 能打开"丝滑流式输出"设置面板；
   - 思考块按默认设置（输出中展开、完成后保持展开）显示，输出时页面继续跟随到底部。
6. 如果 Kimi Code 出现异常或用户想撤销：在当前目录运行 `node restore.mjs`
   （只移除本补丁的标记块，不影响其它补丁）。只想还原首次安装前的备份时用
   `node restore.mjs --from-backup`（会覆盖整个 `boot.js`，先确认用户没有装其它 boot.js 补丁）。

## 注意
- 原版备份在 `%USERPROFILE%\.kimi-code\kimi-smooth-stream-backup\boot.js`，不要删除。
- `install.mjs` 只读写 `boot.js` 里自己的一对标记块，重复运行是幂等的；
  如果 `boot.js` 里已有其它补丁块（例如 kimi-usage-patch 的 `/* KIMI_USAGE_UI_PATCH_START */`），
  保留它们，不要删除或重写。
- Kimi Code 自动更新会覆盖 `boot.js`，更新后重新运行一次 `node install.mjs` 即可。
- 只允许改动 `resources/desktop-dist/boot.js`；不要改用户的 `config.toml`，
  不要卸载或重装 Kimi Code。
- 安装脚本支持 `--dry-run`：只输出目标路径和改前改后字节数，不写入。
- 详细版本历史见 `更新日志.txt`，使用说明见 `使用说明.txt`。

## 给用户的完成回复模板
- 已完成：Kimi Code 丝滑流式输出补丁 v2.1.1 已安装（已备份原版）。
- 验证方式：重启 Kimi Code 后发一条消息，看回复正文和思考过程文字是否按节奏逐字渐入；按 Alt+Shift+S 打开设置面板。
- 异常处理：在补丁目录运行 `node restore.mjs` 可移除补丁并还原原版。
