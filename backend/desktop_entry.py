"""Entry point for the FastAPI service embedded in the Tauri desktop app."""

import os
import sys

# PyInstaller's Windows no-console bootloader sets these streams to None.
# Uvicorn's logging setup expects file-like streams even when logs are quiet.
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")

import faulthandler
import logging
import logging.handlers
from pathlib import Path

import uvicorn

from app.main import app

logger = logging.getLogger("leeroboer.desktop")
_CRASH_LOG_HANDLE = None


def configure_file_logging() -> bool:
    """Write backend logs to LEE_LOG_DIR (rotating) and capture hard crashes."""
    global _CRASH_LOG_HANDLE
    directory = os.getenv("LEE_LOG_DIR", "").strip()
    if not directory:
        return False
    try:
        log_dir = Path(directory)
        log_dir.mkdir(parents=True, exist_ok=True)
        handler = logging.handlers.RotatingFileHandler(
            log_dir / "backend.log", maxBytes=1_000_000, backupCount=3, encoding="utf-8"
        )
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
        root = logging.getLogger()
        root.addHandler(handler)
        root.setLevel(logging.INFO)
        _CRASH_LOG_HANDLE = open(log_dir / "crash.log", "a", encoding="utf-8")
        faulthandler.enable(_CRASH_LOG_HANDLE)
    except OSError:
        return False

    def log_uncaught(exc_type, exc_value, exc_traceback):
        logging.getLogger("leeroboer.desktop").critical(
            "Uncaught exception", exc_info=(exc_type, exc_value, exc_traceback)
        )

    sys.excepthook = log_uncaught
    return True


def main() -> None:
    file_logging = configure_file_logging()
    host = os.getenv("LEE_DESKTOP_HOST", "127.0.0.1")
    port = int(os.getenv("LEE_DESKTOP_PORT", "17832"))
    log_level = os.getenv("LEE_DESKTOP_LOG_LEVEL", "warning")
    config = uvicorn.Config(
        app,
        host=host,
        port=port,
        log_level=log_level,
        access_log=False,
        server_header=False,
        # With a log file, let uvicorn's loggers propagate to our handler.
        log_config=None if file_logging else uvicorn.config.LOGGING_CONFIG,
    )
    server = uvicorn.Server(config)
    # The desktop shell asks for a graceful stop through /api/desktop/shutdown.
    app.state.request_shutdown = lambda: setattr(server, "should_exit", True)
    logger.info("Backend starting on %s:%s (pid %s)", host, port, os.getpid())
    try:
        server.run()
    except BaseException:
        logger.exception("Backend stopped unexpectedly")
        raise
    logger.info("Backend stopped")


if __name__ == "__main__":
    main()
