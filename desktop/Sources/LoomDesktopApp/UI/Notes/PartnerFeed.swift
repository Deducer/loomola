import SwiftUI

/// The live call partner's output for one note, from `GET /api/notes/:id/partner`.
struct PartnerFeedResponse: Decodable, Equatable, Sendable {
    struct Session: Decodable, Equatable, Sendable {
        let playbook: String
        let lastSeq: Int
        let startedAt: String
        let lastSeenAt: String
        /// The watcher saw this call and it is outside its playbook. Absent on older servers.
        var declined: Bool? = nil
    }

    struct Event: Decodable, Equatable, Identifiable, Sendable {
        let id: String
        let lane: String
        let status: String
        let title: String
        let detail: String?
        let sourceLabel: String?
        let sourceUrl: String?
        let evidence: String?
        let atSec: Double?
    }

    let now: String
    let session: Session?
    let events: [Event]
}

/// What the call partner is called in the app. Settings → "Call partner name";
/// stored per Mac. Everyone else sees the default.
enum PartnerName {
    static let defaultsKey = "loomola.partnerName"
    static let fallback = "Partner"
    static let maxLength = 24

    static func resolve(_ stored: String?) -> String {
        let trimmed = (stored ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? fallback : String(trimmed.prefix(maxLength))
    }
}

/// What the header pill says. Pure, so it is tested without a server.
enum PartnerStatus: Equatable {
    /// No partner has checked in on this note.
    case absent
    /// Recording with captions going to agents, waiting for the first check-in.
    case connecting
    /// Checked in within the last `staleAfter` seconds.
    case listening(secondsAgo: Int)
    /// Recording, but the partner has gone quiet.
    case quiet(secondsAgo: Int)
    /// A finished note the partner followed.
    case finished
    /// Recording, and the partner said it is not following this call.
    case notFollowing

    /// The watcher checks every 30 s; two missed checks means something is wrong.
    static let staleAfter: TimeInterval = 75

    static func evaluate(feed: PartnerFeedResponse?, isRecording: Bool, waiting: Bool = false) -> PartnerStatus {
        guard let feed, let session = feed.session else {
            if isRecording && waiting { return .connecting }
            return (feed?.events.isEmpty ?? true) ? .absent : .finished
        }
        if session.declined == true {
            return isRecording ? .notFollowing : .absent
        }
        guard isRecording else { return .finished }
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let now = parser.date(from: feed.now), let seen = parser.date(from: session.lastSeenAt) else {
            return .quiet(secondsAgo: 0)
        }
        let ago = max(0, Int(now.timeIntervalSince(seen).rounded()))
        return TimeInterval(ago) <= staleAfter ? .listening(secondsAgo: ago) : .quiet(secondsAgo: ago)
    }

    /// Keep asking after Stop while the partner is still working: it runs
    /// a little behind the call and its last items land after the recording ends.
    static func partnerStillActive(_ feed: PartnerFeedResponse?) -> Bool {
        guard let feed, let session = feed.session, session.declined != true else { return false }
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let now = parser.date(from: feed.now), let seen = parser.date(from: session.lastSeenAt) else { return false }
        return now.timeIntervalSince(seen) <= staleAfter
    }
}

struct PartnerLane: Identifiable, Equatable {
    let id: String
    let title: String
    let events: [PartnerFeedResponse.Event]

    /// Heard, Facts, Ideas, in that order; empty lanes are left out.
    static func lanes(from events: [PartnerFeedResponse.Event]) -> [PartnerLane] {
        [("heard", "Heard"), ("facts", "Facts"), ("ideas", "Ideas")].compactMap { id, title in
            let rows = events.filter { $0.lane == id }
            return rows.isEmpty ? nil : PartnerLane(id: id, title: title, events: rows)
        }
    }
}

@MainActor
final class PartnerFeedModel: ObservableObject {
    static let pollInterval: TimeInterval = 5
    /// How long "connecting" shows before giving up: the watcher looks for new calls every 5 s.
    static let connectTimeout: TimeInterval = 90

    @Published private(set) var feed: PartnerFeedResponse?
    /// Recording with captions on, no check-in yet, and not timed out.
    @Published private(set) var waiting = false
    private var task: Task<Void, Never>?
    private var followedId: String?

    var openCount: Int { feed?.events.filter { $0.status == "open" }.count ?? 0 }

