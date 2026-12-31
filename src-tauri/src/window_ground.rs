// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

//! Linux: what lies behind the page in a window of PM's, and when it is painted.
//!
//! GTK 3 gives every window a ground in the desktop theme's colour, painted by the processor, over the whole
//! window and again for every picture the page shows. WebKitGTK asks for the whole window each time, and at a
//! scale between 100 and 200 % GTK works at 200 %: on a 2560x1600 screen at 125 % that is ten million pixels,
//! sixty times a second, all of them under a page that covers every one. It was most of what PM's own process
//! did while anything moved, and the page's next picture waited for it.
//!
//! So the ground is painted only while some of it can be seen: until the page has loaded, while the window is
//! being resized (the page's last picture is then smaller than the window for a moment) or has just come back,
//! and while the page doesn't reach every edge. A window that is see-through already (the meeting pill) paints its own and is left alone.

use std::cell::Cell;
use std::rc::Rc;
use std::time::{Duration, Instant};

use gtk::glib;
use gtk::prelude::*;
use webkit2gtk::{LoadEvent, WebView, WebViewExt};

/// How long after a change (a new page, a new size, the window coming back) the page may still show its last
/// picture, or none.
const SETTLE: Duration = Duration::from_millis(700);

/// What is known of the page in a window.
#[derive(Clone, Copy)]
struct Page {
    loaded: bool,
    /// The last time something changed that the page needs a new picture for.
    since: Instant,
    /// The window's size when it was last drawn.
    size: (i32, i32),
}

/// Whether the page hides all of the ground: it has loaded, it reaches every edge of the window, and nothing
/// has changed for [`SETTLE`]. `page` is the page's place in the window, `window` the window's size.
fn hidden(
    loaded: bool,
    still_for: Duration,
    page: (i32, i32, i32, i32),
    window: (i32, i32),
) -> bool {
    let (x, y, width, height) = page;
    loaded
        && still_for >= SETTLE
        && x <= 0
        && y <= 0
        && x + width >= window.0
        && y + height >= window.1
}

/// Stop GTK painting the ground of `webview`'s window for every picture, and paint it here when it shows.
/// On the main thread, from `with_webview`.
pub fn spare(webview: &WebView) {
    let Some(window) = webview
        .toplevel()
        .and_then(|top| top.downcast::<gtk::Window>().ok())
    else {
        return;
    };
    if window.is_app_paintable() {
        return;
    }
    window.set_app_paintable(true);

    let page = Rc::new(Cell::new(Page {
        loaded: false,
        since: Instant::now(),
        size: (0, 0),
    }));
    let changed = |page: &Rc<Cell<Page>>, loaded: Option<bool>| {
        let before = page.get();
        page.set(Page {
            loaded: loaded.unwrap_or(before.loaded),
            since: Instant::now(),
            ..before
        });
    };
    webview.connect_load_changed({
        let page = page.clone();
        move |_, event| changed(&page, Some(event == LoadEvent::Finished))
    });
    webview.connect_web_process_terminated({
        let page = page.clone();
        move |_, _| changed(&page, Some(false))
    });
    webview.connect_map({
        let page = page.clone();
        move |_| changed(&page, None)
    });
    let webview = webview.downgrade();
    window.connect_draw(move |window, cr| {
        let size = (window.allocated_width(), window.allocated_height());
        if page.get().size != size {
            page.set(Page { size, ..page.get() });
            changed(&page, None);
        }
        let covered = webview.upgrade().is_some_and(|view| {
            let at = view
                .translate_coordinates(window, 0, 0)
                .unwrap_or((i32::MAX, i32::MAX));
            let place = (at.0, at.1, view.allocated_width(), view.allocated_height());
            view.is_mapped() && hidden(page.get().loaded, page.get().since.elapsed(), place, size)
        });
        if !covered {
            // What GTK would have painted itself.
            gtk::render_background(
                &window.style_context(),
                cr,
                0.0,
                0.0,
                f64::from(size.0),
                f64::from(size.1),
            );
        }
        glib::Propagation::Proceed
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ground_is_painted_only_while_some_of_it_shows() {
        let long = Duration::from_secs(5);
        let all = (0, 0, 1100, 740);
        assert!(hidden(true, long, all, (1100, 740)));
        // Before the page is there, and after its process has died.
        assert!(!hidden(false, long, all, (1100, 740)));
        // The page's last picture is still the size the window had before.
        assert!(!hidden(true, Duration::from_millis(50), all, (1100, 740)));
        // Something lies beside, above or under the page.
        assert!(!hidden(true, long, all, (1101, 740)));
        assert!(!hidden(true, long, all, (1100, 741)));
        assert!(!hidden(true, long, (0, 6, 1100, 740), (1100, 740)));
        assert!(!hidden(true, long, (i32::MAX, i32::MAX, 0, 0), (0, 0)));
    }
}
