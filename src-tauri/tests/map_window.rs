//! Actual WebView2 windows and Tauri events, with isolated assets/profile and no backend.
#![cfg(windows)]

#[path = "../src/map_window.rs"]
mod map_window;
#[path = "../src/window_scaling.rs"]
mod window_scaling;

use std::{
    borrow::Cow,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Listener, Manager, WebviewUrl, WebviewWindowBuilder};

struct IsolatedAssets;
impl tauri::Assets<tauri::Wry> for IsolatedAssets {
    fn get(&self, _: &tauri::utils::assets::AssetKey) -> Option<Cow<'_, [u8]>> {
        Some(Cow::Borrowed(
            br#"<!doctype html><meta charset="utf-8"><h1>Isolated map window test</h1>
        <script>(async()=>{
          const events=window.__TAURI__.event;
          const label=location.search?'story-map':'main';
          const target={target:{kind:'WebviewWindow',label}};
          const report=(type,data={})=>events.emit('native-map-report',{type,...data});
          await events.listen('native-map-ping',e=>report('pong',{value:e.payload}),target);
          await events.listen('workspace-close-requested',()=>report('close-requested'),target);
          await events.listen('map-window-closed',()=>report('closed'),target);
          await report('ready',{query:location.search});
        })().catch(error=>{document.title='error:'+error;});</script>"#,
        ))
    }
    fn iter(&self) -> Box<tauri::utils::assets::AssetsIter<'_>> {
        Box::new(std::iter::empty())
    }
    fn csp_hashes(
        &self,
        _: &tauri::utils::assets::AssetKey,
    ) -> Box<dyn Iterator<Item = tauri::utils::assets::CspHash<'_>> + '_> {
        Box::new(std::iter::empty())
    }
}

#[derive(Default)]
struct Probe {
    opened: usize,
    pongs: usize,
    close_requests: usize,
    closed: usize,
    failures: Vec<String>,
}

fn open(app: &tauri::AppHandle) -> Result<(), String> {
    let main = app.get_webview_window("main").ok_or("main missing")?;
    tauri::async_runtime::block_on(map_window::open_map_window(
        app.clone(),
        main,
        "project & test".into(),
        "map/one".into(),
        None,
        None,
    ))
}

fn report(app: tauri::AppHandle, payload: serde_json::Value) -> Result<(), String> {
    let state = app.state::<Arc<Mutex<Probe>>>();
    match payload["type"].as_str().unwrap_or_default() {
        "ready" if payload["query"] == "" => open(&app)?,
        "ready" => {
            let query = payload["query"].as_str().ok_or("query missing")?;
            let url =
                tauri::Url::parse(&format!("http://test/{query}")).map_err(|e| e.to_string())?;
            let params: std::collections::HashMap<_, _> = url.query_pairs().collect();
            if params.get("window").map(|v| v.as_ref()) != Some("story-map")
                || params.get("project").map(|v| v.as_ref()) != Some("project & test")
                || params.get("map").map(|v| v.as_ref()) != Some("map/one")
            {
                return Err(format!("App URL must retain encoded query: {payload}"));
            }
            state.lock().unwrap().opened += 1;
            let detached = app
                .get_webview_window(map_window::LABEL)
                .ok_or("map missing")?;
            if !map_window::map_window_is_open(app.clone()) || app.webview_windows().len() != 2 {
                return Err("exactly one main and one map must exist".into());
            }
            if map_window::get_map_window_pinned(detached.clone())? {
                return Err("a new/reopened map must start unpinned".into());
            }
            let main = app.get_webview_window("main").ok_or("main missing")?;
            if map_window::set_map_window_pinned(main.clone(), true).is_ok()
                || map_window::get_map_window_pinned(main.clone()).is_ok()
            {
                return Err("main caller must not access the map pin command".into());
            }
            if !map_window::set_map_window_pinned(detached.clone(), true)?
                || !map_window::get_map_window_pinned(detached.clone())?
                || main.is_always_on_top().map_err(|error| error.to_string())?
            {
                return Err("pinning must affect the detached native window only".into());
            }
            if map_window::set_map_window_pinned(detached.clone(), false)?
                || map_window::get_map_window_pinned(detached.clone())?
            {
                return Err("unpin must restore normal native window ordering".into());
            }
            // Repeat the actual production command: focus/reuse, never create a third view.
            open(&app)?;
            if app.webview_windows().len() != 2 {
                return Err("duplicate detached window".into());
            }
            if map_window::close_map_window(app.clone(), detached).is_ok() {
                return Err("detached caller must not close another window".into());
            }
            app.emit_to(map_window::LABEL, "native-map-ping", "chapter-to-node")
                .map_err(|e| e.to_string())?;
        }
        "pong" => {
            if payload["value"] != "chapter-to-node" {
                return Err("native event lost payload".into());
            }
            state.lock().unwrap().pongs += 1;
            app.get_webview_window(map_window::LABEL)
                .ok_or("map missing")?
                .close()
                .map_err(|e| e.to_string())?;
        }
        "close-requested" => {
            state.lock().unwrap().close_requests += 1;
            // CloseRequested must be prevented until frontend's save acknowledgement.
            if !map_window::map_window_is_open(app.clone()) {
                return Err("map closed before save handshake".into());
            }
            map_window::close_map_window(app.clone(), app.get_webview_window("main").unwrap())?;
        }
        "closed" => {
            let closed = {
                let mut probe = state.lock().unwrap();
                probe.closed += 1;
                probe.closed
            };
            if map_window::map_window_is_open(app.clone()) {
                return Err("closed window remained registered".into());
            }
            if closed < 2 {
                open(&app)?;
            } else {
                app.exit(0);
            }
        }
        _ => return Err(format!("unexpected report: {payload}")),
    }
    Ok(())
}