    /// Polls while `live`, and after that for as long as the partner is
    /// still checking in. A 404 (feature off) ends it.
    func follow(mediaId: String?, live: Bool, captionsOn: Bool = false, backend: BackendClient?) {
        guard followedId != mediaId || task == nil else { return }
        task?.cancel()
        followedId = mediaId
        feed = nil
        waiting = live && captionsOn
        guard let mediaId, let backend else { waiting = false; return }
        let started = Date()
        task = Task { [weak self] in
            while !Task.isCancelled {
                guard let latest = try? await backend.getPartnerFeed(mediaId: mediaId) else {
                    self?.waiting = false
                    return
                }
                guard let self, !Task.isCancelled else { return }
                if self.feed != latest { self.feed = latest }
                let stillWaiting = self.waiting && latest.session == nil && Date().timeIntervalSince(started) < Self.connectTimeout
                if self.waiting != stillWaiting { self.waiting = stillWaiting }
                guard live || stillWaiting || PartnerStatus.partnerStillActive(latest) else { return }
                try? await Task.sleep(nanoseconds: UInt64(Self.pollInterval * 1_000_000_000))
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
        followedId = nil
    }
}

/// Header pill: a dot that shows the partner is listening, and how many
/// things it has for you. Click for the panel.
struct PartnerPill: View {
    let name: String
    let status: PartnerStatus
    let count: Int
    let action: () -> Void

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(dotColor).frame(width: 7, height: 7)
            Text(label)
                .font(DSFont.Body.sm().weight(.medium))
                .lineLimit(1)
            if count > 0 {
                Text("\(count)")
                    .font(DSFont.Body.sm().weight(.semibold))
                    .monospacedDigit()
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(Capsule().fill(DSColor.Accent.aiMuted))
            }
        }
        .foregroundStyle(DSColor.Text.secondary)
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Capsule().fill(DSColor.Bg.surface))
        .overlay { Capsule().strokeBorder(DSColor.Border.subtle, lineWidth: 1) }
        .contentShape(Capsule())
        .overlay { ActionHitArea(action: action).clipShape(Capsule()) }
        .help(help)
    }

    private var label: String {
        switch status {
        case .absent, .finished: return name
        case .connecting: return "\(name) connecting"
        case .notFollowing: return "\(name) not on this call"
        case .listening: return "\(name) listening"
        case .quiet: return "\(name) quiet"
        }
    }

    private var dotColor: Color {
        switch status {
        case .listening: return DSColor.State.success
        case .connecting: return DSColor.Accent.primary
        case .quiet: return DSColor.State.warning
        case .absent, .finished, .notFollowing: return DSColor.Text.tertiary
        }
    }

    private var help: String {
        switch status {
        case .listening(let ago): return "\(name) last checked this call \(ago) s ago."
        case .quiet(let ago): return "\(name) has not checked in for \(ago) s."
        case .finished: return "What \(name) noticed on this call."
        case .connecting: return "Captions are going to \(name). It checks in within a few seconds once it picks up this call."
        case .notFollowing: return "\(name) only joins the calls in its playbook. This one isn't one of them."
        case .absent: return "No call partner on this note."
        }
    }
}

/// The panel behind the pill. Text comes from a model reading a call, so it
/// is shown as plain text and links open only when they are http(s).
struct PartnerPanel: View {
    let name: String
    let status: PartnerStatus
    let events: [PartnerFeedResponse.Event]

    var body: some View {
        VStack(alignment: .leading, spacing: DSSpacing.md) {
            Text(headline)
                .font(DSFont.Body.sm())
                .foregroundStyle(DSColor.Text.tertiary)
            let lanes = PartnerLane.lanes(from: events)
            if lanes.isEmpty {
                Text("Nothing noticed yet.")
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.secondary)
            } else {
                ScrollView {
                    VStack(alignment: .leading, spacing: DSSpacing.md) {
                        ForEach(lanes) { lane in
                            VStack(alignment: .leading, spacing: DSSpacing.sm) {
                                Text(lane.title.uppercased())
                                    .font(DSFont.Body.sm().weight(.semibold))
                                    .foregroundStyle(DSColor.Text.tertiary)
                                ForEach(lane.events) { event in row(event) }
                            }
                        }
                    }
                }
                .frame(maxHeight: 420)
            }
        }
        .padding(DSSpacing.lg)
        .frame(width: 380, alignment: .leading)
    }

    private var headline: String {
        switch status {
        case .listening(let ago): return "Listening. Last check \(ago) s ago."
        case .quiet(let ago): return "Quiet for \(ago) s. \(name) may have stopped."
        case .finished: return "From this call."
        case .connecting: return "Waiting for \(name) to pick up this call."
        case .notFollowing: return "\(name) only joins the calls in its playbook, and this isn't one of them. Linking the note to a matching calendar event brings it in."
        case .absent: return "No call partner on this note."
        }
    }

    @ViewBuilder
    private func row(_ event: PartnerFeedResponse.Event) -> some View {
        let cancelled = event.status == "cancelled"
        VStack(alignment: .leading, spacing: 3) {
            Text(verbatim: event.title)
                .font(DSFont.Body.md().weight(.medium))
                .foregroundStyle(cancelled ? DSColor.Text.tertiary : DSColor.Text.primary)
                .strikethrough(cancelled)
                .fixedSize(horizontal: false, vertical: true)
            if let detail = event.detail, !detail.isEmpty {
                Text(verbatim: detail)
                    .font(DSFont.Body.sm())
                    .foregroundStyle(DSColor.Text.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let label = event.sourceLabel, !label.isEmpty {
                if let raw = event.sourceUrl, let url = URL(string: raw), ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                    Link(destination: url) {
                        Text(verbatim: "Source: \(label)").font(DSFont.Body.sm()).lineLimit(1)
                    }
                } else {
                    Text(verbatim: "Source: \(label)")
                        .font(DSFont.Body.sm())
                        .foregroundStyle(DSColor.Text.tertiary)
                        .lineLimit(1)
                }
            }
            if let evidence = event.evidence, !evidence.isEmpty {
                Text(verbatim: "“\(evidence)”")
                    .font(DSFont.Body.sm())
                    .italic()
                    .foregroundStyle(DSColor.Text.tertiary)
                    .lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
