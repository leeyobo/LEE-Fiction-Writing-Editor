#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    collections::hash_map::RandomState,
    fs::{self, OpenOptions},
    hash::{BuildHasher, Hasher},
    io::{Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, AtomicU16, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use tauri::{AppHandle, Emitter, Manager, RunEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};

const DESKTOP_HOST: &str = "127.0.0.1";
const PREFERRED_PORT: u16 = 17832;
const PORT_SEARCH_SPAN: u16 = 20;
const INSTANCE_LOCK_PORT: u16 = 17831;
const INSTANCE_MARKER: &[u8] = b"leeroboer-instance\n";
const MAX_RESTARTS_PER_MINUTE: usize = 5;
const MAX_LOG_BYTES: u64 = 1_000_000;
const STATUS_EVENT: &str = "backend-status";

struct DesktopState {
    child: Mutex<Option<CommandChild>>,
    port: AtomicU16,
    token: String,
    shutting_down: AtomicBool,
    restarts: Mutex<Vec<Instant>>,
    data_dir: PathBuf,
    backup_dir: PathBuf,
    log_dir: PathBuf,
    _instance_lock: Option<TcpListener>,
}

enum InstanceClaim {
    Owned(TcpListener),
    AlreadyRunning,
    Unavailable,
}

fn utc_timestamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + if month <= 2 { 1 } else { 0 };
    format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02}Z",
        rem / 3_600,
        rem % 3_600 / 60,
        rem % 60
    )
}

/// Append a line to the desktop log, rotating it once it grows past 1 MB.
fn log_line(log_dir: &Path, message: &str) {
    let _ = fs::create_dir_all(log_dir);
    let path = log_dir.join("desktop.log");
    if fs::metadata(&path).map(|meta| meta.len() > MAX_LOG_BYTES).unwrap_or(false) {
        let _ = fs::rename(&path, log_dir.join("desktop.log.1"));
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(file, "{} {}", utc_timestamp(), message);
    }
}

fn random_token() -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let mut token = String::new();
    for index in 0..4u64 {
        let mut hasher = RandomState::new().build_hasher();
        hasher.write_u64(index);
        hasher.write_u128(nanos);
        hasher.write_u32(std::process::id());
        token.push_str(&format!("{:016x}", hasher.finish()));
    }
    token
}

fn http_request(
    port: u16,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    read_timeout: Duration,
) -> Option<String> {
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = TcpStream::connect_timeout(&address, Duration::from_millis(800)).ok()?;
    stream.set_write_timeout(Some(Duration::from_secs(2))).ok()?;
    stream.set_read_timeout(Some(read_timeout)).ok()?;
    let mut request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {DESKTOP_HOST}:{port}\r\nContent-Length: 0\r\nConnection: close\r\n"
    );
    for (name, value) in headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    request.push_str("\r\n");
    stream.write_all(request.as_bytes()).ok()?;
    let mut response = Vec::new();
    let _ = stream.read_to_end(&mut response);
    Some(String::from_utf8_lossy(&response).into_owned())
}

fn port_is_free(port: u16) -> bool {
    TcpListener::bind((DESKTOP_HOST, port)).is_ok()
}

