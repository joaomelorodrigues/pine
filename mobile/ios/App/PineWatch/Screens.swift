// The watch's screens: what needs the owner and the agents, an agent's latest chat, its other chats,
// and one request or question. Each asks the iPhone anew while it is in front.
import SwiftUI

/** What the phone last answered, and what went wrong since; asked again after `every` seconds while in front. */
private struct Live<Value, Content: View>: View {
	let key: String
	var every: (Value?) -> Double = { _ in 10 }
	let read: () async throws -> Value
	@ViewBuilder let content: (Value, String?) -> Content
	@State private var value: Value?
	@State private var trouble: String?
	@State private var round = 0
	@Environment(\.scenePhase) private var phase

	var body: some View {
		Group {
			if let value {
				content(value, trouble)
			} else if let trouble {
				ScrollView {
					VStack(spacing: 10) {
						Text(trouble).font(.footnote).multilineTextAlignment(.center)
						Button("Try again") { self.trouble = nil; round += 1 }
					}
				}
			} else {
				ProgressView()
			}
		}
		.task(id: "\(key) \(round) \(phase == .active)") {
			guard phase == .active else { return }
			while !Task.isCancelled {
				do {
					let next = try await read()
					if Task.isCancelled { return }
					value = next
					trouble = nil
				} catch {
					if Task.isCancelled { return }
					trouble = error.localizedDescription
				}
				try? await Task.sleep(for: .seconds(every(value)))
			}
		}
	}
}

/** A button's words, across the whole screen: easy to hit. */
private struct Wide: View {
	let text: String
	init(_ text: String) { self.text = text }
	var body: some View { Text(text).frame(maxWidth: .infinity) }
}

/** Text to read, off the round corners of the screen. */
private struct Words: View {
	let text: String
	init(_ text: String) { self.text = text }
	var body: some View { Text(text).frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 6) }
}

private struct Failure: View {
	let text: String?
	var body: some View {
		if let text { Text(text).font(.footnote).foregroundStyle(.red) }
	}
}

struct HomeScreen: View {
	let pine: any Pine
	@State private var brand: Brand?

	var body: some View {
		NavigationStack {
			Live(key: "home", read: { try await pine.ask("home") as Home }) { home, trouble in
				List {
					Failure(text: trouble)
					if !home.asks.isEmpty {
						Section {
							ForEach(home.asks, id: \.self) { ask in
								NavigationLink(value: ask) {
									VStack(alignment: .leading, spacing: 2) {
										Text("\(ask.called) needs you").font(.caption).foregroundStyle(.tint)
										Text(ask.said ?? ask.text).lineLimit(3)
									}
								}
							}
						}
					}
					Section {
						ForEach(home.agents) { agent in
							NavigationLink(value: agent) {
								HStack {
									Face(face: agent.face, color: Color(hex: agent.color) ?? .pine).frame(width: 30)
									VStack(alignment: .leading) {
										Text(agent.called).lineLimit(1)
										if agent.busy { Text("Working").font(.caption2).foregroundStyle(.secondary) }
									}
								}
							}
						}
					}
				}
				.navigationTitle { BrandMark(brand: brand) }
				.navigationBarTitleDisplayMode(.inline)
			}
			// Asked until it is known, and then no more: it hardly changes. Until then it is pine's own.
			.task {
				var known = false
				while !known, !Task.isCancelled {
					if let own = try? await pine.ask("brand") as Brand { (brand, known) = (own, true) } else {
						brand = brand ?? Brand()
						try? await Task.sleep(for: .seconds(10))
					}
				}
			}
			.navigationDestination(for: Agent.self) { ChatScreen(pine: pine, agent: $0.id, name: $0.called) }
			.navigationDestination(for: Ask.self) { AskScreen(pine: pine, ask: $0) }
		}
	}
}

private struct ChatScreen: View {
	let pine: any Pine
	let agent: String
	let name: String
	/** The chat stays the one that was opened, also when another of the agent's gets newer meanwhile. */
	@State private var session: String?
	@State private var fresh = false
	@State private var picking = false
	/** How often a chat was picked: each starts anew, with nothing left of the one before. */
	@State private var picked = 0
	@State private var sent = 0

