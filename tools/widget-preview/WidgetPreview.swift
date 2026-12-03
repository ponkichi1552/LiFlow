import AppKit
import WebKit

final class PreviewApp: NSObject, NSApplicationDelegate, WKNavigationDelegate {
    private var window: NSWindow?
    private var resources: URL?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let menu = NSMenu()
        let appMenuItem = NSMenuItem()
        menu.addItem(appMenuItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "LiFlow Widget Previewを終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        NSApp.mainMenu = menu

        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 790, height: 610),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable],
                              backing: .buffered, defer: false)
        window.title = "LiFlow Widget Preview"
        window.contentMinSize = NSSize(width: 400, height: 460)
        window.isReleasedWhenClosed = false
        window.center()

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        window.contentView = webView
        self.window = window
        if let resources = Bundle.main.resourceURL {
            self.resources = resources
            webView.loadFileURL(resources.appendingPathComponent("index.html"), allowingReadAccessTo: resources)
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let page = resources?.appendingPathComponent("index.html").standardizedFileURL
        let url = navigationAction.request.url?.standardizedFileURL
        decisionHandler(url?.isFileURL == true && url == page ? .allow : .cancel)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

let app = NSApplication.shared
let delegate = PreviewApp()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