fn wait_for_port_free(port: u16, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        if port_is_free(port) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

fn is_leeroboer_backend(port: u16) -> bool {
    http_request(port, "GET", "/api/health", &[], Duration::from_secs(2))
        .map(|response| response.contains("lee-fiction-api"))
        .unwrap_or(false)
}

/// Ask a backend to exit gracefully (it also takes the exit snapshot).
fn request_shutdown(port: u16, token: &str) {
    let _ = http_request(
        port,
        "POST",
        "/api/desktop/shutdown",
        &[("X-Lee-Shutdown-Token", token)],
        Duration::from_secs(8),
    );
}

#[cfg(target_os = "windows")]
fn force_stop_stale_backends() {
    use std::os::windows::process::CommandExt;
    let _ = Command::new("taskkill")
        .args(["/F", "/T", "/IM", "lee-backend-v020.exe"])
        .creation_flags(0x0800_0000)
        .status();
}

#[cfg(not(target_os = "windows"))]
fn force_stop_stale_backends() {}

/// Pick the port for the backend. A leftover backend from a previous run is
/// stopped first; if the port is held by something else, the next free port
/// in a small range is used.
fn prepare_port(log_dir: &Path, previous_token: Option<&str>) -> u16 {
    if !port_is_free(PREFERRED_PORT) && is_leeroboer_backend(PREFERRED_PORT) {
        log_line(log_dir, "found a leftover backend on the preferred port; asking it to stop");
        if let Some(token) = previous_token {
            request_shutdown(PREFERRED_PORT, token);
        }
        if !wait_for_port_free(PREFERRED_PORT, Duration::from_secs(5)) {
            log_line(log_dir, "leftover backend ignored the stop request; terminating it");
            force_stop_stale_backends();
            wait_for_port_free(PREFERRED_PORT, Duration::from_secs(3));
        }
    }
    if port_is_free(PREFERRED_PORT) {
        return PREFERRED_PORT;
    }
    for port in (PREFERRED_PORT + 1)..=(PREFERRED_PORT + PORT_SEARCH_SPAN) {
        if port_is_free(port) {
            log_line(
                log_dir,
                &format!("port {PREFERRED_PORT} is in use by another program; using {port} instead"),
            );
            return port;
        }
    }
    log_line(log_dir, "no free port found near the preferred one");
    PREFERRED_PORT
}

/// Only one desktop instance may run: two backends would write one database.
fn claim_instance() -> InstanceClaim {
    match TcpListener::bind((DESKTOP_HOST, INSTANCE_LOCK_PORT)) {
        Ok(listener) => {
            if let Ok(acceptor) = listener.try_clone() {
                thread::spawn(move || {
                    for stream in acceptor.incoming().flatten() {
                        let mut stream = stream;
                        let _ = stream.write_all(INSTANCE_MARKER);
                    }
                });
            }
            InstanceClaim::Owned(listener)
        }
        Err(_) => {
            let address = SocketAddr::from(([127, 0, 0, 1], INSTANCE_LOCK_PORT));
            let confirmed = TcpStream::connect_timeout(&address, Duration::from_millis(800))
                .ok()
                .and_then(|mut stream| {
                    stream.set_read_timeout(Some(Duration::from_millis(800))).ok()?;
                    let mut buffer = [0u8; 64];
                    let count = stream.read(&mut buffer).ok()?;
                    Some(&buffer[..count] == INSTANCE_MARKER)
                })
                .unwrap_or(false);
            if confirmed {
                InstanceClaim::AlreadyRunning
            } else {
                InstanceClaim::Unavailable
            }
        }
    }
}

fn open_directory(directory: &Path) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    #[cfg(target_os = "windows")]
    Command::new("explorer")
        .arg(directory)
        .spawn()
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    Command::new("open")
        .arg(directory)
        .spawn()
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "linux")]
    Command::new("xdg-open")
        .arg(directory)
        .spawn()
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn spawn_backend(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<DesktopState>();
    let port = state.port.load(Ordering::SeqCst);
    let command = app
        .shell()
        .sidecar("lee-backend-v020")
        .map_err(|error| error.to_string())?
        .env("LEE_DATABASE_PATH", state.data_dir.join("leeroboer.db").to_string_lossy().to_string())
        .env("LEE_BACKUP_DIR", state.backup_dir.to_string_lossy().to_string())
        .env("LEE_LOG_DIR", state.log_dir.to_string_lossy().to_string())
        .env("LEE_SHUTDOWN_TOKEN", state.token.clone())
        .env("LEE_DESKTOP_MODE", "1")
        .env("LEE_DESKTOP_HOST", DESKTOP_HOST)
        .env("LEE_DESKTOP_PORT", port.to_string())
        .env("LEE_CORS_ORIGINS", "*");
    let (mut events, child) = command.spawn().map_err(|error| error.to_string())?;
    *state.child.lock().map_err(|error| error.to_string())? = Some(child);

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            let log_dir = handle.state::<DesktopState>().log_dir.clone();
            match event {
                CommandEvent::Stdout(line) | CommandEvent::Stderr(line) => {
                    let text = String::from_utf8_lossy(&line);
                    log_line(&log_dir, &format!("[backend] {}", text.trim_end()));
                }
                CommandEvent::Error(error) => {
                    log_line(&log_dir, &format!("[backend] {error}"));
                }
                CommandEvent::Terminated(payload) => {
                    log_line(
                        &log_dir,
                        &format!("backend terminated (code {:?}, signal {:?})", payload.code, payload.signal),
                    );
                    handle_backend_down(&handle);
                    break;
                }
                _ => {}
            }
        }
    });
    Ok(())
}

