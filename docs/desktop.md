# Tauri 桌面版

leeroboer 桌面版采用 Tauri v2 + FastAPI sidecar。前端仍复用 `frontend/`，Python 后端通过 PyInstaller 打包为单个可执行文件并由 Tauri 自动启动。

## 本地优先行为

- 桌面运行时默认连接 `http://127.0.0.1:17832`。
- SQLite 数据库保存在操作系统的应用数据目录中，文件名为 `leeroboer.db`。
- Windows 的典型路径为 `%APPDATA%\io.github.leeyobo.leeroboer\leeroboer.db`；实际路径由 Tauri 的 `app_data_dir` 决定。
- 浏览器/PWA 仍默认连接 `http://localhost:8000`，原有自托管方式不受影响。
- 用户在“服务器设置”中配置远程地址后，仍可切换到远程后端。
- 自动备份默认保存在应用数据目录的 `backups/` 子目录中；“设置 → 备份与恢复”可以管理恢复点、查看当前路径和选择新的备份目录。

目前桌面版已经实现本地数据库、自动快照、安全恢复与桌面进程生命周期；本地与远程服务器的双向增量同步属于下一阶段。

## 桌面窗口等比缩放

- 拖动普通窗口的边框或四角时，文字、按钮、侧栏和画布随窗口统一等比缩放；保留完整桌面排版，不因窗口变窄而把图形工具挤成两排。中英文使用同一规则，原有英文局部尺寸比例保留。
- 以配置中的 1440 × 900 桌面尺寸为排版基准，横纵方向使用同一个缩放系数；窗口长宽比改变时，多出的空间由原有布局填充，不拉伸文字或图标。
- 最大化和全屏仍使用原来的 100% 页面比例；恢复普通窗口后自动恢复相应比例。切换语言或重新加载页面后也会同步窗口比例。
- 这是桌面界面缩放，与下方的故事地图视距相互独立，不修改章节正文或节点坐标；浏览器/PWA 的响应式布局不变。

## 故事地图视距

- 鼠标位于故事地图画布时，按住 Ctrl 向上滚动滚轮放大、向下滚动缩小；以鼠标所在位置为中心，范围为 25%–250%。仅缩放地图，不改变工具栏或正文的字号。
- 左下角的减号、加号也可调整视距；点击中间的百分比恢复 100%，保持当前查看位置。
- 不按 Ctrl 时滚轮仍平移画布，节点拖动、Shift 框选、连线与画布导航仍可正常使用。“回到中心”保留当前缩放比例。
- 同一次打开作品期间，切换不同故事地图会分别保留各自的视距和位置；缩放不会修改节点数据或章节正文。

## 自动快照与安全恢复

- 每次桌面应用启动创建一个启动快照；每天与每周各保留独立恢复点。
- 在“备份与恢复”标题栏可分别开启或关闭定时备份、输入/修改事件备份。定时备份可以按分钟、小时或天设置周期；成功保存编辑后静默 2 秒会创建写作恢复点，短时间连续修改会合并。两种自动备份独立运行；启动快照可单独关闭，恢复和导入等危险操作前仍会创建保护快照。
- 删除章节、故事卷、地图、节点、连线、便签或清空画布前，会自动创建操作前保护快照。批量删除触发的连续请求会合并为一个恢复点，避免反复复制大型数据库。
- 自动保留最近 20 个写作自动备份、10 个启动/操作前快照、7 个每日快照和 4 个每周快照。
- 手动备份与“恢复前保护快照”不会被保留策略自动删除，只能由用户在备份中心删除。
- 每份快照通过 SQLite `integrity_check` 检查；损坏的备份不能恢复。
- 恢复前先创建当前数据库的保护快照，再在互斥锁内原子替换数据库文件。恢复失败不会覆盖当前数据库。

