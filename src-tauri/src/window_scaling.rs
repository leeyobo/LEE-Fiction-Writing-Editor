//! Proportional desktop UI zoom, independent of language and canvas world zoom.

use tauri::{Manager, Runtime, WebviewWindow, WindowEvent};

#[derive(Debug)]
struct WindowScale {
    reference_width: f64,
    reference_height: f64,
}

impl WindowScale {
    fn new(width: f64, height: f64) -> Self {
        Self {
            reference_width: width,
            reference_height: height,
        }
    }

    fn desired(&self, width: f64, height: f64, expanded: bool) -> Option<f64> {
        if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
            return None; // Minimized/invalid sizes must not corrupt the restore scale.
        }
        if expanded {
            return Some(1.0); // Preserve the existing maximized/fullscreen layout.
        }
        // Use one factor on both axes. Extra space is filled by the existing flex/grid layout.
        Some((width / self.reference_width).min(height / self.reference_height))
    }
}

/// Use WebView page zoom instead of root CSS zoom: viewport units, native dialogs,
/// pointer coordinates and SVG client rectangles remain in the same CSS coordinate system.
pub fn install<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let webview = window.clone();
    window.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }
        ) {
            // Read the latest size, not a queued startup/restore event's stale dimensions.
            let _ = refresh(&webview);
        }
    });
    refresh(window)
}

/// Also called after navigation/reload: WebView2 can reset zoom while loading a page.
pub fn refresh<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let dpi = window.scale_factor()?;
    if !dpi.is_finite() || dpi <= 0.0 {
        return Ok(());
    }
    let size = window.inner_size()?.to_logical::<f64>(dpi);
    // Keep the configured full desktop layout, even when Windows clamps the initial
    // window to a smaller monitor. Using that already-small size would preserve wrapping.
    let reference = window
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == window.label());
    let (width, height) = reference.map_or((1440.0, 900.0), |config| (config.width, config.height));
    let scaling = WindowScale::new(width, height);
    if let Some(next) = scaling.desired(
        size.width,
        size.height,
        window.is_maximized()? || window.is_fullscreen()?,
    ) {
        window.set_zoom(next)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proportional_resize_uses_one_factor_without_accumulating_roundoff() {
        let scaling = WindowScale::new(1440.0, 900.0);
        for _ in 0..20 {
            for factor in [0.75, 1.0, 1.25, 1.5, 2.0] {
                assert_eq!(
                    scaling.desired(1440.0 * factor, 900.0 * factor, false),
                    Some(factor)
                );
            }
        }
    }

    #[test]
    fn single_edge_resize_does_not_stretch_or_crop_content() {
        let scaling = WindowScale::new(1440.0, 900.0);
        assert_eq!(scaling.desired(1080.0, 900.0, false), Some(0.75));
        assert_eq!(scaling.desired(1440.0, 675.0, false), Some(0.75));
        assert_eq!(scaling.desired(1800.0, 900.0, false), Some(1.0));
    }

    #[test]
    fn maximize_and_fullscreen_do_not_replace_the_normal_reference_size() {
        let scaling = WindowScale::new(1440.0, 900.0);
        assert_eq!(scaling.desired(1080.0, 720.0, false), Some(0.75));
        assert_eq!(scaling.desired(1920.0, 1080.0, true), Some(1.0));
        assert_eq!(scaling.desired(3840.0, 2160.0, true), Some(1.0));
        assert_eq!(scaling.desired(1080.0, 720.0, false), Some(0.75));
    }

    #[test]
    fn dpi_changes_are_normalized_before_computing_page_zoom() {
        let scaling = WindowScale::new(1440.0, 900.0);
        for dpi in [1.0, 1.25, 1.5, 2.0] {
            let physical = tauri::PhysicalSize::new(1080.0 * dpi, 720.0 * dpi);
            let logical = physical.to_logical::<f64>(dpi);
            assert_eq!(
                scaling.desired(logical.width, logical.height, false),
                Some(0.75)
            );
        }
    }

    #[test]
    fn minimized_and_invalid_sizes_are_ignored() {
        let scaling = WindowScale::new(1440.0, 900.0);
        for (width, height) in [
            (0.0, 0.0),
            (1440.0, 0.0),
            (f64::NAN, 900.0),
            (f64::INFINITY, 900.0),
        ] {
            assert_eq!(scaling.desired(width, height, false), None);
        }
        assert_eq!(scaling.desired(1440.0, 900.0, false), Some(1.0));
    }
}
