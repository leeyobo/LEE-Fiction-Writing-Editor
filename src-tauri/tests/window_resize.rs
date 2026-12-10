//! Real WebView2 resize smoke test. Uses its own window/profile, never the writing app/backend.
#![cfg(windows)]

#[path = "../src/window_scaling.rs"]
mod window_scaling;

use std::{
    fs,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Default)]
struct Probe {
    step: usize,
    width: f64,
    height: f64,
    failures: Vec<String>,
}

#[tauri::command]
fn resize_report(app: tauri::AppHandle, window: WebviewWindow, report: serde_json::Value) {
    let shared = app.state::<Arc<Mutex<Probe>>>();
    let mut probe = shared.lock().unwrap();
    let step = probe.step;
    let dpi = window.scale_factor().unwrap();
    let size = window.inner_size().unwrap().to_logical::<f64>(dpi);
    let expanded = window.is_maximized().unwrap() || window.is_fullscreen().unwrap();
    let expected = if expanded {
        1.0
    } else {
        (size.width / 1440.0).min(size.height / 900.0)
    };
    let actual = report["dpr"].as_f64().unwrap_or(0.0) / dpi;
    if !expanded
        && (report["width"].as_f64().unwrap_or(0.0) < 1439.0
            || report["height"].as_f64().unwrap_or(0.0) < 899.0)
    {
        probe.failures.push(format!(
            "step {step}: desktop layout viewport must not shrink: {report}"
        ));
    }
    if (actual - expected).abs() > 0.02 {
        probe.failures.push(format!(
            "step {step}: native zoom {actual}, expected {expected}"
        ));
    }
    if let Some(errors) = report["errors"].as_array() {
        for error in errors {
            probe.failures.push(format!("step {step}: {error}"));
        }
    } else {
        probe
            .failures
            .push(format!("invalid browser report: {report}"));
    }
    println!(
        "WebView2 resize step {}: scale={actual:.3}, maximized={expanded}, language={}",
        probe.step, report["language"]
    );
    probe.step += 1;
    if probe.step >= 48 {
        app.exit(0);
        return;
    }
    match probe.step % 12 {
        1 => window
            .set_size(tauri::LogicalSize::new(
                probe.width * 0.8,
                probe.height * 0.8,
            ))
            .unwrap(),
        2 | 6 => {
            if window.is_maximized().unwrap() {
                window.unmaximize().unwrap();
            }
            window
                .set_size(tauri::LogicalSize::new(
                    probe.width * 0.9,
                    probe.height * 0.9,
                ))
                .unwrap();
        }
        4 => window
            .set_size(tauri::LogicalSize::new(
                probe.width * 1.1,
                probe.height * 1.1,
            ))
            .unwrap(),
        5 => window.maximize().unwrap(),
        7 => window
            .set_size(tauri::LogicalSize::new(1024.0, probe.height))
            .unwrap(),
        8 => window
            .set_size(tauri::LogicalSize::new(probe.width, 700.0))
            .unwrap(),
        9 => {
            window.eval("location.reload();").unwrap();
            return;
        }
        10 => window
            .set_size(tauri::LogicalSize::new(1024.0, 700.0))
            .unwrap(),
        _ => window
            .set_size(tauri::LogicalSize::new(probe.width, probe.height))
            .unwrap(),
    }
    if probe.step % 12 == 0 {
        // Language changes reload the real app. Do not retain English text in a
        // later Chinese run (source translation is intentionally one-way).
        window.eval("location.reload();").unwrap();
        return;
    }
    let language = if (probe.step / 12) % 2 == 0 {
        "zh-CN"
    } else {
        "en-US"
    };
    window
        .eval(&format!(
            "window.collectResizeProbe('{}', {});",
            language,
            probe.step >= 24
        ))
        .unwrap();
}

