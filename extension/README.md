# Save to PM, for Firefox and Chrome

A button in the browser that hands the page you are looking at to the PM on the same computer. Mark text on the
page first, and it comes along. The same is in the right-click menu, where a link on a page can be saved
without opening it. PM comes up with its window for saving a link, filled in, and keeps nothing before you press
Save there.

## How it reaches PM

The installers register the address `atlas-pm:` with the system. The button opens
`atlas-pm:save?url=…&title=…&text=…`, the browser asks whether to open PM, and the system starts PM with it or
tells the PM that is running (`src-tauri/src/open_anywhere/handed.rs`). Nothing goes over the internet, no port is
open, and there is nothing to set up. An address holds 2,000 letters at most, so a long text that was marked is
cut: paste it in PM's window instead.

It may look at a page only when you press the button (`activeTab`): it has no access to sites of its own.

Not yet: the AppImage on Linux, which has no installer to register the address. The rpm and the deb do.

## Trying it

Install a PM that has the address (`plugins.deep-link` in `src-tauri/tauri.conf.json`), then:

- **Chrome:** `chrome://extensions` → Developer mode → Load unpacked → this folder. It stays.
- **Firefox:** `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → `manifest.json`. It goes when
  Firefox closes. To stay, it has to be signed by Mozilla.

## Giving it to people

Both need an account of the publisher. `git archive --format=zip -o save-to-pm.zip HEAD:extension` makes the file
both take. Raise `version` in `manifest.json` each time.

- **Firefox:** <https://addons.mozilla.org/developers/>, free. "On your own" gives back a signed file to hand out
  without a listing.
- **Chrome:** <https://chrome.google.com/webstore/devconsole/>, which costs a small fee once.