	var body: some View {
		Live(key: "\(fresh) \(sent)", every: { $0?.busy == true ? 3 : 10 }, read: read) { talk, trouble in
			ScrollViewReader { scroll in
				ScrollView {
					VStack(spacing: 8) {
						ForEach(talk.messages) { Bubble(message: $0).id($0.id) }
						if talk.busy { Text("Working…").font(.footnote).foregroundStyle(.secondary) }
						Failure(text: trouble)
						Reply(label: talk.messages.isEmpty ? "Message" : "Reply") { text in
							var fields: [String: Any] = ["agent": agent, "text": text]
							if let to = talk.session { fields["session"] = to }
							session = (try await pine.ask("send", fields) as Sent).session
							fresh = false
							sent += 1
						}
						Button { picking = true } label: { Wide("Chats") }.tint(.gray).foregroundStyle(.white)
					}
				}
				// The newest message is what the owner came for: the start of it, since it may be long.
				.onChange(of: talk.messages.last?.id, initial: true) { _, last in
					if let last { scroll.scrollTo(last, anchor: .top) }
				}
			}
			.navigationTitle(talk.title.isEmpty ? name : talk.title)
		}
		.id(picked)
		.sheet(isPresented: $picking) {
			ChatsScreen(pine: pine, agent: agent) {
				session = $0
				fresh = $0 == nil
				picked += 1
				picking = false
			}
		}
	}

	private func read() async throws -> Talk {
		if fresh { return Talk(session: nil, title: "New chat", busy: false, messages: []) }
		var fields = ["agent": agent]
		if let session { fields["session"] = session }
		let talk: Talk = try await pine.ask("chat", fields)
		session = talk.session
		return talk
	}
}

/** pine's mark (desktop/src/components/logo.tsx), for who has no logo of their own. */
private struct PineMark: Shape {
	func path(in box: CGRect) -> Path {
		let arm = box.width * 240 / 520
		return Path { p in
			p.addRect(CGRect(x: box.minX, y: box.minY, width: box.width, height: arm))
			p.addRect(CGRect(x: box.maxX - arm, y: box.minY + arm, width: arm, height: box.height - arm))
		}
	}
}

private struct BrandMark: View {
	let brand: Brand?

	var body: some View {
		if let brand {
			HStack(spacing: 4) {
				if let picture = brand.picture {
					Image(uiImage: picture).resizable().scaledToFit().frame(width: 18, height: 18)
				} else {
					PineMark().fill(.tint).frame(width: 10, height: 10)
				}
				if !brand.bare { Text(brand.name).foregroundStyle(.tint) }
			}
			.accessibilityElement()
			.accessibilityLabel(brand.name)
		}
	}
}

/** An agent's chats, to open another one, or (nil) a new one. */
private struct ChatsScreen: View {
	let pine: any Pine
	let agent: String
	let open: (String?) -> Void

	var body: some View {
		Live(key: agent, read: { try await pine.ask("chats", ["agent": agent]) as Chats }) { list, trouble in
			List {
				Failure(text: trouble)
				Button { open(nil) } label: { Label("New chat", systemImage: "plus") }.foregroundStyle(.tint)
				ForEach(list.chats) { chat in
					Button { open(chat.session) } label: {
						VStack(alignment: .leading) {
							Text(chat.title.isEmpty ? "Untitled" : chat.title).lineLimit(2)
							if chat.busy { Text("Working").font(.caption2).foregroundStyle(.secondary) }
						}
					}
				}
			}
		}
	}
}

private struct Bubble: View {
	let message: Message

	var body: some View {
		let mine = message.who == "you"
		Text(message.text)
			.font(.footnote)
			.foregroundStyle(message.who == "error" ? .red : .primary)
			.padding(.horizontal, 10)
			.padding(.vertical, 7)
			.background(mine ? Color.pine.opacity(0.28) : Color.gray.opacity(0.22), in: .rect(cornerRadius: 14))
			.frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
			.padding(mine ? .leading : .trailing, 14)
	}
}

/**
 * Words of the owner's, spoken or typed with the watch's own input, and sent only once they were seen, on a
 * screen of their own. Left without sending, they wait behind the button.
 */
private struct Reply: View {
	let label: String
	let send: (String) async throws -> Void
	/** Once they are sent and their screen is gone. */
	var done: () -> Void = {}
	@State private var draft = ""
	@State private var reading = false
	@State private var trouble: String?
	@State private var sending = false

