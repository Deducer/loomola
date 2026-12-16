import SwiftUI

// Action item review: approve, edit, delete and add a meeting's action
// items in the note, then Finalize. Server: /api/notes/:id/action-items.

struct ActionReviewItem: Decodable, Equatable, Identifiable, Sendable {
    let id: String
    var text: String
    let timestampSec: Double?
    let origin: String
    var state: String
    let isMine: Bool?
    let assigneeLabel: String?
    let externalRef: String?
    let externalUrl: String?
}

struct ActionHandoff: Decodable, Equatable, Sendable {
    let message: String
    let state: String
    var icon: String {
        switch state {
        case "complete": return "checkmark.circle.fill"
        case "blocked": return "exclamationmark.triangle"
        case "waiting": return "clock"
        default: return "arrow.right.circle"
        }
    }
}

struct ActionReviewResponse: Decodable, Equatable, Sendable {
    let handoff: ActionHandoff?
    let finalizedAt: String?
    let toReview: Int
    let items: [ActionReviewItem]
}

struct ActionReviewItemResponse: Decodable, Sendable { let item: ActionReviewItem }
struct ActionItemTextRequest: Encodable, Sendable { let text: String }
struct ActionItemStateRequest: Encodable, Sendable { let state: String }

/// What the panel's header and buttons say. Pure, so it is tested.
struct ActionReviewSummary: Equatable {
    let finalized: Bool
    let approved: Int
    let waiting: Int
    /// "Approve mine" when the server knows whose items are whose, else "Approve all".
    let bulkTitle: String?
    let bulkIds: [String]

    init(finalized: Bool, items: [ActionReviewItem]) {
        self.finalized = finalized
        approved = items.filter { $0.state == "approved" }.count
        let suggested = items.filter { $0.state == "suggested" }
        waiting = finalized ? 0 : suggested.count
        let mine = suggested.filter { $0.isMine == true }
        if finalized || suggested.isEmpty {
            bulkTitle = nil
            bulkIds = []
        } else if items.contains(where: { $0.isMine != nil }) {
            bulkTitle = mine.isEmpty ? nil : "Approve mine (\(mine.count))"
            bulkIds = mine.map(\.id)
        } else {
            bulkTitle = "Approve all (\(suggested.count))"
            bulkIds = suggested.map(\.id)
        }
    }

    var headline: String {
        if finalized { return approved == 1 ? "1 action, finalized" : "\(approved) actions, finalized" }
        if waiting > 0 { return waiting == 1 ? "1 to review" : "\(waiting) to review" }
        return "Ready to finalize"
    }

    /// Finalizing says exactly what will be kept.
    var finalizeTitle: String {
        approved == 0 ? "Finalize with none" : "Finalize (\(approved))"
    }
}

@MainActor
final class ActionReviewModel: ObservableObject {
    @Published private(set) var items: [ActionReviewItem] = []
    @Published private(set) var handoff: ActionHandoff?
    @Published private(set) var finalized = false
    @Published private(set) var busy = false
    @Published private(set) var errorMessage: String?
    /// Bumped after anything that changes the home list's "to review" count.
    @Published private(set) var changeCount = 0

    private var mediaId: String?
    private var backend: BackendClient?

    /// Old meetings and older servers have no rows: the note keeps its read-only list.
    var isActive: Bool { finalized || !items.isEmpty }
    var summary: ActionReviewSummary { ActionReviewSummary(finalized: finalized, items: items) }

    private var request = 0

    func load(mediaId: String?, backend: BackendClient?) async {
        request += 1
        let version = request
        if mediaId != self.mediaId { items = []; handoff = nil; finalized = false; errorMessage = nil }
        self.mediaId = mediaId
        self.backend = backend
        guard let mediaId, let backend else { return }
        guard let response = try? await backend.getActionReview(mediaId: mediaId), self.mediaId == mediaId, request == version else { return }
        handoff = response.handoff
        items = response.items
        finalized = response.finalizedAt != nil
    }

