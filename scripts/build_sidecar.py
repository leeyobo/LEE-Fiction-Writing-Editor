"""Build the FastAPI backend as a Tauri external binary.

PyInstaller creates a self-contained executable; Tauri requires the executable
name to end in the Rust target triple, for example:
lee-backend-x86_64-pc-windows-msvc.exe.
"""

from __future__ import annotations

import argparse
import importlib.metadata
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Optional


ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
ENTRY = BACKEND / "desktop_entry.py"
BUILD_ROOT = ROOT / "build" / "desktop-sidecar"
BINARY_DIR = ROOT / "src-tauri" / "binaries"
SIDECAR_NAME = "lee-backend-v020"


def target_triple(explicit: Optional[str]) -> str:
    if explicit:
        return explicit
    try:
        return subprocess.check_output(
            ["rustc", "--print", "host-tuple"], text=True, encoding="utf-8"
        ).strip()
    except (FileNotFoundError, subprocess.CalledProcessError) as error:
        raise SystemExit(
            "未找到 Rust 工具链。请先安装 rustup，或使用 "
            "--target-triple x86_64-pc-windows-msvc 指定目标。"
        ) from error


def ensure_modern_pyinstaller() -> None:
    try:
        if int(importlib.metadata.version("pyinstaller").split(".", 1)[0]) >= 6:
            return
    except importlib.metadata.PackageNotFoundError:
        pass

    candidates = [
        ROOT / ".venv" / "Scripts" / "python.exe",
        ROOT / ".venv" / "bin" / "python",
    ]
    current = Path(sys.executable).resolve()
    for candidate in candidates:
        if not candidate.exists() or candidate.resolve() == current:
            continue
        result = subprocess.run([str(candidate), str(Path(__file__).resolve()), *sys.argv[1:]])
        raise SystemExit(result.returncode)

    raise SystemExit(
        "PyInstaller 6.x 未安装。请运行："
        "python -m pip install -r backend/requirements-desktop.txt --upgrade"
    )


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--target-triple", help="Tauri/Rust target triple")
    parser.add_argument("--console", action="store_true", help="Keep a console window for sidecar diagnostics")
    args = parser.parse_args()
    ensure_modern_pyinstaller()
    triple = target_triple(args.target_triple)

    dist_dir = BUILD_ROOT / "dist"
    work_dir = BUILD_ROOT / "work"
    spec_dir = BUILD_ROOT / "spec"
    shutil.rmtree(BUILD_ROOT, ignore_errors=True)
    dist_dir.mkdir(parents=True, exist_ok=True)
    work_dir.mkdir(parents=True, exist_ok=True)
    spec_dir.mkdir(parents=True, exist_ok=True)
    BINARY_DIR.mkdir(parents=True, exist_ok=True)

    command = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--name",
        SIDECAR_NAME,
        "--paths",
        str(BACKEND),
        "--collect-submodules",
        "uvicorn",
        "--collect-submodules",
        "fastapi",
        "--collect-submodules",
        "starlette",
        "--distpath",
        str(dist_dir),
        "--workpath",
        str(work_dir),
        "--specpath",
        str(spec_dir),
    ]
    if sys.platform == "win32" and not args.console:
        command.append("--noconsole")
    command.append(str(ENTRY))
    subprocess.run(command, cwd=ROOT, check=True)

    extension = ".exe" if sys.platform == "win32" else ""
    built = dist_dir / f"{SIDECAR_NAME}{extension}"
    destination = BINARY_DIR / f"{SIDECAR_NAME}-{triple}{extension}"
    shutil.copy2(built, destination)
    print(f"Tauri sidecar ready: {destination.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