/// Restart the backend after an unexpected exit, with a small back-off and a
/// cap of five restarts per minute so a crash loop cannot spin forever.
fn handle_backend_down(app: &AppHandle) {
    let state = app.state::<DesktopState>();
    if state.shutting_down.load(Ordering::SeqCst) {
        return;
    }
    if let Ok(mut child) = state.child.lock() {
        *child = None;
    }
    let port = state.port.load(Ordering::SeqCst);
    let attempt = {
        let Ok(mut recent) = state.restarts.lock() else {
            return;
        };
        let now = Instant::now();
        recent.retain(|moment| now.duration_since(*moment) < Duration::from_secs(60));
        if recent.len() >= MAX_RESTARTS_PER_MINUTE {
            None
        } else {
            recent.push(now);
            Some(recent.len())
        }
    };
    let Some(attempt) = attempt else {
        log_line(&state.log_dir, "backend keeps crashing; automatic restart disabled");
        let _ = app.emit(STATUS_EVENT, format!("failed|{port}"));
        return;
    };
    log_line(&state.log_dir, &format!("restarting backend (attempt {attempt} in the last minute)"));
    let _ = app.emit(STATUS_EVENT, format!("down|{port}"));

    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        thread::sleep(Duration::from_millis(500 * attempt as u64));
        let state = handle.state::<DesktopState>();
        if state.shutting_down.load(Ordering::SeqCst) {
            return;
        }
        let port = prepare_port(&state.log_dir, Some(&state.token));
        state.port.store(port, Ordering::SeqCst);
        match spawn_backend(&handle) {
            Ok(()) => {
                log_line(&state.log_dir, &format!("backend restarted on port {port}"));
                let _ = handle.emit(STATUS_EVENT, format!("up|{port}"));
            }
            Err(error) => {
                log_line(&state.log_dir, &format!("backend restart failed: {error}"));
                handle_backend_down(&handle);
            }
        }
    });
}

/// Stop the backend when the app exits: graceful first (this also takes the
/// exit snapshot), then by force, so no stray process keeps the port or database.
fn stop_backend(app: &AppHandle) {
    let Some(state) = app.try_state::<DesktopState>() else {
        return;
    };
    if state.shutting_down.swap(true, Ordering::SeqCst) {
        return;
    }
    let port = state.port.load(Ordering::SeqCst);
    log_line(&state.log_dir, "stopping backend");
    request_shutdown(port, &state.token);
    let stopped = wait_for_port_free(port, Duration::from_secs(6));
    if let Ok(mut child) = state.child.lock() {
        if let Some(child) = child.take() {
            let _ = child.kill();
        }
    }
    if !stopped {
        log_line(&state.log_dir, "backend did not stop in time; terminating it");
        force_stop_stale_backends();
    }
}

#[tauri::command]
fn get_backend_port(app: AppHandle) -> Result<u16, String> {
    app.try_state::<DesktopState>()
        .map(|state| state.port.load(Ordering::SeqCst))
        .ok_or_else(|| "backend not started".to_string())
}

