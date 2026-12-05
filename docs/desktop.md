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

## 自动快照与安全恢复

- 每次桌面应用启动创建一个启动快照；每天与每周各保留独立恢复点。
- 在“备份与恢复”标题栏可分别开启或关闭定时备份、输入/修改事件备份。定时备份可以按分钟、小时或天设置周期；成功保存编辑后静默 2 秒会创建写作恢复点，短时间连续修改会合并。两种自动备份独立运行；启动、每日、每周和危险操作前保护快照不受开关影响。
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

生成的 NSIS 安装包位于 `src-tauri/target/release/bundle/nsis/`。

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
