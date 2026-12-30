import Cocoa
import WebKit
setvbuf(stdout, nil, _IOLBF, 0)
let t0 = Date()
func log(_ s: String) { print(String(format: "%7.1f ", Date().timeIntervalSince(t0)) + s) }
let page = """
<script>let k=0,last=Date.now(),worst=0;const say=(m)=>webkit.messageHandlers.pm.postMessage(m);
setInterval(()=>say('MINUTE timer '+document.visibilityState),60000);
setInterval(()=>{const n=Date.now();worst=Math.max(worst,n-last);if(n-last>20000)say('woke after '+(n-last)+' ms');last=n;if(++k%30==0){say('second timer '+k+' longest gap '+worst+' '+document.visibilityState);worst=0}},1000)</script>
"""
final class Ear: NSObject, WKScriptMessageHandler {
  let name: String; init(_ n: String) { name = n }
  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { log("\(name): \(m.body)") }
}
var kept: [Any] = []
func open(_ name: String, _ policy: WKPreferences.InactiveSchedulingPolicy?) -> NSWindow {
  let conf = WKWebViewConfiguration()
  if let policy { conf.preferences.inactiveSchedulingPolicy = policy }
  let ear = Ear(name); conf.userContentController.add(ear, name: "pm")
  let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 400, height: 300), configuration: conf)
  let w = NSWindow(contentRect: view.frame, styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
  w.contentView = view; w.isReleasedWhenClosed = false; w.makeKeyAndOrderFront(nil)
  view.loadHTMLString(page, baseURL: URL(string: "http://localhost/")); kept += [ear, view, w]; return w
}
let app = NSApplication.shared; app.setActivationPolicy(.regular); app.activate(ignoringOtherApps: true)
let plain = open("as PM is", nil), never = open("policy none", WKPreferences.InactiveSchedulingPolicy.none)
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { log("HIDDEN"); plain.orderOut(nil); never.orderOut(nil) }
DispatchQueue.main.asyncAfter(deadline: .now() + 1500) { log("SHOWN"); plain.makeKeyAndOrderFront(nil) }
DispatchQueue.main.asyncAfter(deadline: .now() + 1560) { exit(0) }
Thread { var last = Date(), worst = 0.0, n = 0
  while true { Thread.sleep(forTimeInterval: 5); worst = max(worst, Date().timeIntervalSince(last)); last = Date(); n += 1
    if n % 12 == 0 { log(String(format: "native thread: longest 5 s wait %.1f", worst)); worst = 0 } } }.start()
app.run()