#[test]
fn native_map_creates_reuses_synchronizes_closes_and_reopens() {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let temporary = std::env::temp_dir().join(format!("leeroboer-native-map-{stamp}"));
    std::fs::create_dir_all(&temporary).unwrap();
    let shared = Arc::new(Mutex::new(Probe::default()));
    let mut context = tauri::generate_context!();
    context.config_mut().identifier = format!("io.leeroboer.test.map{stamp}");
    context.config_mut().app.windows[0].create = false;
    context.config_mut().app.security.csp = None;
    context.set_assets(Box::new(IsolatedAssets));
    let profile = temporary.join("profile");
    let app = tauri::Builder::default()
        .any_thread()
        .manage(shared.clone())
        .on_window_event(map_window::handle_event)
        .on_page_load(|view, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                if let Some(window) = view.app_handle().get_webview_window(view.label()) {
                    window_scaling::refresh(&window).unwrap();
                }
            }
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            app.listen("native-map-report", move |event| {
                let app = handle.clone();
                let payload = serde_json::from_str(event.payload()).unwrap();
                std::thread::spawn(move || {
                    if let Err(error) = report(app.clone(), payload) {
                        app.state::<Arc<Mutex<Probe>>>()
                            .lock()
                            .unwrap()
                            .failures
                            .push(error);
                        app.exit(1);
                    }
                });
            });
            let main = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("leeroboer isolated map verification")
                .inner_size(1100.0, 720.0)
                .data_directory(profile)
                .focused(false)
                .build()?;
            window_scaling::install(&main)?;
            Ok(())
        })
        .build(context)
        .unwrap();
    let handle = app.handle().clone();
    let (done, receiver) = std::sync::mpsc::channel::<()>();
    let watchdog = std::thread::spawn(move || {
        if receiver.recv_timeout(Duration::from_secs(30)).is_err() {
            handle.exit(1);
        }
    });
    let exit = app.run_return(|_, _| {});
    let _ = done.send(());
    watchdog.join().unwrap();
    let probe = shared.lock().unwrap();
    assert_eq!(exit, 0, "native map timeout/failure: {:?}", probe.failures);
    assert_eq!(
        (
            probe.opened,
            probe.pongs,
            probe.close_requests,
            probe.closed
        ),
        (2, 2, 2, 2)
    );
    assert!(probe.failures.is_empty(), "{:?}", probe.failures);
    drop(probe);
    let _ = std::fs::remove_dir_all(temporary);
}
