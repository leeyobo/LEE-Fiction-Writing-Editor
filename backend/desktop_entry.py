"""Entry point for the FastAPI service embedded in the Tauri desktop app."""

import os
import sys

# PyInstaller's Windows no-console bootloader sets these streams to None.
# Uvicorn's logging setup expects file-like streams even when logs are quiet.
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")

import uvicorn

from app.main import app


def main() -> None:
    host = os.getenv("LEE_DESKTOP_HOST", "127.0.0.1")
    port = int(os.getenv("LEE_DESKTOP_PORT", "17832"))
    log_level = os.getenv("LEE_DESKTOP_LOG_LEVEL", "warning")
    uvicorn.run(
        app,
        host=host,
        port=port,
        log_level=log_level,
        access_log=False,
        server_header=False,
    )


if __name__ == "__main__":
    main()
