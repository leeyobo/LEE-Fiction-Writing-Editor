#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod map_window;
mod window_scaling;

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

use serde::{Deserialize, Serialize};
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
    app_data_dir: PathBuf,
    database_path: Option<PathBuf>,
    backup_dir: Option<PathBuf>,
    log_dir: PathBuf,
    _instance_lock: Option<TcpListener>,
}

enum InstanceClaim {
    Owned(TcpListener),
    AlreadyRunning,
    Unavailable,
}

const PROJECTS_REGISTRY_FILE: &str = "projects.json";
const PROJECT_MANIFEST_DIR: &str = ".leeroboer";
const PROJECT_MANIFEST_FILE: &str = "project.json";
const PROJECT_DATABASE_FILE: &str = "project.db";
const PROJECT_SCHEMA_VERSION: u32 = 1;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectRecord {
    id: String,
    name: String,
    path: String,
    backup_path: String,
    created_at: String,
    last_opened_at: String,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectRegistry {
    current_project_id: Option<String>,
    recent: Vec<ProjectRecord>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProjectManifest {
    schema_version: u32,
    id: String,
    name: String,
    created_at: String,
    backup_directory: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentProjectItem {
    #[serde(flatten)]
    project: ProjectRecord,
    available: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopProjectState {
    current: Option<ProjectRecord>,
    recent: Vec<RecentProjectItem>,
    needs_setup: bool,
    legacy_available: bool,
    legacy_database_path: String,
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

fn registry_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(PROJECTS_REGISTRY_FILE)
}

fn project_manifest_path(project_dir: &Path) -> PathBuf {
    project_dir
        .join(PROJECT_MANIFEST_DIR)
        .join(PROJECT_MANIFEST_FILE)
}

fn project_database_path(project_dir: &Path) -> PathBuf {
    project_dir
        .join(PROJECT_MANIFEST_DIR)
        .join(PROJECT_DATABASE_FILE)
}

fn load_project_registry(app_data_dir: &Path) -> ProjectRegistry {
    fs::read_to_string(registry_path(app_data_dir))
        .ok()
        .and_then(|text| serde_json::from_str::<ProjectRegistry>(&text).ok())
        .unwrap_or_default()
}

fn write_json_file<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let temporary = path.with_extension("json.tmp");
    let payload = serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?;
    fs::write(&temporary, payload).map_err(|error| error.to_string())?;
    if path.exists() {
        fs::remove_file(path).map_err(|error| error.to_string())?;
    }
    fs::rename(&temporary, path).map_err(|error| error.to_string())
}

fn save_project_registry(app_data_dir: &Path, registry: &ProjectRegistry) -> Result<(), String> {
    write_json_file(&registry_path(app_data_dir), registry)
}

fn read_project_manifest(project_dir: &Path) -> Result<ProjectManifest, String> {
    let path = project_manifest_path(project_dir);
    let text = fs::read_to_string(&path)
        .map_err(|_| format!("所选文件夹不是 leeroboer 项目：{}", path.display()))?;
    let manifest = serde_json::from_str::<ProjectManifest>(&text)
        .map_err(|error| format!("项目配置损坏：{error}"))?;
    if manifest.schema_version > PROJECT_SCHEMA_VERSION {
        return Err(format!(
            "项目由更高版本的 leeroboer 创建（项目版本 {}，当前支持 {}）",
            manifest.schema_version, PROJECT_SCHEMA_VERSION
        ));
    }
    if manifest.id.trim().is_empty() || manifest.name.trim().is_empty() {
        return Err("项目配置缺少项目 ID 或名称".to_string());
    }
    Ok(manifest)
}

fn record_from_project_dir(
    project_dir: &Path,
    previous: Option<&ProjectRecord>,
) -> Result<ProjectRecord, String> {
    let canonical =
        fs::canonicalize(project_dir).map_err(|error| format!("无法访问项目文件夹：{error}"))?;
    let manifest = read_project_manifest(&canonical)?;
    let backup_path = if manifest.backup_directory.trim().is_empty() {
        canonical.join("backups").to_string_lossy().to_string()
    } else {
        manifest.backup_directory.clone()
    };
    Ok(ProjectRecord {
        id: manifest.id,
        name: manifest.name,
        path: canonical.to_string_lossy().to_string(),
        backup_path,
        created_at: manifest.created_at,
        last_opened_at: previous
            .map(|record| record.last_opened_at.clone())
            .unwrap_or_else(utc_timestamp),
    })
}

fn resolve_current_project(app_data_dir: &Path) -> (ProjectRegistry, Option<ProjectRecord>) {
    let mut registry = load_project_registry(app_data_dir);
    let current = registry.current_project_id.as_ref().and_then(|current_id| {
        registry
            .recent
            .iter()
            .find(|record| &record.id == current_id)
            .and_then(|record| record_from_project_dir(Path::new(&record.path), Some(record)).ok())
    });
    if let Some(current_record) = current.as_ref() {
        if let Some(existing) = registry
            .recent
            .iter_mut()
            .find(|record| record.id == current_record.id)
        {
            *existing = current_record.clone();
        }
    } else {
        registry.current_project_id = None;
    }
    (registry, current)
}

fn remember_current_project(
    app_data_dir: &Path,
    mut record: ProjectRecord,
) -> Result<ProjectRecord, String> {
    record.last_opened_at = utc_timestamp();
    let mut registry = load_project_registry(app_data_dir);
    registry
        .recent
        .retain(|item| item.id != record.id && item.path != record.path);
    registry.recent.insert(0, record.clone());
    registry.recent.truncate(20);
    registry.current_project_id = Some(record.id.clone());
    save_project_registry(app_data_dir, &registry)?;
    Ok(record)
}

fn legacy_database_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("leeroboer.db")
}

fn legacy_data_available(app_data_dir: &Path) -> bool {
    fs::metadata(legacy_database_path(app_data_dir))
        .map(|metadata| metadata.len() > 0)
        .unwrap_or(false)
}

fn legacy_backup_directory(app_data_dir: &Path) -> PathBuf {
    let configured = fs::read_to_string(app_data_dir.join("backup-settings.json"))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| {
            value
                .get("backup_directory")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|path| !path.is_empty())
                .map(PathBuf::from)
        });
    configured.unwrap_or_else(|| app_data_dir.join("backups"))
}