    func watchDelivery() async {
        guard let id = mediaId else { return }
        while finalized && mediaId == id && !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(60)) } catch { return }
            guard !Task.isCancelled, mediaId == id, finalized else { return }
            if !busy { await load(mediaId: id, backend: backend) }
        }
    }

    func toggle(_ item: ActionReviewItem) {
        setState(ids: [item.id], to: item.state == "approved" ? "suggested" : "approved")
    }

    func approve(ids: [String]) { setState(ids: ids, to: "approved") }

    private func setState(ids: [String], to state: String) {
        run { backend, mediaId in
            for id in ids {
                let updated = try await backend.setActionItemState(mediaId: mediaId, itemId: id, state: state)
                self.replace(updated)
            }
        }
    }

    func remove(_ item: ActionReviewItem) {
        run { backend, mediaId in
            _ = try await backend.setActionItemState(mediaId: mediaId, itemId: item.id, state: "rejected")
            self.items.removeAll { $0.id == item.id }
        }
    }

    func rename(_ item: ActionReviewItem, to text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 3, trimmed != item.text else { return }
        run { backend, mediaId in
            self.replace(try await backend.setActionItemText(mediaId: mediaId, itemId: item.id, text: trimmed))
        }
    }

    func add(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 3 else { return }
        run { backend, mediaId in
            self.items.append(try await backend.addActionItem(mediaId: mediaId, text: trimmed))
        }
    }

    func finalize() {
        run { backend, mediaId in
            try await backend.finalizeActionItems(mediaId: mediaId)
            await self.load(mediaId: mediaId, backend: backend)
        }
    }

    func reopen() {
        run { backend, mediaId in
            try await backend.reopenActionItems(mediaId: mediaId)
            await self.load(mediaId: mediaId, backend: backend)
        }
    }

    private func replace(_ updated: ActionReviewItem) {
        if let index = items.firstIndex(where: { $0.id == updated.id }) { items[index] = updated }
    }

    private func run(_ work: @escaping (BackendClient, String) async throws -> Void) {
        guard let backend, let mediaId, !busy else { return }
        busy = true
        errorMessage = nil
        Task {
            do {
                try await work(backend, mediaId)
            } catch {
                self.errorMessage = "Couldn't save that change. Check your connection and try again."
                await self.load(mediaId: mediaId, backend: backend)
            }
            self.busy = false
            self.changeCount += 1
        }
    }
}

struct ActionReviewPanel: View {
    @ObservedObject var model: ActionReviewModel
    let onJump: (Double) -> Void

    @State private var draft = ""
    @State private var editingId: String?
    @State private var editText = ""
    @FocusState private var editFocused: Bool

    /// Saves the open edit. Called on Return, when the field loses focus (clicking
    /// elsewhere), and before another row starts editing, so an edit is never
    /// silently dropped. Escape is the only way to discard one.
    private func commitEdit(_ only: String? = nil) {
        guard let id = editingId, only == nil || only == id else { return }
        editingId = nil
        if let item = model.items.first(where: { $0.id == id }) { model.rename(item, to: editText) }
    }

    var body: some View {
        let summary = model.summary
        VStack(alignment: .leading, spacing: DSSpacing.sm) {
            HStack(spacing: 6) {
                Image(systemName: "checklist")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(DSColor.Accent.primary)
                Text("Action items")
                    .font(DSFont.Body.sm().weight(.semibold))
                    .foregroundStyle(DSColor.Text.secondary)
                Text(summary.headline)
                    .font(DSFont.Body.sm().weight(summary.waiting > 0 ? .semibold : .regular))
                    .foregroundStyle(summary.waiting > 0 ? DSColor.State.warning : DSColor.Text.tertiary)
                Spacer(minLength: DSSpacing.sm)
                if summary.finalized {
                    SecondaryButton("Reopen") { model.reopen() }
                } else if let title = summary.bulkTitle {
                    SecondaryButton(title) { model.approve(ids: summary.bulkIds) }
                }
            }

            if let delivery = model.handoff {
                Label(delivery.message, systemImage: delivery.icon)
                    .font(DSFont.Body.sm())
                    .foregroundStyle(delivery.state == "blocked" ? DSColor.State.warning : DSColor.Accent.primary)
                    .fixedSize(horizontal: false, vertical: true)
                    .task(id: summary.finalized ? delivery.state : "editing") {
                        if delivery.state == "waiting" || delivery.state == "blocked" {
                            await model.watchDelivery()
                        }
                    }
            }
            if !summary.finalized {
                Text("Only checked items are kept when you finalize.")
                    .font(DSFont.Body.sm())
                    .foregroundStyle(DSColor.Text.tertiary)
            }

            VStack(alignment: .leading, spacing: 4) {
                ForEach(model.items) { item in row(item, locked: summary.finalized) }
            }

            if !summary.finalized {
                HStack(spacing: DSSpacing.sm) {
                    HStack(spacing: DSSpacing.sm) {
                        Image(systemName: "plus")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(DSColor.Text.tertiary)
                        TextField("Add your own action item, then press Return", text: $draft)
                            .textFieldStyle(.plain)
                            .font(DSFont.Body.md())
                            .onSubmit(addDraft)
                        if canAdd {
                            SecondaryButton("Add", action: addDraft)
                        }
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, canAdd ? 4 : 8)
                    .background(RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous).fill(DSColor.Bg.surface.opacity(0.52)))
                    .overlay { RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous).strokeBorder(DSColor.Border.subtle.opacity(0.64), lineWidth: 1) }
                    PrimaryButton(summary.finalizeTitle, isLoading: model.busy) { model.finalize() }
                }
            }