	var body: some View {
		Group {
			if draft.isEmpty {
				write { Label(label, systemImage: "mic").frame(maxWidth: .infinity) }
			} else {
				Button { reading = true } label: { Wide("Draft") }
			}
		}
		.buttonStyle(.borderedProminent).foregroundStyle(.black)
		.sheet(isPresented: $reading) {
			ScrollView {
				VStack(spacing: 10) {
					Text(draft).font(.title3).multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.horizontal, 6)
					Failure(text: trouble)
					Button(action: go) { Wide(sending ? "Sending…" : "Send") }.buttonStyle(.borderedProminent).foregroundStyle(.black)
					write { Wide("Write again") }.tint(.gray).foregroundStyle(.white)
				}
			}
			.disabled(sending)
		}
	}

	private func write(@ViewBuilder _ button: () -> some View) -> some View {
		TextFieldLink(prompt: Text(label), label: button) { words in
			let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
			if words.isEmpty { return }
			(draft, trouble, reading) = (words, nil, true)
		}
	}

	private func go() {
		sending = true
		trouble = nil
		Task {
			do {
				try await send(draft)
				reading = false
				draft = ""
				done()
			} catch {
				trouble = error.localizedDescription
			}
			sending = false
		}
	}
}

private struct AskScreen: View {
	let pine: any Pine
	/** As it was read when it was opened, so that a yes is to what was shown. */
	let ask: Ask
	@State private var trouble: String?
	@State private var sending = false
	@State private var sure = false
	@State private var picked: Set<String> = []
	@Environment(\.dismiss) private var dismiss

	var body: some View {
		ScrollView {
			VStack(spacing: 8) {
				// The agent's own words first, then what pine itself says of it.
				if let said = ask.said { Words(said) }
				Words(ask.text).foregroundStyle(ask.said == nil ? .primary : .secondary)
				if let does = ask.does { Words(does).foregroundStyle(.secondary) }
				if let code = ask.code {
					Text(code).font(.system(.caption2, design: .monospaced)).padding(8)
						.frame(maxWidth: .infinity, alignment: .leading)
						.background(Color.gray.opacity(0.22), in: .rect(cornerRadius: 10))
				}
				if let why = ask.why, !why.isEmpty { Words(why).font(.footnote).foregroundStyle(ask.critical == true ? .red : .secondary) }
				if ask.approval { decision } else { answers }
				Failure(text: trouble)
			}
		}
		.disabled(sending)
		.navigationTitle(ask.called)
		.confirmationDialog("Allow this?", isPresented: $sure, titleVisibility: .visible) {
			Button("Allow", role: .destructive) { tell("decide", ["allow": true]) }
		} message: {
			Text("It may not be possible to undo it.")
		}
	}

	@ViewBuilder private var decision: some View {
		if ask.phone == true {
			Words("Answer this one on your phone or computer.").foregroundStyle(.tint)
		} else {
			Button { if ask.critical == true { sure = true } else { tell("decide", ["allow": true]) } } label: { Wide("Allow") }.buttonStyle(.borderedProminent).foregroundStyle(.black)
		}
		Button { tell("decide", ["allow": false]) } label: { Wide("Deny") }.tint(.gray).foregroundStyle(.white)
	}

	@ViewBuilder private var answers: some View {
		let options = ask.options ?? []
		ForEach(options, id: \.self) { option in
			if ask.many == true {
				Toggle(option, isOn: Binding(get: { picked.contains(option) }, set: { if $0 { picked.insert(option) } else { picked.remove(option) } }))
			} else {
				Button { tell("answer", ["text": option]) } label: { Wide(option) }
			}
		}
		if ask.many == true {
			Button { tell("answer", ["text": options.filter(picked.contains).joined(separator: ", ")]) } label: { Wide("Send") }.buttonStyle(.borderedProminent).foregroundStyle(.black).disabled(picked.isEmpty)
		}
		Reply(label: options.isEmpty ? "Answer" : "Something else") { text in
			let _: Done = try await pine.ask("answer", ["id": ask.id.plain, "text": text])
		} done: {
			dismiss()
		}
	}

	private func tell(_ op: String, _ fields: [String: Any]) {
		sending = true
		trouble = nil
		Task {
			do {
				let _: Done = try await pine.ask(op, fields.merging(["id": ask.id.plain]) { $1 })
				dismiss()
			} catch {
				trouble = error.localizedDescription
			}
			sending = false
		}
	}
}