fn copy_directory_files(source: &Path, destination: &Path) -> Result<usize, String> {
    if !source.is_dir() {
        return Ok(0);
    }
    fs::create_dir_all(destination).map_err(|error| error.to_string())?;
    let mut copied = 0;
    for entry in fs::read_dir(source).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let source_path = entry.path();
        if !source_path.is_file() {
            continue;
        }
        let destination_path = destination.join(entry.file_name());
        if destination_path.exists() {
            continue;
        }
        fs::copy(&source_path, &destination_path)
            .map_err(|error| format!("复制 {} 失败：{error}", source_path.display()))?;
        copied += 1;
    }
    Ok(copied)
}

fn write_project_backup_settings(project_dir: &Path, backup_dir: &Path) -> Result<(), String> {
    let settings_path = project_dir
        .join(PROJECT_MANIFEST_DIR)
        .join("backup-settings.json");
    let mut settings = fs::read_to_string(&settings_path)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    settings.insert(
        "backup_directory".to_string(),
        serde_json::Value::String(backup_dir.to_string_lossy().to_string()),
    );
    write_json_file(&settings_path, &settings)
}

/// Append a line to the desktop log, rotating it once it grows past 1 MB.
fn log_line(log_dir: &Path, message: &str) {
    let _ = fs::create_dir_all(log_dir);
    let path = log_dir.join("desktop.log");
    if fs::metadata(&path)
        .map(|meta| meta.len() > MAX_LOG_BYTES)
        .unwrap_or(false)
    {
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
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .ok()?;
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
        log_line(
            log_dir,
            "found a leftover backend on the preferred port; asking it to stop",
        );
        if let Some(token) = previous_token {
            request_shutdown(PREFERRED_PORT, token);
        }
        if !wait_for_port_free(PREFERRED_PORT, Duration::from_secs(5)) {
            log_line(
                log_dir,
                "leftover backend ignored the stop request; terminating it",
            );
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
                &format!(
                    "port {PREFERRED_PORT} is in use by another program; using {port} instead"
                ),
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
                    stream
                        .set_read_timeout(Some(Duration::from_millis(800)))
                        .ok()?;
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
    let database_path = state
        .database_path
        .as_ref()
        .ok_or_else(|| "尚未选择桌面项目".to_string())?;
    let backup_dir = state
        .backup_dir
        .as_ref()
        .ok_or_else(|| "尚未设置项目备份位置".to_string())?;
    let command = app
        .shell()
        .sidecar("lee-backend-v023")
        .map_err(|error| error.to_string())?
        .env(
            "LEE_DATABASE_PATH",
            database_path.to_string_lossy().to_string(),
        )
        .env("LEE_BACKUP_DIR", backup_dir.to_string_lossy().to_string())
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
                        &format!(
                            "backend terminated (code {:?}, signal {:?})",
                            payload.code, payload.signal
                        ),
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
        log_line(
            &state.log_dir,
            "backend keeps crashing; automatic restart disabled",
        );
        let _ = app.emit(STATUS_EVENT, format!("failed|{port}"));
        return;
    };
    log_line(
        &state.log_dir,
        &format!("restarting backend (attempt {attempt} in the last minute)"),
    );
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
    let has_child = state
        .child
        .lock()
        .map(|child| child.is_some())
        .unwrap_or(false);
    if !has_child || state.shutting_down.swap(true, Ordering::SeqCst) {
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
        log_line(
            &state.log_dir,
            "backend did not stop in time; terminating it",
        );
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
            .try_state::<DesktopState>()
            .and_then(|state| state.backup_dir.clone())
            .unwrap_or(
                app.path()
                    .app_data_dir()
                    .map_err(|error| error.to_string())?
                    .join("backups"),
            ),
    };
    fs::create_dir_all(&directory).map_err(|error| error.to_string())?;
    open_directory(&directory)
}

#[tauri::command]
fn choose_backup_save_path(
    app: tauri::AppHandle,
    file_name: String,
) -> Result<Option<String>, String> {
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
        .arg(
            PathBuf::from(&path)
                .parent()
                .map(PathBuf::from)
                .unwrap_or_default(),
        )
        .spawn()
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
fn get_desktop_project_state(app: AppHandle) -> Result<DesktopProjectState, String> {
    let state = app
        .try_state::<DesktopState>()
        .ok_or_else(|| "桌面状态尚未初始化".to_string())?;
    let (registry, current) = resolve_current_project(&state.app_data_dir);
    let recent = registry
        .recent
        .into_iter()
        .map(|project| RecentProjectItem {
            available: read_project_manifest(Path::new(&project.path)).is_ok(),
            project,
        })
        .collect::<Vec<_>>();
    Ok(DesktopProjectState {
        needs_setup: current.is_none(),
        legacy_available: legacy_data_available(&state.app_data_dir),
        legacy_database_path: legacy_database_path(&state.app_data_dir)
            .to_string_lossy()
            .to_string(),
        current,
        recent,
    })
}

#[tauri::command]
fn choose_project_directory(app: AppHandle) -> Result<Option<String>, String> {
    Ok(app
        .dialog()
        .file()
        .set_title("选择项目文件夹")
        .blocking_pick_folder()
        .map(|path| path.to_string()))
}

#[tauri::command]
fn create_desktop_project(
    app: AppHandle,
    name: String,
    project_path: String,
    backup_path: String,
    migrate_legacy: bool,
) -> Result<ProjectRecord, String> {
    let state = app
        .try_state::<DesktopState>()
        .ok_or_else(|| "桌面状态尚未初始化".to_string())?;
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err("项目名称需要填写，且不能超过 100 个字符".to_string());
    }
    let project_dir = PathBuf::from(project_path.trim());
    let backup_dir = PathBuf::from(backup_path.trim());
    if !project_dir.is_absolute() || !backup_dir.is_absolute() {
        return Err("项目位置和备份位置必须是绝对路径".to_string());
    }
    fs::create_dir_all(&project_dir).map_err(|error| format!("无法创建项目文件夹：{error}"))?;
    let project_dir = fs::canonicalize(&project_dir).map_err(|error| error.to_string())?;
    if project_manifest_path(&project_dir).exists() {
        return Err("这个文件夹已经是 leeroboer 项目，请使用“打开项目”".to_string());
    }
    let metadata_dir = project_dir.join(PROJECT_MANIFEST_DIR);
    fs::create_dir_all(&metadata_dir).map_err(|error| format!("无法创建项目配置目录：{error}"))?;
    fs::create_dir_all(&backup_dir).map_err(|error| format!("无法创建备份文件夹：{error}"))?;
    let backup_dir = fs::canonicalize(&backup_dir).map_err(|error| error.to_string())?;
    if backup_dir == metadata_dir {
        return Err("备份位置不能使用项目配置目录 .leeroboer".to_string());
    }

    let created_at = utc_timestamp();
    let id = format!("workspace_{}", &random_token()[..20]);
    if migrate_legacy {
        let legacy_database = legacy_database_path(&state.app_data_dir);
        if !legacy_database.exists() {
            return Err("没有找到可迁移的旧版数据库".to_string());
        }
        let destination_database = project_database_path(&project_dir);
        fs::copy(&legacy_database, &destination_database)
            .map_err(|error| format!("复制旧版数据库失败：{error}"))?;
        for config_name in ["remote-sync.json", "backup-settings.json"] {
            let source = state.app_data_dir.join(config_name);
            let destination = metadata_dir.join(config_name);
            if source.is_file() && !destination.exists() {
                fs::copy(source, destination).map_err(|error| error.to_string())?;
            }
        }
        copy_directory_files(&legacy_backup_directory(&state.app_data_dir), &backup_dir)?;
    }
    write_project_backup_settings(&project_dir, &backup_dir)?;
    let manifest = ProjectManifest {
        schema_version: PROJECT_SCHEMA_VERSION,
        id: id.clone(),
        name: name.to_string(),
        created_at: created_at.clone(),
        backup_directory: backup_dir.to_string_lossy().to_string(),
    };
    write_json_file(&project_manifest_path(&project_dir), &manifest)?;
    let record = ProjectRecord {
        id,
        name: name.to_string(),
        path: project_dir.to_string_lossy().to_string(),
        backup_path: backup_dir.to_string_lossy().to_string(),
        created_at,
        last_opened_at: utc_timestamp(),
    };
    remember_current_project(&state.app_data_dir, record)
}

#[tauri::command]
fn open_desktop_project(app: AppHandle, project_path: String) -> Result<ProjectRecord, String> {
    let state = app
        .try_state::<DesktopState>()
        .ok_or_else(|| "桌面状态尚未初始化".to_string())?;
    let record = record_from_project_dir(Path::new(project_path.trim()), None)?;
    fs::create_dir_all(&record.backup_path)
        .map_err(|error| format!("无法访问备份位置：{error}"))?;
    remember_current_project(&state.app_data_dir, record)
}

#[tauri::command]
fn update_current_desktop_project(
    app: AppHandle,
    name: String,
    backup_path: String,
) -> Result<ProjectRecord, String> {
    let state = app
        .try_state::<DesktopState>()
        .ok_or_else(|| "桌面状态尚未初始化".to_string())?;
    let (registry, current) = resolve_current_project(&state.app_data_dir);
    let mut record = current.ok_or_else(|| "当前没有打开项目".to_string())?;
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err("项目名称需要填写，且不能超过 100 个字符".to_string());
    }
    let backup_dir = PathBuf::from(backup_path.trim());
    if !backup_dir.is_absolute() {
        return Err("备份位置必须是绝对路径".to_string());
    }
    fs::create_dir_all(&backup_dir).map_err(|error| format!("无法创建备份文件夹：{error}"))?;
    let backup_dir = fs::canonicalize(&backup_dir).map_err(|error| error.to_string())?;
    let project_dir = PathBuf::from(&record.path);
    let mut manifest = read_project_manifest(&project_dir)?;
    manifest.name = name.to_string();
    manifest.backup_directory = backup_dir.to_string_lossy().to_string();
    write_json_file(&project_manifest_path(&project_dir), &manifest)?;
    write_project_backup_settings(&project_dir, &backup_dir)?;
    record.name = name.to_string();
    record.backup_path = backup_dir.to_string_lossy().to_string();
    let mut updated_registry = registry;
    if let Some(existing) = updated_registry
        .recent
        .iter_mut()
        .find(|item| item.id == record.id)
    {
        *existing = record.clone();
    }
    save_project_registry(&state.app_data_dir, &updated_registry)?;
    Ok(record)
}

