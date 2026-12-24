// The watch's screens: what needs the owner and the agents, an agent's chats, one chat, and one
// request or question. Each asks the iPhone anew while it is in front.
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

private struct Failure: View {
	let text: String?
	var body: some View {
		if let text { Text(text).font(.footnote).foregroundStyle(.red) }
	}
}

struct HomeScreen: View {
	let pine: any Pine

	var body: some View {
		NavigationStack {
			Live(key: "home", read: { try await pine.ask("home") as Home }) { home, trouble in
				List {
					Failure(text: trouble)
					if !home.asks.isEmpty {
						Section("Needs you") {
							ForEach(home.asks, id: \.self) { ask in
								NavigationLink(value: ask) {
									VStack(alignment: .leading, spacing: 2) {
										Text(ask.agent).font(.caption).foregroundStyle(.tint)
										Text(ask.said ?? ask.text).lineLimit(3)
									}
								}
							}
						}
					}
					Section("Agents") {
						ForEach(home.agents) { agent in
							NavigationLink(value: agent) {
								HStack {
									Circle().fill(Color(hex: agent.color) ?? .pine).frame(width: 10, height: 10)
									VStack(alignment: .leading) {
										Text(agent.id).lineLimit(1)
										if agent.busy { Text("Working").font(.caption2).foregroundStyle(.secondary) }
									}
								}
							}
						}
					}
				}
				.navigationTitle(home.computer.flatMap { $0.isEmpty ? nil : $0 } ?? "Pine")
			}
			.navigationDestination(for: Agent.self) { ChatsScreen(pine: pine, agent: $0.id) }
			.navigationDestination(for: Ask.self) { AskScreen(pine: pine, ask: $0) }
			.navigationDestination(for: Place.self) { ChatScreen(pine: pine, agent: $0.agent, session: $0.session) }
		}
	}
}

/** One chat, or a new one, which has no name until its first message is sent. */
private struct Place: Hashable {
	let agent: String
	let session: String?
}

private struct ChatsScreen: View {
	let pine: any Pine
	let agent: String

	var body: some View {
		Live(key: agent, every: { _ in 15 }, read: { try await pine.ask("chats", ["agent": agent]) as Chats }) { list, trouble in
			List {
				Failure(text: trouble)
				NavigationLink(value: Place(agent: agent, session: nil)) { Label("New chat", systemImage: "plus").foregroundStyle(.tint) }
				ForEach(list.chats) { chat in
					NavigationLink(value: Place(agent: agent, session: chat.session)) {
						VStack(alignment: .leading, spacing: 2) {
							Text(chat.title).lineLimit(2)
							if chat.busy {
								Text("Working").font(.caption2).foregroundStyle(.tint)
							} else if chat.last > 0 {
								Text(Date(timeIntervalSince1970: chat.last / 1000), format: .relative(presentation: .named)).font(.caption2).foregroundStyle(.secondary)
							}
						}
					}
				}
			}
		}
		.navigationTitle(agent)
	}
}

private struct ChatScreen: View {
	let pine: any Pine
	let agent: String
	@State var session: String?
	@State private var sent = 0

	var body: some View {
		Live(key: "\(session ?? "") \(sent)", every: { $0?.busy == true ? 3 : 10 }, read: read) { talk, trouble in
			ScrollViewReader { scroll in
				ScrollView {
					LazyVStack(alignment: .leading, spacing: 8) {
						ForEach(talk.messages) { Bubble(message: $0).id($0.id) }
						if talk.busy { Text("Working…").font(.footnote).foregroundStyle(.secondary) }
						Failure(text: trouble)
						Reply(label: talk.messages.isEmpty ? "Message" : "Reply") { text in
							var fields: [String: Any] = ["agent": agent, "text": text]
							if let session { fields["session"] = session }
							session = (try await pine.ask("send", fields) as Sent).session
							sent += 1
						}
					}
				}
				// The newest message is what the owner came for: the start of it, since it may be long.
				.onChange(of: talk.messages.last?.id, initial: true) { _, last in
					if let last { scroll.scrollTo(last, anchor: .top) }
				}
			}
		}
		.navigationTitle(agent)
	}

	private func read() async throws -> Talk {
		guard let session else { return Talk(busy: false, messages: []) }
		return try await pine.ask("chat", ["agent": agent, "session": session])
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

/** Words of the owner's, spoken or typed with the watch's own input, and sent only once they were seen. */
private struct Reply: View {
	let label: String
	let send: (String) async throws -> Void
	@State private var draft = ""
	@State private var trouble: String?
	@State private var sending = false

	var body: some View {
		VStack(spacing: 6) {
			if draft.isEmpty {
				TextFieldLink(prompt: Text(label)) { Label(label, systemImage: "mic").frame(maxWidth: .infinity) } onSubmit: { draft = $0.trimmingCharacters(in: .whitespacesAndNewlines) }
			} else {
				Text(draft).font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
				Failure(text: trouble)
				Button(sending ? "Sending…" : "Send", action: go).buttonStyle(.borderedProminent)
				Button("Clear") { draft = ""; trouble = nil }
			}
		}
		.disabled(sending)
	}

	private func go() {
		sending = true
		trouble = nil
		Task {
			do {
				try await send(draft)
				draft = ""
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
			VStack(alignment: .leading, spacing: 8) {
				// The agent's own words first, then what pine itself says of it.
				if let said = ask.said { Text(said) }
				Text(ask.text).foregroundStyle(ask.said == nil ? .primary : .secondary)
				if let does = ask.does { Text(does).foregroundStyle(.secondary) }
				if let code = ask.code {
					Text(code).font(.system(.caption2, design: .monospaced)).padding(8)
						.frame(maxWidth: .infinity, alignment: .leading)
						.background(Color.gray.opacity(0.22), in: .rect(cornerRadius: 10))
				}
				if let why = ask.why, !why.isEmpty { Text(why).font(.footnote).foregroundStyle(ask.critical == true ? .red : .secondary) }
				if ask.approval { decision } else { answers }
				Failure(text: trouble)
			}
		}
		.disabled(sending)
		.navigationTitle(ask.agent)
		.confirmationDialog("Allow this?", isPresented: $sure, titleVisibility: .visible) {
			Button("Allow", role: .destructive) { tell("decide", ["allow": true]) }
		} message: {
			Text("It may not be possible to undo it.")
		}
	}

	@ViewBuilder private var decision: some View {
		if ask.phone == true {
			Text("Answer this one on your phone or computer.").foregroundStyle(.tint)
		} else {
			Button("Allow") { if ask.critical == true { sure = true } else { tell("decide", ["allow": true]) } }.buttonStyle(.borderedProminent)
		}
		Button("Deny") { tell("decide", ["allow": false]) }
	}

	@ViewBuilder private var answers: some View {
		let options = ask.options ?? []
		ForEach(options, id: \.self) { option in
			if ask.many == true {
				Toggle(option, isOn: Binding(get: { picked.contains(option) }, set: { if $0 { picked.insert(option) } else { picked.remove(option) } }))
			} else {
				Button(option) { tell("answer", ["text": option]) }
			}
		}
		if ask.many == true {
			Button("Send") { tell("answer", ["text": options.filter(picked.contains).joined(separator: ", ")]) }.buttonStyle(.borderedProminent).disabled(picked.isEmpty)
		}
		Reply(label: options.isEmpty ? "Answer" : "Something else") { text in
			let _: Done = try await pine.ask("answer", ["id": ask.id.plain, "text": text])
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