#[tauri::command]
fn open_log_directory(app: AppHandle) -> Result<(), String> {
    let state = app
        .try_state::<DesktopState>()
        .ok_or_else(|| "backend not started".to_string())?;
    open_directory(&state.log_dir)
}

#[tauri::command]
fn choose_backup_directory(app: tauri::AppHandle) -> Result<Option<String>, String> {
    Ok(app
        .dialog()
        .file()
        .set_title("选择备份文件夹")
        .blocking_pick_folder()
        .map(|path| path.to_string()))
}

#[tauri::command]
fn open_backup_directory(app: tauri::AppHandle, directory: Option<String>) -> Result<(), String> {
    let directory = match directory.filter(|value| !value.trim().is_empty()) {
        Some(value) => PathBuf::from(value),
        None => app
            .path()
            .app_data_dir()
            .map_err(|error| error.to_string())?
            .join("backups"),
    };
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    open_directory(&directory)
}

#[tauri::command]
fn choose_backup_save_path(app: tauri::AppHandle, file_name: String) -> Result<Option<String>, String> {
    Ok(app
        .dialog()
        .file()
        .set_title("保存备份包")
        .set_file_name(file_name)
        .add_filter("leeroboer 备份包", &["leeproj"])
        .blocking_save_file()
        .map(|path| path.to_string()))
}

#[tauri::command]
fn reveal_file(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    Command::new("explorer")
        .arg(format!("/select,{}", path))
        .spawn()
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    Command::new("open")
        .arg("-R")
        .arg(&path)
        .spawn()
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "linux")]
    Command::new("xdg-open")
        .arg(PathBuf::from(&path).parent().map(PathBuf::from).unwrap_or_default())
        .spawn()
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            choose_backup_directory,
            open_backup_directory,
            choose_backup_save_path,
            reveal_file,
            get_backend_port,
            open_log_directory
        ])
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            fs::create_dir_all(&data_dir)?;
            let backup_dir = data_dir.join("backups");
            fs::create_dir_all(&backup_dir)?;
            let log_dir = data_dir.join("logs");
            fs::create_dir_all(&log_dir)?;

            let instance_lock = match claim_instance() {
                InstanceClaim::AlreadyRunning => {
                    log_line(&log_dir, "another leeroboer instance is already running; exiting");
                    for (_, window) in app.webview_windows() {
                        let _ = window.hide();
                    }
                    let handle = app.handle().clone();
                    app.dialog()
                        .message("leeroboer 已经在运行。请切换到已打开的窗口，不要重复启动。")
                        .title("leeroboer")
                        .kind(MessageDialogKind::Info)
                        .show(move |_| handle.exit(0));
                    return Ok(());
                }
                InstanceClaim::Owned(listener) => Some(listener),
                InstanceClaim::Unavailable => {
                    log_line(&log_dir, "instance lock port is unavailable; continuing without it");
                    None
                }
            };

            // The token lets a later launch stop a backend that outlived this one.
            let token_path = data_dir.join("backend.token");
            let previous_token = fs::read_to_string(&token_path)
                .ok()
                .map(|text| text.trim().to_string())
                .filter(|text| !text.is_empty());
            let token = random_token();
            fs::write(&token_path, &token)?;

            let port = prepare_port(&log_dir, previous_token.as_deref());
            app.manage(DesktopState {
                child: Mutex::new(None),
                port: AtomicU16::new(port),
                token,
                shutting_down: AtomicBool::new(false),
                restarts: Mutex::new(Vec::new()),
                data_dir,
                backup_dir,
                log_dir: log_dir.clone(),
                _instance_lock: instance_lock,
            });

            log_line(&log_dir, &format!("starting backend on port {port}"));
            if let Err(error) = spawn_backend(app.handle()) {
                log_line(&log_dir, &format!("backend failed to start: {error}"));
                handle_backend_down(app.handle());
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build leeroboer desktop application");

    app.run(|handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            stop_backend(handle);
        }
    });
}
