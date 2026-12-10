import Foundation
import OSLog

private let captionFeedLog = Logger(subsystem: "cloud.dissonance.loom.desktop", category: "caption-feed")

/// One finished caption line as sent to `POST /api/notes/:id/transcript/live-lines`.
struct LiveCaptionLine: Encodable, Equatable, Sendable {
    let key: String
    /// "mic" = the person recording, "system" = everyone else on the call.
    let source: String
    let speaker: Int?
    let text: String
    let startSec: Double
    let endSec: Double
}

struct LiveCaptionLinesRequest: Encodable, Sendable {
    let lines: [LiveCaptionLine]
}

/// Decides which caption lines still need sending. Pure, so it is tested
/// without a recording.
///
/// The echo suppressor re-filters every segment whenever a new one lands and
/// can still trim or drop a recent line, so a line is held back until it is
/// `settleSeconds` behind the newest one. Lines are remembered by source and
/// start time, not by segment id, because trimmed segments get new ids.
struct LiveCaptionFeedCursor {
    static let defaultSettleSeconds: Double = 4
    static let maxBatch = 200

    let runId: String
    /// Added to every time, so a resumed note's lines continue from the
    /// duration already saved instead of restarting at zero.
    let offsetSeconds: Double
    private(set) var sentKeys: Set<String> = []

    init(runId: String = UUID().uuidString, offsetSeconds: Double = 0) {
        self.runId = runId
        self.offsetSeconds = offsetSeconds
    }

    func pending(
        segments: [LiveTranscriptSegment],
        settleSeconds: Double = LiveCaptionFeedCursor.defaultSettleSeconds,
        final: Bool = false
    ) -> [LiveCaptionLine] {
        let newestEnd = segments.map(\.endSec).max() ?? 0
        let lines = segments
            .sorted { $0.startSec < $1.startSec }
            .filter { final || $0.endSec <= newestEnd - settleSeconds }
            .compactMap { segment -> LiveCaptionLine? in
                let text = segment.text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { return nil }
                let key = key(for: segment)
                guard !sentKeys.contains(key) else { return nil }
                return LiveCaptionLine(
                    key: key,
                    source: segment.source == .microphone ? "mic" : "system",
                    speaker: segment.speaker,
                    text: String(text.prefix(4000)),
                    startSec: segment.startSec + offsetSeconds,
                    endSec: max(segment.endSec, segment.startSec) + offsetSeconds
                )
            }
        return Array(lines.prefix(Self.maxBatch))
    }

    mutating func markSent(_ lines: [LiveCaptionLine]) {
        sentKeys.formUnion(lines.map(\.key))
    }

    private func key(for segment: LiveTranscriptSegment) -> String {
        "\(runId)-\(segment.source.rawValue)-\(Int((segment.startSec * 1000).rounded()))"
    }
}

/// While an audio note records, sends finished caption lines to the server
/// every few seconds so an agent can follow the call. Off unless the user
/// turned on "Live captions for agents"; if the server has the feature off
/// (404) it stops for the rest of the recording.
@MainActor
final class LiveCaptionFeed {
    static let interval: TimeInterval = 5

    private var cursor: LiveCaptionFeedCursor
    private let segments: () -> [LiveTranscriptSegment]
    private let isActive: () -> Bool
    private let send: ([LiveCaptionLine]) async throws -> Void
    private var task: Task<Void, Never>?
    private var disabledByServer = false
    private var sentCount = 0

    init(
        offsetSeconds: Double,
        segments: @escaping () -> [LiveTranscriptSegment],
        isActive: @escaping () -> Bool,
        send: @escaping ([LiveCaptionLine]) async throws -> Void
    ) {
        self.cursor = LiveCaptionFeedCursor(offsetSeconds: offsetSeconds)
        self.segments = segments
        self.isActive = isActive
        self.send = send
    }

    func start() {
        task?.cancel()
        task = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: UInt64(Self.interval * 1_000_000_000))
                guard let self, !Task.isCancelled, self.isActive(), !self.disabledByServer else { return }
                await self.flush(final: false)
            }
        }
    }

    /// `final` sends the last few seconds too. Call it once the live
    /// transcription has finished, before its segments are reset.
    func flush(final: Bool) async {
        guard !disabledByServer else { return }
        let lines = cursor.pending(segments: segments(), final: final)
        guard !lines.isEmpty else { return }
        do {
            try await send(lines)
            cursor.markSent(lines)
            sentCount += lines.count
            if final {
                captionFeedLog.notice("caption feed finished, \(self.sentCount, privacy: .public) line(s) sent")
            }
        } catch let error as BackendClientError {
            if case .badStatus(404, _, _) = error {
                disabledByServer = true
                captionFeedLog.notice("caption feed is off on the server; not sending for this recording")
            } else {
                // Unsent lines stay pending and go with the next batch.
                captionFeedLog.error("caption feed send failed: \(error.localizedDescription, privacy: .public)")
            }
        } catch {
            captionFeedLog.error("caption feed send failed: \(error.localizedDescription, privacy: .public)")
        }
    }

    func stop() {
        task?.cancel()
        task = nil
    }
}