#[tauri::command]
fn close_current_desktop_project(app: AppHandle) -> Result<(), String> {
    let state = app
        .try_state::<DesktopState>()
        .ok_or_else(|| "桌面状态尚未初始化".to_string())?;
    let mut registry = load_project_registry(&state.app_data_dir);
    registry.current_project_id = None;
    save_project_registry(&state.app_data_dir, &registry)
}

#[tauri::command]
fn remove_recent_desktop_project(app: AppHandle, project_id: String) -> Result<(), String> {
    let state = app
        .try_state::<DesktopState>()
        .ok_or_else(|| "桌面状态尚未初始化".to_string())?;
    let mut registry = load_project_registry(&state.app_data_dir);
    if registry.current_project_id.as_deref() == Some(project_id.as_str()) {
        return Err("当前正在使用这个项目，请先切换或关闭项目".to_string());
    }
    registry.recent.retain(|project| project.id != project_id);
    save_project_registry(&state.app_data_dir, &registry)
}

#[tauri::command]
fn restart_application(app: AppHandle) {
    app.request_restart();
}

#[tauri::command]
fn exit_application(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn set_window_title(window: tauri::WebviewWindow, title: String) -> Result<(), String> {
    window.set_title(&title).map_err(|error| error.to_string())
}

#[tauri::command]
fn minimize_window(window: tauri::WebviewWindow) -> Result<(), String> {
    window.minimize().map_err(|error| error.to_string())
}

#[tauri::command]
fn toggle_maximize_window(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.is_maximized().map_err(|error| error.to_string())? {
        window.unmaximize().map_err(|error| error.to_string())
    } else {
        window.maximize().map_err(|error| error.to_string())
    }
}

#[tauri::command]
fn close_window(app: AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "main" {
        if let Some(detached) = app.get_webview_window(map_window::LABEL) {
            detached.destroy().map_err(|error| error.to_string())?;
        }
    }
    window.destroy().map_err(|error| error.to_string())
}

#[tauri::command]
fn start_window_drag(window: tauri::WebviewWindow) -> Result<(), String> {
    window.start_dragging().map_err(|error| error.to_string())
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .on_window_event(map_window::handle_event)
        .invoke_handler(tauri::generate_handler![
            choose_backup_directory,
            open_backup_directory,
            choose_backup_save_path,
            reveal_file,
            get_backend_port,
            open_log_directory,
            get_desktop_project_state,
            choose_project_directory,
            create_desktop_project,
            open_desktop_project,
            update_current_desktop_project,
            close_current_desktop_project,
            remove_recent_desktop_project,
            restart_application,
            exit_application,
            set_window_title,
            minimize_window,
            toggle_maximize_window,
            close_window,
            start_window_drag,
            map_window::open_map_window,
            map_window::close_map_window,
            map_window::get_map_window_pinned,
            map_window::set_map_window_pinned,
            map_window::map_window_is_open
        ])
        .on_page_load(|webview, payload| {
            if (webview.label() == "main" || webview.label() == map_window::LABEL)
                && matches!(payload.event(), tauri::webview::PageLoadEvent::Finished)
            {
                if let Some(window) = webview.app_handle().get_webview_window(webview.label()) {
                    let _ = window_scaling::refresh(&window);
                }
            }
        })
        .setup(|app| {
            let app_data_dir = app.path().app_data_dir()?;
            fs::create_dir_all(&app_data_dir)?;
            let log_dir = app_data_dir.join("logs");
            fs::create_dir_all(&log_dir)?;

            let (registry, current_project) = resolve_current_project(&app_data_dir);
            save_project_registry(&app_data_dir, &registry).map_err(std::io::Error::other)?;
            let database_path = current_project
                .as_ref()
                .map(|project| project_database_path(Path::new(&project.path)));
            let backup_dir = current_project
                .as_ref()
                .map(|project| PathBuf::from(&project.backup_path));
            if let Some(directory) = backup_dir.as_ref() {
                fs::create_dir_all(directory)?;
            }

            let instance_lock = match claim_instance() {
                InstanceClaim::AlreadyRunning => {
                    log_line(
                        &log_dir,
                        "another leeroboer instance is already running; exiting",
                    );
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
                    log_line(
                        &log_dir,
                        "instance lock port is unavailable; continuing without it",
                    );
                    None
                }
            };

            // The token lets a later launch stop a backend that outlived this one.
            let token_path = app_data_dir.join("backend.token");
            let previous_token = fs::read_to_string(&token_path)
                .ok()
                .map(|text| text.trim().to_string())
                .filter(|text| !text.is_empty());
            let token = random_token();
            fs::write(&token_path, &token)?;

            let port = prepare_port(&log_dir, previous_token.as_deref());
            if let Some(window) = app.get_webview_window("main") {
                window_scaling::install(&window)?;
            }
            app.manage(DesktopState {
                child: Mutex::new(None),
                port: AtomicU16::new(port),
                token,
                shutting_down: AtomicBool::new(false),
                restarts: Mutex::new(Vec::new()),
                app_data_dir,
                database_path,
                backup_dir,
                log_dir: log_dir.clone(),
                _instance_lock: instance_lock,
            });

            if let Some(project) = current_project {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.set_title(&format!("leeroboer — {}", project.name));
                }
                log_line(
                    &log_dir,
                    &format!("starting backend for project {} on port {port}", project.id),
                );
                if let Err(error) = spawn_backend(app.handle()) {
                    log_line(&log_dir, &format!("backend failed to start: {error}"));
                    handle_backend_down(app.handle());
                }
            } else {
                log_line(&log_dir, "waiting for a desktop project to be selected");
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
