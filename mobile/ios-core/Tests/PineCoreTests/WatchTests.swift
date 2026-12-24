import Foundation
import Testing
@testable import PineCore

private final class Posts: @unchecked Sendable {
	private let lock = NSLock()
	private var list: [[String: Any]] = []
	func add(_ url: String, _ body: [String: Any]?) { lock.withLock { list.append(["url": url, "body": body ?? [:]]) } }
	var all: [[String: Any]] { lock.withLock { list } }
}

struct WatchTests {
	@Test("what the watch may ask", arguments: try cases("watch"))
	func watch(_ c: Case) async {
		let posts = Posts()
		let desk = WatchDesk(fresh: { "fresh" }) { method, url, body in
			if method == "POST" { posts.add(url, body) }
			guard let data = (c.fields["daemon"] as? [String: Any])?[url] else { return CallResult(ok: false, status: 404, data: ["error": "not found"]) }
			return CallResult(ok: true, status: 200, data: data)
		}
		let answer = await desk.answer(c.fields["ask"] as! [String: Any])
		#expect(NSDictionary(dictionary: answer).isEqual(to: c.fields["expect"] as! [String: Any]), "answered \(answer)")
		#expect(NSArray(array: posts.all).isEqual(to: c.fields["posts"] as! [Any]), "posted \(posts.all)")
	}
}
