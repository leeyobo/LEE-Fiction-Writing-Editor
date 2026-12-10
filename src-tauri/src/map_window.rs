//! A second view of the existing workspace, never a second backend/application.
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "story-map";

#[tauri::command]
pub async fn open_map_window(
    app: tauri::AppHandle,
    window: WebviewWindow,
    project_id: String,
    map_id: String,
    x: Option<f64>,
    y: Option<f64>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the writing window can detach the story map".into());
    }
    if let Some(existing) = app.get_webview_window(LABEL) {
        existing.unminimize().map_err(|error| error.to_string())?;
        return existing.set_focus().map_err(|error| error.to_string());
    }
    let query = tauri::Url::parse_with_params(
        "http://localhost/",
        &[
            ("window", "story-map"),
            ("project", &project_id),
            ("map", &map_id),
        ],
    )
    .map_err(|error| error.to_string())?;
    let url = format!("index.html?{}", query.query().unwrap_or_default());
    let mut builder = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App(url.into()))
        .title("leeroboer — Story Map")
        .inner_size(1200.0, 800.0)
        .min_inner_size(800.0, 560.0)
        .decorations(false)
        .resizable(true);
    if let (Some(x), Some(y)) = (x, y) {
        if x.is_finite() && y.is_finite() {
            builder = builder.position(x - 100.0, y.max(0.0));
        }
    }
    let detached = builder.build().map_err(|error| error.to_string())?;
    crate::window_scaling::install(&detached).map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn map_window_is_open(app: tauri::AppHandle) -> bool {
    app.get_webview_window(LABEL).is_some()
}

#[tauri::command]
pub fn get_map_window_pinned(window: WebviewWindow) -> Result<bool, String> {
    if window.label() != LABEL {
        return Err("Only the detached map window supports pinning".into());
    }
    window.is_always_on_top().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn set_map_window_pinned(window: WebviewWindow, pinned: bool) -> Result<bool, String> {
    if window.label() != LABEL {
        return Err("Only the detached map window supports pinning".into());
    }
    window
        .set_always_on_top(pinned)
        .map_err(|error| error.to_string())?;
    window.is_always_on_top().map_err(|error| error.to_string())
}

#[tauri::command]
pub fn close_map_window(app: tauri::AppHandle, window: WebviewWindow) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Only the writing window can close the detached map".into());
    }
    if let Some(detached) = app.get_webview_window(LABEL) {
        detached.destroy().map_err(|error| error.to_string())?;
    }
    Ok(())
}

pub fn handle_event(window: &tauri::Window, event: &tauri::WindowEvent) {
    match event {
        tauri::WindowEvent::CloseRequested { api, .. }
            if window.label() == LABEL || window.label() == "main" =>
        {
            // The frontend flushes both windows before invoking close_window (destroy).
            api.prevent_close();
            let _ = window.emit_to(window.label(), "workspace-close-requested", ());
        }
        tauri::WindowEvent::Destroyed if window.label() == LABEL => {
            if let Some(main) = window.app_handle().get_webview_window("main") {
                let _ = main.emit_to("main", "map-window-closed", ());
            }
        }
        _ => {}
    }
}