            if let message = model.errorMessage {
                Text(message).font(DSFont.Body.sm()).foregroundStyle(DSColor.State.danger)
            }
        }
        .padding(.top, DSSpacing.sm)
        .disabled(model.busy)
    }

    /// The server needs at least 3 characters.
    private var canAdd: Bool { draft.trimmingCharacters(in: .whitespacesAndNewlines).count >= 3 }

    private func addDraft() {
        guard canAdd else { return }
        model.add(draft)
        draft = ""
    }

    @ViewBuilder
    private func row(_ item: ActionReviewItem, locked: Bool) -> some View {
        let approved = item.state == "approved"
        HStack(alignment: .firstTextBaseline, spacing: DSSpacing.sm) {
            Image(systemName: approved ? "checkmark.circle.fill" : "circle")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(approved ? DSColor.Accent.primary : DSColor.Text.tertiary)
                .frame(width: 18)
                .contentShape(Rectangle())
                .overlay { if !locked { ActionHitArea { model.toggle(item) } } }
                .help(locked ? "" : (approved ? "Untick to drop this item" : "Tick to keep this item"))

            if editingId == item.id {
                TextField("Action item", text: $editText)
                    .textFieldStyle(.plain)
                    .font(DSFont.Body.md())
                    .focused($editFocused)
                    .onAppear { editFocused = true }
                    .onSubmit { commitEdit(item.id) }
                    .onChange(of: editFocused) { _, focused in if !focused { commitEdit(item.id) } }
                    .onExitCommand { editingId = nil }
            } else {
                Text(verbatim: item.text)
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.primary.opacity(approved || locked ? 0.9 : 0.66))
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                    .onTapGesture { if !locked { commitEdit(); editText = item.text; editingId = item.id } }
                    .help(locked ? "" : "Click to edit")
            }

            if let ref = item.externalRef, !ref.isEmpty {
                if let raw = item.externalUrl, let url = URL(string: raw), ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                    Link(ref, destination: url).font(DSFont.Body.sm())
                } else {
                    Text(verbatim: ref).font(DSFont.Body.sm()).foregroundStyle(DSColor.Text.tertiary)
                }
            }
            if let seconds = item.timestampSec {
                Text(Self.clock(seconds))
                    .font(DSFont.Mono.body())
                    .foregroundStyle(DSColor.Text.tertiary)
                    .contentShape(Rectangle())
                    .overlay { ActionHitArea { onJump(seconds) } }
                    .help("Open the web note at this moment")
            }
            if !locked {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(DSColor.Text.tertiary)
                    .frame(width: 16, height: 16)
                    .contentShape(Rectangle())
                    .overlay { ActionHitArea { model.remove(item) } }
                    .help("Delete this item")
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous).fill(DSColor.Bg.surface.opacity(0.52)))
        .overlay { RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous).strokeBorder(DSColor.Border.subtle.opacity(0.64), lineWidth: 1) }
    }

    static func clock(_ seconds: Double) -> String {
        let total = max(0, Int(seconds))
        return total >= 3600
            ? String(format: "%d:%02d:%02d", total / 3600, (total % 3600) / 60, total % 60)
            : String(format: "%d:%02d", total / 60, total % 60)
    }
}

/// Home list: this note has action items nobody has reviewed.
struct ActionsToReviewChip: View {
    let count: Int

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "checklist").font(.system(size: 9, weight: .semibold))
            Text(count == 1 ? "1 to review" : "\(count) to review").font(DSFont.Body.sm().weight(.medium))
        }
        .foregroundStyle(DSColor.State.warning)
        .padding(.horizontal, 6)
        .padding(.vertical, 1)
        .background(Capsule().fill(DSColor.State.warning.opacity(0.14)))
        .fixedSize()
        .help("Action items from this meeting are waiting for your review. Nothing is sent on until you finalize.")
    }
}
