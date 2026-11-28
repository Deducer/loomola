import AppKit
import Foundation
import UserNotifications

/// Spots recordings that finish processing while the app is open, from the
/// Recent list it already refreshes every minute. Pure, so it's testable.
///
/// The first update only records what's there (nothing on launch). After
/// that, an item notifies once when it goes from a processing status to
/// ready or failed, or when it first appears already finished but was
/// created in the last 15 minutes (a short clip that processed between two
/// refreshes, e.g. an agent upload).
struct ReadyTransitionTracker {
    struct Item: Equatable {
        let id: String
        let status: String?
        let createdAt: Date
    }

    enum Outcome: Equatable { case ready, failed }

    static let processing: Set<String> = ["uploading", "transcribing", "processing"]
    static let freshWindow: TimeInterval = 15 * 60

    private var lastStatus: [String: String] = [:]
    /// Keyed by id + outcome, so a failed note that is retried and then
    /// succeeds gets its "ready" alert too.
    private var notified: Set<String> = []
    private var hasBaseline = false

    mutating func update(_ items: [Item], now: Date = Date()) -> [(id: String, outcome: Outcome)] {
        var out: [(id: String, outcome: Outcome)] = []
        for item in items {
            let status = item.status ?? "ready"
            let previous = lastStatus[item.id]
            lastStatus[item.id] = status
            guard hasBaseline else { continue }
            let outcome: Outcome? = status == "ready" ? .ready : status == "failed" ? .failed : nil
            guard let outcome else { continue }
            let key = "\(item.id):\(outcome)"
            guard !notified.contains(key) else { continue }
            let wasProcessing = previous.map { Self.processing.contains($0) } ?? false
            let newAndFresh = previous == nil && now.timeIntervalSince(item.createdAt) < Self.freshWindow
            if wasProcessing || newAndFresh {
                notified.insert(key)
                out.append((item.id, outcome))
            }
        }
        hasBaseline = true
        return out
    }
}

/// Posts the macOS notification. Click opens the share page (video) or the
/// note page (audio) in the browser.
enum ReadyNotification {
    static let enabledKey = "loomola.notifyWhenReady"
    static let openURLKey = "loomolaOpenURL"

    static var isEnabled: Bool {
        UserDefaults.standard.object(forKey: enabledKey) as? Bool ?? true
    }

    static func setEnabled(_ enabled: Bool) {
        UserDefaults.standard.set(enabled, forKey: enabledKey)
    }

    static func pageURL(for recording: RecentRecording, base: URL) -> URL? {
        let path = recording.kind == .audio ? "notes" : "v"
        return URL(string: "\(path)/\(recording.slug)", relativeTo: base)?.absoluteURL
    }

    static func post(_ recording: RecentRecording, outcome: ReadyTransitionTracker.Outcome, base: URL) {
        guard isEnabled else { return }
        let content = UNMutableNotificationContent()
        let what = recording.kind == .audio ? "Note" : "Video"
        switch outcome {
        case .ready:
            content.title = "\(what) ready"
            content.body = recording.kind == .audio
                ? "\(recording.title): transcript and AI notes are done."
                : "\(recording.title) is ready to share."
        case .failed:
            content.title = "\(what) processing failed"
            content.body = "\(recording.title): open it to see why and retry."
        }
        content.sound = .default
        if let url = pageURL(for: recording, base: base) {
            content.userInfo = [openURLKey: url.absoluteString]
        }
        let request = UNNotificationRequest(
            identifier: "loomola-ready-\(recording.id)",
            content: content,
            trigger: nil
        )
        let center = UNUserNotificationCenter.current()
        Task {
            // A no-op when the person already answered (meeting reminders
            // usually asked first).
            _ = try? await center.requestAuthorization(options: [.alert, .sound])
            try? await center.add(request)
        }
    }
}

/// A file that says "a recording or upload is in progress", refreshed every
/// 30 s while true and removed when false. The auto-updater
/// (desktop/scripts/auto-update.sh) never quits the app while it's fresh.
@MainActor
final class CaptureActivityMarker {
    static let shared = CaptureActivityMarker()

    static var fileURL: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("LoomDesktop", isDirectory: true)
            .appendingPathComponent("capture-active")
    }

    private var heartbeat: Task<Void, Never>?
    /// Keeps App Nap from stretching the heartbeat (and idle sleep from
    /// cutting an upload) while capture is in progress.
    private var activity: NSObjectProtocol?

    func set(active: Bool) {
        if active {
            guard heartbeat == nil else { return }
            activity = ProcessInfo.processInfo.beginActivity(
                options: [.userInitiated, .idleSystemSleepDisabled],
                reason: "Loomola recording or upload in progress"
            )
            heartbeat = Task { @MainActor in
                while !Task.isCancelled {
                    Self.touch()
                    try? await Task.sleep(nanoseconds: 30_000_000_000)
                }
            }
        } else {
            heartbeat?.cancel()
            heartbeat = nil
            if let activity { ProcessInfo.processInfo.endActivity(activity) }
            activity = nil
            try? FileManager.default.removeItem(at: Self.fileURL)
        }
    }

    private static func touch() {
        let url = fileURL
        try? FileManager.default.createDirectory(
            at: url.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try? Data(ISO8601DateFormatter().string(from: Date()).utf8).write(to: url, options: .atomic)
    }
}