Windows 的典型备份路径为 `%APPDATA%\io.github.leeyobo.leeroboer\backups`，以 Tauri 实际返回的 `app_data_dir` 为准。修改备份位置后，设置保存在数据库旁的 `backup-settings.json` 中；已有快照会复制到新目录，并在新位置立即创建保护快照。

## 环境要求

- Node.js 20 或更高版本；
- Rust stable 与 Cargo；
- Python 3.8 或更高版本；
- Windows WebView2（Windows 10/11 通常已安装）；
- Windows 安装包构建需要 NSIS，Tauri 会按官方流程处理相关工具。

## 安装依赖

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend\requirements-desktop.txt
npm install
```

Rust 推荐通过 [rustup](https://rustup.rs/) 安装。安装后重新打开终端，并确认：

```powershell
rustc --version
cargo --version
```

## 开发运行

```powershell
npm run desktop:dev
```

命令会依次生成桌面图标、构建当前 Rust target 对应的 Python sidecar，然后启动 Tauri 开发窗口。

## 构建 Windows 安装包

```powershell
npm run desktop:build
```

每次成功构建后，都会在项目根目录的 `installers/` 中生成独立安装包，文件名包含版本号、架构和本地时间戳，例如 `leeroboer_0.2.4_x64_20261208-223045-123-setup.exe`。即使版本相同，也会保留旧包、不覆盖历史安装包。

Tauri 的原始 NSIS 输出仍位于 `src-tauri/target/release/bundle/nsis/`。如需单独留档已有构建，可运行 `npm run desktop:archive`；该命令只复制现有安装包，不重新编译。留档脚本可用 `node --test scripts/tests/*.test.cjs` 验证。

## 单独构建或诊断 sidecar

```powershell
python scripts/build_sidecar.py
python scripts/build_sidecar.py --console
```

`--console` 仅用于诊断后端启动问题，正式构建不应使用。构建产物会复制到 `src-tauri/binaries/lee-backend-<target-triple>`，该二进制文件不会提交到 Git。

## 进程与安全边界

Tauri 启动时执行以下流程：

1. 创建应用数据目录；
2. 将 `LEE_DATABASE_PATH` 指向该目录中的 `leeroboer.db`；
3. 将 `LEE_BACKUP_DIR` 指向该目录中的 `backups`，并启用桌面自动快照；
4. 启动绑定到 `127.0.0.1:17832` 的 FastAPI sidecar；
5. 前端等待本地 API 可用后再载入作品；
6. 桌面窗口退出时终止 sidecar。

服务只监听回环地址，不直接暴露到局域网。远程服务器地址和 API Key 仍只保存在当前桌面 WebView 的本地存储中。

## 桌面稳定性

- **单实例**：启动时占用回环端口 `17831` 作为实例锁；再次启动会提示“已在运行”并退出，避免两个后端同时写同一个数据库。
- **端口处理**：优先使用 `17832`。如果被上次残留的 leeroboer 后端占用，会先用启动令牌请求它优雅退出，仍不退出则强制结束；如果被其他程序占用，则在 `17833`–`17852` 中选一个空闲端口。前端通过 `get_backend_port` 取得实际端口。
- **崩溃自动重启**：后端意外退出时，桌面壳按 0.5 秒递增的间隔自动重启，1 分钟内最多 5 次，超过则停止并提示。前端显示“正在自动重启”，恢复后继续；重启期间的读取请求会自动重试。
- **优雅退出**：退出应用时先请求 `POST /api/desktop/shutdown`，后端做退出快照后自行停止，超时才强制结束，避免残留进程占用端口或数据库。该接口只在桌面模式启用，需要每次启动生成的随机令牌（环境变量 `LEE_SHUTDOWN_TOKEN`，并保存在数据目录的 `backend.token`），网页无法触发。
- **日志**：写入应用数据目录的 `logs/`：`desktop.log`（桌面壳：启动、端口、重启、退出）、`backend.log`（后端，滚动保留 3 份）、`crash.log`（解释器级崩溃）。设置里的“打开日志文件夹”可直接打开。
