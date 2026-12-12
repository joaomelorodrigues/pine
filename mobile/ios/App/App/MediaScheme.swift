// The daemon's pictures, video and sound for the page, at pine-media://daemon/<path on the daemon>:
// what PageClient.shouldInterceptRequest does on Android and the `pine-media:` protocol in
// desktop/electron/main.ts. The rules are the core's (`mediaRequest`, `mediaFromDaemon`): only the
// paths of the MEDIA list, only pictures, video and sound, never SVG. A video or a sound is answered
// in the parts the player asks for (206), so that it can seek.
import Foundation
import PineCore
import WebKit

final class MediaScheme: NSObject, WKURLSchemeHandler {
	/** The pines of the plugin, once it has loaded; before, every request is 404. */
	var pines: () -> Pines? = { nil }
	/** WebKit can stop a request while the SSH channel is still waiting for its first byte. */
	private var requests: [ObjectIdentifier: Task<Void, Never>] = [:]

	deinit { requests.values.forEach { $0.cancel() } }

	func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
		let request = task.request
		let id = ObjectIdentifier(task)
		let asked = request.url.flatMap { mediaRequest($0.absoluteString) }
		let pines = self.pines()
		requests[id] = Task { @MainActor [weak self] in
			defer { self?.requests[id] = nil }
			guard !Task.isCancelled, let url = request.url else { return }
			let answer: MediaAnswer
			if let asked, let pines {
				answer = await pines.media(method: request.httpMethod ?? "GET", path: asked.path, search: asked.search, range: request.value(forHTTPHeaderField: "Range"))
			} else {
				answer = await mediaFromDaemon(nil, method: "GET", path: "", search: "")
			}
			defer { answer.body.close() }
			guard !Task.isCancelled else { return }
			guard let response = HTTPURLResponse(url: url, statusCode: answer.status, httpVersion: "HTTP/1.1", headerFields: answer.headers) else {
				return task.didFailWithError(URLError(.badServerResponse))
			}
			task.didReceive(response)
			do {
				while let data = try await answer.body.next() {
					guard !Task.isCancelled else { return }
					task.didReceive(data)
				}
				if !Task.isCancelled { task.didFinish() }
			} catch {
				if !Task.isCancelled { task.didFailWithError(error) }
			}
		}
	}

	func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
		requests.removeValue(forKey: ObjectIdentifier(task))?.cancel()
	}
}
