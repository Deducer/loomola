import SwiftUI

struct MeetingAgenda: Decodable, Identifiable, Equatable, Sendable {
    let id: String
    let title: String
    let startsAt: String
    let project: String
    let preparedBy: String
    let body: String
    let revision: Int
    let ownerEdited: Bool

    var byline: String {
        [project, "Prepared by \(preparedBy)", ownerEdited && preparedBy != "You" ? "Edited by you" : ""]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    func matches(_ event: CalendarEventCandidate) -> Bool {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let start = parser.date(from: startsAt) ?? ISO8601DateFormatter().date(from: startsAt) else { return false }
        return title == event.title.trimmingCharacters(in: .whitespacesAndNewlines) && start == event.start
    }
}

struct AgendaList: Decodable, Sendable { let agendas: [MeetingAgenda] }
struct AgendaResult: Decodable, Sendable { let agenda: MeetingAgenda? }
struct AgendaRequest: Encodable, Sendable {
    let title: String
    let startsAt: String
    let mediaId: String?
    let id: String?
    let revision: Int?
    let body: String?

    init(event: CalendarEventCandidate, mediaId: String? = nil, original: MeetingAgenda? = nil, body: String? = nil) {
        title = event.title
        startsAt = event.start.ISO8601Format()
        self.mediaId = mediaId
        id = original?.id
        revision = original?.revision
        self.body = body
    }
}

private struct AgendaText: View {
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: DSSpacing.md) {
            ForEach(Array(text.components(separatedBy: "\n\n").enumerated()), id: \.offset) { _, part in
                let lines = part.split(separator: "\n", maxSplits: 1, omittingEmptySubsequences: false)
                let first = String(lines.first ?? "")
                let fields = first.components(separatedBy: "·")
                let duration = (fields.last ?? "").trimmingCharacters(in: .whitespaces)
                let timed = fields.count == 2 && duration.hasSuffix("min") && duration.first?.isNumber == true
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(verbatim: timed ? fields[0] : first)
                            .font(DSFont.Body.md().weight(lines.count > 1 || timed ? .semibold : .regular))
                        if timed {
                            Spacer()
                            Text(verbatim: duration).font(DSFont.Body.sm()).foregroundStyle(DSColor.Accent.primary)
                                .fixedSize()
                        }
                    }
                    if lines.count > 1 {
                        Text(verbatim: String(lines[1])).font(DSFont.Body.md()).foregroundStyle(DSColor.Text.secondary)
                    }
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .textSelection(.enabled)
    }
}

struct AgendaEditor: View {
    let event: CalendarEventCandidate
    @State private var original: MeetingAgenda?
    let backend: BackendClient
    let onSave: (MeetingAgenda, Bool) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var editing = false
    @State private var draft: String
    @State private var busy = false
    @State private var error: String?

    init(event: CalendarEventCandidate, original: MeetingAgenda?, backend: BackendClient,
         onSave: @escaping (MeetingAgenda, Bool) -> Void) {
        self.event = event
        _original = State(initialValue: original)
        self.backend = backend
        self.onSave = onSave
        _draft = State(initialValue: original?.body ?? "")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DSSpacing.md) {
            Text("Private agenda").font(DSFont.Body.sm()).foregroundStyle(DSColor.Accent.primary)
            Text(verbatim: event.title).font(DSFont.Serif.title())
            Text(event.start.formatted(date: .abbreviated, time: .shortened))
            if let original { Text(verbatim: original.byline) }
            Group {
                if editing || original == nil {
                    TextEditor(text: $draft).font(DSFont.Body.md()).scrollContentBackground(.hidden)
                } else {
                    ScrollView { AgendaText(text: draft) }
                }
            }
            .frame(maxHeight: .infinity)
            .padding(DSSpacing.md)
            .background(DSColor.Bg.surface, in: RoundedRectangle(cornerRadius: DSRadius.md))
            Text("Saving edits stops automatic rewrites. Recording preserves this plan alongside your notes.")
                .foregroundStyle(DSColor.Text.tertiary)
            if let error { Text(error).foregroundStyle(DSColor.State.warning) }
            HStack {
                SecondaryButton("Cancel") { dismiss() }
                Spacer()
                if editing || original == nil {
                    SecondaryButton("Save agenda") { save(record: false) }
                } else {
                    SecondaryButton("Edit agenda") { editing = true }
                }
                PrimaryButton("Start recording") { save(record: true) }
            }
            .disabled(busy)
        }
        .font(DSFont.Body.sm())
        .padding(DSSpacing.xl)
        .frame(width: 600, height: 560)
        .interactiveDismissDisabled(busy || draft != (original?.body ?? ""))
    }

    private func save(record: Bool) {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { error = "Enter an agenda first."; return }
        if let original, original.body == text { onSave(original, record); dismiss(); return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let result = try await backend.saveAgenda(AgendaRequest(event: event, original: original, body: text))
                guard let saved = result.agenda else { error = "Agenda was not saved."; return }
                onSave(saved, record)
                dismiss()
            } catch BackendClientError.badStatus(409, _, _) {
                self.error = "The agenda changed. Copy your edits before reopening it."
            } catch {
                self.error = "Couldn’t save the agenda. Check your connection and retry."
            }
        }
    }
}

struct AgendaSnapshot: View {
    let agenda: MeetingAgenda
    @State private var expanded: Bool
    init(agenda: MeetingAgenda, live: Bool) {
        self.agenda = agenda
        _expanded = State(initialValue: live)
    }

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            AgendaText(text: agenda.body).padding(.top, DSSpacing.sm)
        } label: {
            Text(verbatim: "Agenda · \(agenda.byline)").font(DSFont.Body.sm())
        }
        .padding(DSSpacing.md)
        .background(DSColor.Bg.surface, in: RoundedRectangle(cornerRadius: DSRadius.md))
    }
}
