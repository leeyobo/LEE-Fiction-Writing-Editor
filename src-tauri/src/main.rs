#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{
    fs,
    io::{Read, Write},
    net::{TcpStream, ToSocketAddrs},
    path::PathBuf,
    process::Command,
    sync::Mutex,
    time::Duration,
};

use tauri::{Manager, RunEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};

const DESKTOP_HOST: &str = "127.0.0.1";
const DESKTOP_PORT: &str = "17832";

struct BackendProcess(Mutex<Option<CommandChild>>);

/// Ask the backend for an exit snapshot before it is terminated. Best effort:
/// the backend only creates one when there are unbacked-up changes.
fn request_exit_snapshot() {
    let Some(address) = format!("{DESKTOP_HOST}:{DESKTOP_PORT}")
        .to_socket_addrs()
        .ok()
        .and_then(|mut addresses| addresses.next())
    else {
        return;
    };
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(800)) else {
        return;
    };
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let _ = stream.set_read_timeout(Some(Duration::from_secs(8)));
    let request = format!(
        "POST /api/backups/exit HTTP/1.1\r\nHost: {DESKTOP_HOST}:{DESKTOP_PORT}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return;
    }
    let mut response = Vec::new();
    let _ = stream.read_to_end(&mut response);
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

    #[cfg(target_os = "windows")]
    Command::new("explorer")
        .arg(&directory)
        .spawn()
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "macos")]
    Command::new("open")
        .arg(&directory)
        .spawn()
        .map_err(|error| error.to_string())?;
    #[cfg(target_os = "linux")]
    Command::new("xdg-open")
        .arg(&directory)
        .spawn()
        .map_err(|error| error.to_string())?;
    Ok(())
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
        .invoke_handler(tauri::generate_handler![choose_backup_directory, open_backup_directory, choose_backup_save_path, reveal_file])
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            fs::create_dir_all(&data_dir)?;
            let database_path = data_dir.join("leeroboer.db");
            let backup_directory = data_dir.join("backups");
            fs::create_dir_all(&backup_directory)?;

            let command = app
                .shell()
                .sidecar("lee-backend-v020")?
                .env("LEE_DATABASE_PATH", database_path.to_string_lossy().to_string())
                .env("LEE_BACKUP_DIR", backup_directory.to_string_lossy().to_string())
                .env("LEE_DESKTOP_MODE", "1")
                .env("LEE_DESKTOP_HOST", DESKTOP_HOST)
                .env("LEE_DESKTOP_PORT", DESKTOP_PORT)
                .env("LEE_CORS_ORIGINS", "*");
            let (mut events, child) = command.spawn()?;
            app.manage(BackendProcess(Mutex::new(Some(child))));

            tauri::async_runtime::spawn(async move {
                while let Some(event) = events.recv().await {
                    match event {
                        CommandEvent::Stdout(line) => {
                            eprintln!("[leeroboer backend] {}", String::from_utf8_lossy(&line));
                        }
                        CommandEvent::Stderr(line) => {
                            eprintln!("[leeroboer backend] {}", String::from_utf8_lossy(&line));
                        }
                        CommandEvent::Error(error) => {
                            eprintln!("[leeroboer backend] {error}");
                        }
                        _ => {}
                    }
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build leeroboer desktop application");

    app.run(|handle, event| {
        if matches!(event, RunEvent::ExitRequested { .. } | RunEvent::Exit) {
            if let Some(state) = handle.try_state::<BackendProcess>() {
                if let Ok(mut process) = state.0.lock() {
                    if let Some(child) = process.take() {
                        request_exit_snapshot();
                        let _ = child.kill();
                    }
                }
            }
        }
    });
}
