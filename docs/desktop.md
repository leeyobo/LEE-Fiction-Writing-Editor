# Tauri 桌面版

leeroboer 桌面版采用 Tauri v2 + FastAPI sidecar。前端仍复用 `frontend/`，Python 后端通过 PyInstaller 打包为单个可执行文件并由 Tauri 自动启动。

## 本地优先行为

- 桌面运行时默认连接 `http://127.0.0.1:17832`。
- SQLite 数据库保存在操作系统的应用数据目录中，文件名为 `leeroboer.db`。
- Windows 的典型路径为 `%APPDATA%\io.github.leeyobo.leeroboer\leeroboer.db`；实际路径由 Tauri 的 `app_data_dir` 决定。
- 浏览器/PWA 仍默认连接 `http://localhost:8000`，原有自托管方式不受影响。
- 用户在“服务器设置”中配置远程地址后，仍可切换到远程后端。

目前桌面版已经实现本地数据库与桌面进程生命周期；本地与远程服务器的双向增量同步属于下一阶段。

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
3. 启动绑定到 `127.0.0.1:17832` 的 FastAPI sidecar；
4. 前端等待本地 API 可用后再载入作品；
5. 桌面窗口退出时终止 sidecar。

服务只监听回环地址，不直接暴露到局域网。远程服务器地址和 API Key 仍只保存在当前桌面 WebView 的本地存储中。