#[test]
fn real_webview_resizes_proportionally_in_both_languages_and_restores_after_maximize() {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let temporary = std::env::temp_dir().join(format!("leeroboer-resize-probe-{stamp}"));
    fs::create_dir_all(&temporary).unwrap();
    let fixture = temporary.join("resize.html");
    let css = include_str!("../../frontend/styles.css");
    let i18n = include_str!("../../frontend/i18n.js");
    let zh = include_str!("../../frontend/locales/zh-CN.json");
    let en = include_str!("../../frontend/locales/en-US.json");
    let markup = include_str!("../../frontend/index.html");
    let toolbar = markup
        .split("<div class=\"map-toolbar\">")
        .nth(1)
        .unwrap()
        .split("<div id=\"mapViewport\"")
        .next()
        .unwrap();
    fs::write(&fixture, format!(r#"<!doctype html><html lang="zh-CN"><meta charset="utf-8">
      <style>{css}</style><style>#probeView{{display:flex;flex-direction:column;min-width:0}}#probeNode{{left:120px;top:80px}}#probeDialog{{width:400px}}</style>
      <body class="desktop-runtime startup-ready"><div class="app-shell"><div class="desktop-titlebar">Resize verification</div><header class="topbar">leeroboer</header><main class="workspace"><aside class="chapter-panel"><h2>作品目录</h2><button class="project-transfer-button">⇅ 导入/导出</button></aside><section id="probeView"><div class="map-toolbar">{toolbar}<div id="mapViewport" class="map-viewport"><svg class="edge-layer"><line id="probeEdge" x1="288" y1="121" x2="390" y2="121" stroke="blue"/></svg><div class="node-layer"><article id="probeNode" class="story-node"><div class="node-inner"><strong class="node-label">User text</strong></div></article></div><aside class="minimap-panel"><div class="minimap-handle"><strong>画布导航</strong><span>拖动此处移动缩略图</span></div><svg class="minimap-svg"></svg><div class="minimap-actions"><button>锁定抓手</button><button>回到中心</button></div></aside></div></section></main></div><dialog id="probeDialog" class="modal"><form method="dialog"><h2>确认删除章节？</h2><button value="cancel">取消</button></form></dialog>
            <script>
                let reportSequence = 0;
                window.sendResizeReport = report => {{document.title='resize-report:'+JSON.stringify({{sequence:++reportSequence,width:innerWidth,height:innerHeight,...report}});}};
                window.addEventListener('error',event=>sendResizeReport({{dpr:devicePixelRatio,language:document.documentElement.lang,errors:[event.message]}}));
                window.addEventListener('unhandledrejection',event=>sendResizeReport({{dpr:devicePixelRatio,language:document.documentElement.lang,errors:[String(event.reason)]}}));
            </script><script>{i18n}</script><script>
        const catalogs = {{'zh-CN':{zh},'en-US':{en}}};
        window.fetch = async url => ({{ok:true,json:async()=>catalogs[url.includes('en-US')?'en-US':'zh-CN']}});
                window.collectResizeProbe = async (language, night=false) => {{
                    document.body.classList.toggle('night-mode',night);
          localStorage.setItem('motu.language',language); await MotuI18n.init();
          setTimeout(() => {{
            const errors = [], check=(ok,message)=>{{if(!ok)errors.push(message)}};
            const shell=document.querySelector('.app-shell').getBoundingClientRect();
            check(Math.abs(shell.width-innerWidth)<2 && Math.abs(shell.height-innerHeight)<2,'viewport units fill resized window');
            check(document.documentElement.scrollWidth<=innerWidth+1,'no page-wide horizontal overflow');
            const node=document.querySelector('#probeNode'), nr=node.getBoundingClientRect(), vp=document.querySelector('#mapViewport').getBoundingClientRect();
            check(Math.abs(nr.width-168)<1,'node stays in world CSS units, not doubly scaled');
            check(Math.abs(nr.left-vp.left-120)<1,'canvas pointer and node coordinate system stays aligned');
            check(getComputedStyle(document.documentElement).zoom==='1','no root CSS zoom feedback loop');
            check(getComputedStyle(document.querySelector('.map-toolbar')).zoom===(language==='en-US'?'0.88':'1'),'existing English toolbar ratio preserved');
            check(getComputedStyle(document.querySelector('.minimap-handle strong')).fontSize===(language==='en-US'?'10.56px':'12px'),'existing minimap language ratio preserved');
                        if (innerWidth >= 1439) {{
                            const buttons=[...document.querySelectorAll('.flow-palette button')];
                            const tops=buttons.map(button=>button.getBoundingClientRect().top);
                            check(Math.max(...tops)-Math.min(...tops)<1,'all shape buttons stay in one row, never reflow into two rows');
                            check(innerHeight>=899,'full desktop height is retained in layout units');
                        }}
            const hit=document.elementFromPoint(nr.left+nr.width/2,nr.top+nr.height/2);
            check(hit===node || node.contains(hit),'node pointer hit test works at page zoom');
            const edge=document.querySelector('#probeEdge'), p=edge.getPointAtLength(0).matrixTransform(edge.getScreenCTM());
            check(Math.abs(p.x-nr.right)<1,'SVG edge stays on node at native page zoom');
            const dialog=document.querySelector('#probeDialog');dialog.showModal();
            const dr=dialog.getBoundingClientRect();check(Math.abs(dr.left+dr.width/2-innerWidth/2)<2,'native dialog stays centered');
            dialog.close();
            window.sendResizeReport({{dpr:devicePixelRatio,language,errors}});
          }},650);
        }};
      </script></body></html>"#)).unwrap();

    let shared = Arc::new(Mutex::new(Probe::default()));
    let setup_probe = shared.clone();
    let profile = temporary.join("webview-profile");
    let html = fs::read(&fixture).unwrap();
    let mut context = tauri::generate_context!();
    // Exercise the same configured reference dimensions as the production window,
    // but do not auto-create the real application window or launch its backend.
    context.config_mut().app.windows[0].label = "resize-probe".into();
    context.config_mut().app.windows[0].create = false;
    context.config_mut().app.security.csp = None;
    let app = tauri::Builder::default()
        .any_thread()
        .manage(shared.clone())
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                let window = webview
                    .app_handle()
                    .get_webview_window("resize-probe")
                    .unwrap();
                window_scaling::refresh(&window).unwrap();
                let shared = webview.state::<Arc<Mutex<Probe>>>();
                let probe = shared.lock().unwrap();
                let language = if (probe.step / 12) % 2 == 0 {
                    "zh-CN"
                } else {
                    "en-US"
                };
                window
                    .eval(&format!(
                        "window.collectResizeProbe('{}', {});",
                        language,
                        probe.step >= 24
                    ))
                    .unwrap();
            }
        })
        .register_uri_scheme_protocol("resize", move |_, _| {
            tauri::http::Response::builder()
                .header("Content-Type", "text/html; charset=utf-8")
                .body(html.clone())
                .unwrap()
        })
        .invoke_handler(tauri::generate_handler![resize_report])
        .setup(move |app| {
            let report_app = app.handle().clone();
            let window = WebviewWindowBuilder::new(
                app,
                "resize-probe",
                WebviewUrl::External(tauri::Url::parse("http://resize.localhost/").unwrap()),
            )
            .title("leeroboer — isolated resize verification")
            .inner_size(1100.0, 720.0)
            .decorations(false)
            .focused(false)
            .on_document_title_changed(move |window, title| {
                if let Some(report) = title.strip_prefix("resize-report:") {
                    // Do not resize a WebView reentrantly inside its COM title callback.
                    // Real window drags/commands arrive through the native event loop.
                    let report = serde_json::from_str(report).unwrap();
                    let app = report_app.clone();
                    std::thread::spawn(move || resize_report(app, window, report));
                }
            })
            .data_directory(profile)
            .build()?;
            let size = window
                .inner_size()?
                .to_logical::<f64>(window.scale_factor()?);
            {
                let mut probe = setup_probe.lock().unwrap();
                probe.width = size.width;
                probe.height = size.height;
            }
            window_scaling::install(&window)?;
            Ok(())
        })
        .build(context)
        .expect("isolated resize test window");
    let handle = app.handle().clone();
    // A timeout guard without polling; it closes only this test app if IPC never reports.
    let (done, receiver) = std::sync::mpsc::channel::<()>();
    let watchdog = std::thread::spawn(move || {
        if receiver
            .recv_timeout(std::time::Duration::from_secs(60))
            .is_err()
        {
            handle.exit(1);
        }
    });
    let exit = app.run_return(|_, _| {});
    let _ = done.send(());
    watchdog.join().unwrap();
    let probe = shared.lock().unwrap();
    assert_eq!(exit, 0, "resize test timed out: {:?}", probe.failures);
    assert_eq!(
        probe.step, 48,
        "all native resize/maximize/restore/reload stages must run in both languages and themes"
    );
    assert!(probe.failures.is_empty(), "{:?}", probe.failures);
    drop(probe);
    let _ = fs::remove_dir_all(temporary);
}
