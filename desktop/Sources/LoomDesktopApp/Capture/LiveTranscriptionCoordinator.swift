import AVFoundation
import Foundation
import OSLog

private let liveTranscriptLog = Logger(
    subsystem: "cloud.dissonance.loom.desktop",
    category: "live-transcript"
)

enum LiveTranscriptAudioSource: String, CaseIterable, Sendable, Hashable {
    case microphone
    case systemAudio

    var displayName: String {
        switch self {
        case .microphone: return "Me"
        case .systemAudio: return "Call audio"
        }
    }

    var speakerIndex: Int {
        switch self {
        case .microphone: return 0
        case .systemAudio: return 1
        }
    }
}

enum LiveTranscriptionStatus: Equatable {
    case disabled
    case idle
    case connecting
    case streaming
    case unavailable(String)

    var label: String {
        switch self {
        case .disabled: return "Live transcription off"
        case .idle: return "Live transcript ready"
        case .connecting: return "Connecting live transcript"
        case .streaming: return "Live transcript"
        case .unavailable: return "Live transcript unavailable"
        }
    }
}

struct LiveTranscriptWord: Equatable, Sendable {
    let word: String
    let start: Double
    let end: Double
    let confidence: Double?
    let source: LiveTranscriptAudioSource
    /// Deepgram's live diarization slot for call audio (0-based, per
    /// connection). Nil for the mic stream, which is always "Me".
    var speaker: Int? = nil
}

struct LiveTranscriptSegment: Identifiable, Equatable, Sendable {
    let id = UUID()
    let source: LiveTranscriptAudioSource
    let startSec: Double
    let endSec: Double
    let text: String
    let words: [LiveTranscriptWord]
    /// Diarized call-audio voice (0-based). Nil for the mic, or when
    /// Deepgram sent no speaker for this stretch.
    var speaker: Int? = nil

    /// "Me", "Speaker 2", or "Call audio" when the voice is unknown.
    var displayLabel: String { LiveSpeakerLabel.label(source: source, speaker: speaker) }

    /// Index persisted with the live words: 0 = mic, 1+ = call voices.
    var speakerIndex: Int { LiveSpeakerLabel.index(source: source, speaker: speaker) }
}

/// Deepgram numbers diarized voices per websocket connection, so after a
/// reconnect slot 0 may be a different person. Each new connection's
/// slots are shifted past every slot the previous ones used, so one
/// "Speaker N" never covers two people.
struct LiveSpeakerSlotRebase {
    private(set) var base = 0
    private var highestSeen: Int? = nil

    mutating func beginConnection() {
        if let highestSeen { base = highestSeen + 1 }
    }

    mutating func map(_ slot: Int?) -> Int? {
        guard let slot else { return nil }
        let mapped = slot + base
        highestSeen = max(highestSeen ?? mapped, mapped)
        return mapped
    }
}

enum LiveSpeakerLabel {
    static func label(source: LiveTranscriptAudioSource, speaker: Int?) -> String {
        switch source {
        case .microphone:
            return source.displayName
        case .systemAudio:
            guard let speaker else { return source.displayName }
            return "Speaker \(speaker + 1)"
        }
    }

    static func index(source: LiveTranscriptAudioSource, speaker: Int?) -> Int {
        switch source {
        case .microphone:
            return 0
        case .systemAudio:
            return 1 + (speaker ?? 0)
        }
    }
}

@MainActor
final class LiveTranscriptionCoordinator: ObservableObject {
    @Published private(set) var status: LiveTranscriptionStatus = .idle
    @Published private(set) var segments: [LiveTranscriptSegment] = []
    @Published private(set) var interimBySource: [LiveTranscriptAudioSource: String] = [:]

    private var streams: [LiveTranscriptAudioSource: LiveTranscriptionStream] = [:]
    private var rawSegments: [LiveTranscriptSegment] = []
    private var enabled = true

    var hasTranscriptText: Bool {
        !segments.isEmpty ||
            interimBySource.values.contains { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    func start(
        backend: BackendClient,
        includeMic: Bool,
        includeSystemAudio: Bool,
        enabled: Bool
    ) {
        reset()
        self.enabled = enabled
        guard enabled else {
            status = .disabled
            return
        }

        let sources: [LiveTranscriptAudioSource] = [
            includeMic ? .microphone : nil,
            includeSystemAudio ? .systemAudio : nil,
        ].compactMap { $0 }

        guard !sources.isEmpty else {
            status = .disabled
            return
        }

        status = .connecting
        for source in sources {
            streams[source] = LiveTranscriptionStream(
                source: source,
                backend: backend,
                onResult: { [weak self] result in
                    Task { @MainActor in
                        self?.apply(result)
                    }
                },
                onState: { [weak self] state in
                    Task { @MainActor in
                        self?.apply(source: source, state: state)
                    }
                }
            )
        }
    }

    func append(buffer: AVAudioPCMBuffer, source: LiveTranscriptAudioSource, position: Double) {
        guard enabled, let stream = streams[source] else { return }
        stream.append(buffer, position: position)
    }

    func pause() {
        guard enabled else { return }
        for stream in streams.values {
            stream.sendKeepAlive()
        }
    }

    func resume() {
        guard enabled else { return }
        status = streams.isEmpty ? .idle : .streaming
    }

    func snapshot(includeInterim: Bool = true) -> LiveTranscriptSnapshot {
        var ordered = segments.sorted {
            if $0.startSec == $1.startSec {
                return $0.source.speakerIndex < $1.source.speakerIndex
            }
            return $0.startSec < $1.startSec
        }

        if includeInterim {
            for source in LiveTranscriptAudioSource.allCases {
                guard let interim = interimBySource[source]?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !interim.isEmpty
                else { continue }
                // Interim text carries no speaker; keep it under the voice
                // this stream last used so the saved text doesn't invent
                // a "Call audio" speaker beside "Speaker N" paragraphs.
                ordered.append(
                    LiveTranscriptSegment(
                        source: source,
                        startSec: ordered.last?.endSec ?? 0,
                        endSec: ordered.last?.endSec ?? 0,
                        text: interim,
                        words: [],
                        speaker: ordered.last(where: { $0.source == source })?.speaker
                    )
                )
            }
        }

        let fullText = ordered
            .map { "\($0.displayLabel): \($0.text)" }
            .joined(separator: "\n\n")
        let words = ordered.flatMap { segment in
            segment.words.map {
                LiveTranscriptSnapshot.Word(
                    word: $0.word,
                    start: $0.start,
                    end: $0.end,
                    confidence: $0.confidence,
                    speaker: LiveSpeakerLabel.index(source: $0.source, speaker: $0.speaker ?? segment.speaker)
                )
            }
        }

        return LiveTranscriptSnapshot(
            fullText: fullText,
            language: "en",
            providerRequestId: streams.values.compactMap(\.requestId).first,
            words: words
        )
    }

    func persistSnapshot(mediaId: String, backend: BackendClient) async -> Bool {
        let snapshot = snapshot(includeInterim: true)
        guard !snapshot.fullText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return false
        }
        do {
            try await backend.persistLiveTranscript(mediaId: mediaId, snapshot: snapshot)
            return true
        } catch {
            liveTranscriptLog.error("live transcript persist failed: \(error.localizedDescription, privacy: .public)")
            return false
        }
    }

    func finishAndSnapshot() async -> LiveTranscriptSnapshot {
        for stream in streams.values {
            stream.finalize()
        }
        try? await Task.sleep(nanoseconds: 900_000_000)
        let result = snapshot(includeInterim: true)
        stop()
        return result
    }

    func stop() {
        for stream in streams.values {
            stream.close()
        }
        streams = [:]
        interimBySource = [:]
        status = enabled ? .idle : .disabled
    }

    func reset() {
        stop()
        rawSegments = []
        segments = []
        interimBySource = [:]
        status = .idle
    }

    func apply(_ result: LiveTranscriptionResult) {
        switch result {
        case .final(let segment):
            guard !segment.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            interimBySource[segment.source] = nil
            rawSegments.append(contentsOf: TranscriptEchoSuppressor.split(segment))
            segments = TranscriptEchoSuppressor.filtered(rawSegments)
            status = .streaming
        case .interim(let source, let text):
            interimBySource[source] = text.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            status = .streaming
        }
    }

    private func apply(source: LiveTranscriptAudioSource, state: LiveTranscriptionStreamState) {
        switch state {
        case .connecting:
            if status != .streaming { status = .connecting }
        case .streaming:
            status = .streaming
        case .failed(let message):
            liveTranscriptLog.error("live transcript stream failed source=\(source.rawValue, privacy: .public): \(message, privacy: .public)")
            if segments.isEmpty {
                status = .unavailable(message)
            }
        case .closed:
            break
        }
    }
}

struct TranscriptEchoSuppressor {
    static func split(_ segment: LiveTranscriptSegment) -> [LiveTranscriptSegment] {
        guard !segment.words.isEmpty else { return [segment] }

        var result: [LiveTranscriptSegment] = []
        var buffer: [LiveTranscriptWord] = []
        var previousEnd = segment.words.first?.start ?? segment.startSec

        for word in segment.words {
            let gap = word.start - previousEnd
            let speakerChanged = buffer.last.map { $0.speaker != word.speaker } ?? false
            if !buffer.isEmpty, gap > 0.9 || speakerChanged {
                result.append(makeSegment(source: segment.source, words: buffer))
                buffer = []
            }

            buffer.append(word)
            previousEnd = word.end

            if shouldEndSentence(at: word.word) {
                result.append(makeSegment(source: segment.source, words: buffer))
                buffer = []
            }
        }

        if !buffer.isEmpty {
            result.append(makeSegment(source: segment.source, words: buffer))
        }

        return result.isEmpty ? [segment] : result
    }

    static func filtered(_ segments: [LiveTranscriptSegment]) -> [LiveTranscriptSegment] {
        let ordered = segments.sorted(by: sortSegments)
        let systemSegments = ordered.filter { $0.source == .systemAudio }
        var kept: [LiveTranscriptSegment] = []

        for segment in ordered {
            guard segment.source == .microphone else {
                kept.append(segment)
                continue
            }

            var current: LiveTranscriptSegment? = segment
            for system in systemSegments {
                guard let candidate = current else { break }
                current = suppressEcho(from: candidate, system: system)
            }
            if let current {
                kept.append(current)
            }
        }
        return kept.sorted(by: sortSegments)
    }

    private static func makeSegment(
        source: LiveTranscriptAudioSource,
        words: [LiveTranscriptWord]
    ) -> LiveTranscriptSegment {
        LiveTranscriptSegment(
            source: source,
            startSec: words.first?.start ?? 0,
            endSec: words.last?.end ?? 0,
            text: words.map(\.word).joined(separator: " "),
            words: words,
            speaker: dominantSpeaker(words)
        )
    }

    /// The speaker Deepgram tagged most of the words with; nil when none
    /// carry one (mic stream, or diarization still warming up).
    static func dominantSpeaker(_ words: [LiveTranscriptWord]) -> Int? {
        var counts: [Int: Int] = [:]
        for word in words {
            if let speaker = word.speaker { counts[speaker, default: 0] += 1 }
        }
        return counts.max { lhs, rhs in
            lhs.value == rhs.value ? lhs.key > rhs.key : lhs.value < rhs.value
        }?.key
    }

    private static func sortSegments(
        lhs: LiveTranscriptSegment,
        rhs: LiveTranscriptSegment
    ) -> Bool {
        if lhs.startSec == rhs.startSec {
            return lhs.source.speakerIndex < rhs.source.speakerIndex
        }
        return lhs.startSec < rhs.startSec
    }

    private static func isEcho(
        mic: LiveTranscriptSegment,
        system: LiveTranscriptSegment
    ) -> Bool {
        guard isNearby(mic: mic, system: system) else { return false }
        let micTokens = normalizedTokens(mic.text)
        let systemTokens = normalizedTokens(system.text)
        guard !micTokens.isEmpty, !systemTokens.isEmpty else { return false }

        // A one-to-three-word mic fragment heard while the remote side
        // is talking, made only of words the remote just said, is the
        // speaker bleeding into the mic ("This", "both apps."), not a
        // reply. Found in the 2026-10-28 parity audit.
        if micTokens.count <= 3,
           hasTightOverlap(mic: mic, system: system),
           micTokens.allSatisfy({ systemTokens.contains($0) }) {
            return true
        }

        let shorterCount = min(micTokens.count, systemTokens.count)
        if shorterCount <= 2 {
            return micTokens == systemTokens
        }

        let metrics = similarityMetrics(micTokens, systemTokens)
        let threshold = shorterCount <= 4 ? 0.8 : 0.72
        if metrics.score >= threshold { return true }

        guard hasTightOverlap(mic: mic, system: system) else { return false }
        if shorterCount <= 6,
           metrics.containment >= 0.58,
           metrics.significantOverlap >= 2 {
            return true
        }
        if metrics.containment >= 0.54,
           metrics.significantOverlap >= 4 {
            return true
        }
        if metrics.longestRun >= 4,
           metrics.longestSignificantRun >= 2 || metrics.longestRun >= 6 {
            return true
        }
        return false
    }

    private static func suppressEcho(
        from mic: LiveTranscriptSegment,
        system: LiveTranscriptSegment
    ) -> LiveTranscriptSegment? {
        guard isNearby(mic: mic, system: system) else { return mic }

        let trimResult = trimBoundaryEcho(mic: mic, system: system)
        if trimResult.changed {
            return trimResult.segment
        }
        if isEcho(mic: mic, system: system) {
            return nil
        }
        return mic
    }

    private static func trimBoundaryEcho(
        mic: LiveTranscriptSegment,
        system: LiveTranscriptSegment
    ) -> (segment: LiveTranscriptSegment?, changed: Bool) {
        guard hasTightOverlap(mic: mic, system: system),
              !mic.words.isEmpty,
              !system.words.isEmpty
        else { return (mic, false) }

        let micTokens = mic.words.map { normalizedWord($0.word) }
        let systemTokens = system.words.map { normalizedWord($0.word) }
        let prefixLength = boundaryMatchLength(
            micTokens: micTokens,
            systemTokens: systemTokens,
            boundary: .prefix
        )
        let suffixLength = boundaryMatchLength(
            micTokens: micTokens,
            systemTokens: systemTokens,
            boundary: .suffix
        )
        let trimStart = shouldTrimBoundaryMatch(Array(micTokens.prefix(prefixLength)))
            ? prefixLength
            : 0
        let trimEnd = shouldTrimBoundaryMatch(Array(micTokens.suffix(suffixLength)))
            ? suffixLength
            : 0

        guard trimStart > 0 || trimEnd > 0 else { return (mic, false) }
        guard trimStart + trimEnd < mic.words.count else { return (nil, true) }

        let keptWords = Array(mic.words[trimStart..<(mic.words.count - trimEnd)])
        return (makeSegment(source: mic.source, words: keptWords), true)
    }

    private static func isNearby(
        mic: LiveTranscriptSegment,
        system: LiveTranscriptSegment
    ) -> Bool {
        let paddedOverlap = mic.startSec <= system.endSec + 2.5 &&
            system.startSec <= mic.endSec + 2.5
        let startsClose = abs(mic.startSec - system.startSec) <= 4.0
        return paddedOverlap || startsClose
    }

    private static func hasTightOverlap(
        mic: LiveTranscriptSegment,
        system: LiveTranscriptSegment
    ) -> Bool {
        mic.startSec <= system.endSec + 0.35 &&
            system.startSec <= mic.endSec + 0.35
    }

    private struct SimilarityMetrics {
        let score: Double
        let containment: Double
        let significantOverlap: Int
        let longestRun: Int
        let longestSignificantRun: Int
    }

    private static func similarityMetrics(_ lhs: [String], _ rhs: [String]) -> SimilarityMetrics {
        let left = Set(lhs)
        let right = Set(rhs)
        let intersection = left.intersection(right).count
        let union = left.union(right).count
        guard union > 0 else {
            return SimilarityMetrics(
                score: 0,
                containment: 0,
                significantOverlap: 0,
                longestRun: 0,
                longestSignificantRun: 0
            )
        }
        let jaccard = Double(intersection) / Double(union)
        let containment = Double(intersection) / Double(min(left.count, right.count))
        let run = longestCommonRun(lhs, rhs)
        let significantOverlap = left
            .filter { right.contains($0) && isSignificantToken($0) }
            .count
        return SimilarityMetrics(
            score: max(jaccard, containment * 0.95),
            containment: containment,
            significantOverlap: significantOverlap,
            longestRun: run.length,
            longestSignificantRun: run.significantLength
        )
    }

    private static func longestCommonRun(
        _ lhs: [String],
        _ rhs: [String]
    ) -> (length: Int, significantLength: Int) {
        var bestLength = 0
        var bestSignificantLength = 0

        for leftIndex in lhs.indices {
            for rightIndex in rhs.indices {
                var length = 0
                var significantLength = 0
                while leftIndex + length < lhs.count,
                      rightIndex + length < rhs.count,
                      lhs[leftIndex + length] == rhs[rightIndex + length] {
                    if isSignificantToken(lhs[leftIndex + length]) {
                        significantLength += 1
                    }
                    length += 1
                }
                if length > bestLength {
                    bestLength = length
                    bestSignificantLength = significantLength
                }
            }
        }

        return (bestLength, bestSignificantLength)
    }

    private enum Boundary {
        case prefix
        case suffix
    }

    private static func boundaryMatchLength(
        micTokens: [String],
        systemTokens: [String],
        boundary: Boundary
    ) -> Int {
        var best = 0

        switch boundary {
        case .prefix:
            for systemStart in systemTokens.indices {
                var length = 0
                while length < micTokens.count,
                      systemStart + length < systemTokens.count,
                      micTokens[length] == systemTokens[systemStart + length] {
                    length += 1
                }
                best = max(best, length)
            }
        case .suffix:
            for systemEnd in systemTokens.indices {
                var length = 0
                while length < micTokens.count,
                      systemEnd - length >= 0,
                      micTokens[micTokens.count - 1 - length] == systemTokens[systemEnd - length] {
                    length += 1
                }
                best = max(best, length)
            }
        }

        return best
    }

    private static func shouldTrimBoundaryMatch(_ tokens: [String]) -> Bool {
        guard tokens.count >= 4 else { return false }
        let significantCount = tokens.filter(isSignificantToken).count
        return tokens.count >= 6 || significantCount >= 2
    }

    private static func normalizedTokens(_ text: String) -> [String] {
        let folded = text.folding(
            options: [.caseInsensitive, .diacriticInsensitive],
            locale: Locale(identifier: "en_US_POSIX")
        )
        var normalized = ""
        for scalar in folded.unicodeScalars {
            if CharacterSet.alphanumerics.contains(scalar) {
                normalized.unicodeScalars.append(scalar)
            } else {
                normalized.append(" ")
            }
        }
        return normalized.split(separator: " ").map(String.init)
    }

    private static func normalizedWord(_ text: String) -> String {
        normalizedTokens(text).joined()
    }

    private static let insignificantTokens: Set<String> = [
        "a",
        "an",
        "and",
        "are",
        "be",
        "but",
        "can",
        "do",
        "for",
        "got",
        "had",
        "has",
        "have",
        "i",
        "in",
        "is",
        "it",
        "like",
        "me",
        "of",
        "on",
        "or",
        "so",
        "that",
        "the",
        "this",
        "to",
        "was",
        "we",
        "what",
        "when",
        "with",
        "yeah",
        "you",
    ]

    private static func isSignificantToken(_ token: String) -> Bool {
        token.count >= 3 && !insignificantTokens.contains(token)
    }

    private static func shouldEndSentence(at word: String) -> Bool {
        guard let last = word.trimmingCharacters(in: .whitespacesAndNewlines).last else {
            return false
        }
        return last == "." || last == "!" || last == "?"
    }
}

enum LiveTranscriptionResult: Sendable {
    case final(LiveTranscriptSegment)
    case interim(LiveTranscriptAudioSource, String)
}

private enum LiveTranscriptionStreamState: Sendable {
    case connecting
    case streaming
    case failed(String)
    case closed
}

enum LiveTranscriptionTransportFailure {
    static let deepgramRejectedMessage =
        "Deepgram rejected live transcription. Check Deepgram credits or model access."

    static func message(for error: Error) -> String {
        guard isDeepgramBadServerResponse(error) else {
            return error.localizedDescription
        }
        return deepgramRejectedMessage
    }

    static func isRetryable(_ error: Error) -> Bool {
        !isDeepgramBadServerResponse(error)
    }

    private static func isDeepgramBadServerResponse(_ error: Error) -> Bool {
        let nsError = error as NSError
        guard nsError.domain == NSURLErrorDomain,
              nsError.code == NSURLErrorBadServerResponse
        else { return false }

        if let url = nsError.userInfo[NSURLErrorFailingURLErrorKey] as? URL {
            return isDeepgramListenURL(url)
        }
        if let urlString = nsError.userInfo[NSURLErrorFailingURLStringErrorKey] as? String,
           let url = URL(string: urlString) {
            return isDeepgramListenURL(url)
        }
        return false
    }

    private static func isDeepgramListenURL(_ url: URL) -> Bool {
        url.host == "api.deepgram.com" && url.path == "/v1/listen"
    }
}

private final class LiveTranscriptionStream: @unchecked Sendable {
    let source: LiveTranscriptAudioSource
    private let backend: BackendClient
    private let onResult: @Sendable (LiveTranscriptionResult) -> Void
    private let onState: @Sendable (LiveTranscriptionStreamState) -> Void
    private let queue: DispatchQueue
    private var webSocket: URLSessionWebSocketTask?
    private var opening = false
    private var closing = false
    private var failedMessage: String?
    private var sampleRate: Int?
    private struct TimedPacket: Sendable {
        let data: Data
        let position: Double
        let duration: Double
    }
    private var pendingAudio: [TimedPacket] = []
    private var keepAliveTimer: DispatchSourceTimer?
    private(set) var requestId: String?
    /// Reconnect-with-backoff state. A dropped socket (VPN toggle, wifi
    /// handoff, sleep/wake) used to kill live captions for the rest of
    /// the call: the immediate one-shot retry re-minted a token through
    /// the SAME flapping network, failed, and set a terminal
    /// failedMessage. Now transient failures schedule retries with
    /// exponential backoff (2s → 30s cap) for as long as the recording
    /// runs; only genuinely terminal errors (endpoint missing, auth)
    /// give up.
    private var vocabulary: LiveVocabulary?
    private var reconnectAttempts = 0
    private var reconnectScheduled = false
    private var captionClock = CaptionClock()
    private var speakerSlots = LiveSpeakerSlotRebase()

    init(
        source: LiveTranscriptAudioSource,
        backend: BackendClient,
        onResult: @escaping @Sendable (LiveTranscriptionResult) -> Void,
        onState: @escaping @Sendable (LiveTranscriptionStreamState) -> Void
    ) {
        self.source = source
        self.backend = backend
        self.onResult = onResult
        self.onState = onState
        self.queue = DispatchQueue(
            label: "cloud.dissonance.loom.desktop.live-transcript.\(source.rawValue)"
        )
    }

    func append(_ buffer: AVAudioPCMBuffer, position: Double) {
        guard failedMessage == nil else { return }
        guard let packet = Linear16Packet(buffer: buffer), !packet.data.isEmpty else {
            return
        }
        queue.async { [weak self] in
            guard let self else { return }
            if self.sampleRate == nil {
                self.sampleRate = packet.sampleRate
            }
            if let currentSampleRate = self.sampleRate,
               currentSampleRate != packet.sampleRate {
                liveTranscriptLog.error(
                    "sample rate changed mid-stream source=\(self.source.rawValue, privacy: .public) old=\(currentSampleRate, privacy: .public) new=\(packet.sampleRate, privacy: .public); reopening stream"
                )
                self.reopenForSampleRateChange(packet.sampleRate)
            }
            self.pendingAudio.append(TimedPacket(data: packet.data, position: position,
                                                duration: Double(packet.data.count / 2) / Double(packet.sampleRate)))
            if self.pendingAudio.count > 120 {
                self.pendingAudio.removeFirst(self.pendingAudio.count - 120)
            }
            self.openIfNeeded()
            self.flushPendingAudio()
        }
    }

    func sendKeepAlive() {
        queue.async { [weak self] in
            self?.sendText(#"{"type":"KeepAlive"}"#)
        }
    }

    func finalize() {
        queue.async { [weak self] in
            self?.sendText(#"{"type":"Finalize"}"#)
        }
    }

    func close() {
        queue.async { [weak self] in
            guard let self else { return }
            self.sendText(#"{"type":"CloseStream"}"#)
            self.closing = true
            self.keepAliveTimer?.cancel()
            self.keepAliveTimer = nil
            self.webSocket?.cancel(with: .normalClosure, reason: nil)
            self.webSocket = nil
            self.pendingAudio = []
            self.opening = false
            self.onState(.closed)
        }
    }

    private func reopenForSampleRateChange(_ nextSampleRate: Int) {
        sendText(#"{"type":"CloseStream"}"#)
        closing = true
        keepAliveTimer?.cancel()
        keepAliveTimer = nil
        webSocket?.cancel(with: .normalClosure, reason: nil)
        webSocket = nil
        opening = false
        pendingAudio = []
        sampleRate = nextSampleRate
        closing = false
    }

    private func openIfNeeded() {
        guard failedMessage == nil, webSocket == nil, !opening, let sampleRate else { return }
        opening = true
        onState(.connecting)
        Task { [weak self] in
            guard let self else { return }
            do {
                let token = try await backend.createLiveTranscriptionToken()
                self.queue.async {
                    self.vocabulary = token.vocabulary
                    self.openWebSocket(token: token.accessToken, sampleRate: sampleRate)
                }
            } catch {
                self.queue.async {
                    self.opening = false
                    if Self.isTerminalStartFailure(error) {
                        self.pendingAudio = []
                        let message = Self.startFailureMessage(for: error)
                        self.failedMessage = message
                        self.onState(.failed(message))
                    } else {
                        // Transient (network blip mid-VPN-toggle, brownout):
                        // keep buffering audio and retry with backoff.
                        self.onState(.failed(Self.startFailureMessage(for: error)))
                        self.scheduleReconnect()
                    }
                }
            }
        }
    }

    private static func startFailureMessage(for error: Error) -> String {
        if let backendError = error as? BackendClientError {
            switch backendError {
            case .badStatus(404, let path, _),
                 .serviceUnavailable(let path, 404):
                if path == "/api/transcribe/live-token" {
                    return "Live transcription is not available on this backend yet."
                }
            case .badStatus(401, _, _),
                 .badStatus(403, _, _):
                return "Sign in again to start live transcription."
            default:
                break
            }
        }
        return "Could not start Deepgram live transcription."
    }

    /// Token-mint failures that retrying can never fix: the endpoint
    /// doesn't exist on this backend, or the session is signed out
    /// (mid-recording keep-alive owns nagging about that).
    private static func isTerminalStartFailure(_ error: Error) -> Bool {
        guard let backendError = error as? BackendClientError else { return false }
        switch backendError {
        case .badStatus(401, _, _), .badStatus(403, _, _), .badStatus(404, _, _):
            return true
        case .serviceUnavailable(_, 404):
            return true
        default:
            return false
        }
    }

    private func scheduleReconnect() {
        guard !closing, !reconnectScheduled, failedMessage == nil else { return }
        reconnectScheduled = true
        reconnectAttempts += 1
        let delay = min(30.0, pow(2.0, Double(min(reconnectAttempts, 5))))
        liveTranscriptLog.notice(
            "live transcript reconnect scheduled source=\(self.source.rawValue, privacy: .public) attempt=\(self.reconnectAttempts, privacy: .public) delay=\(delay, privacy: .public)s"
        )
        queue.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self else { return }
            self.reconnectScheduled = false
            guard !self.closing, self.failedMessage == nil else { return }
            self.openIfNeeded()
        }
    }

    private func openWebSocket(token: String, sampleRate: Int) {
        var components = URLComponents(string: "wss://api.deepgram.com/v1/listen")!
        components.queryItems = [
            URLQueryItem(name: "model", value: "nova-3"),
            URLQueryItem(name: "interim_results", value: "true"),
            URLQueryItem(name: "endpointing", value: "400"),
            URLQueryItem(name: "punctuate", value: "true"),
            URLQueryItem(name: "smart_format", value: "true"),
            URLQueryItem(name: "encoding", value: "linear16"),
            URLQueryItem(name: "sample_rate", value: String(sampleRate)),
            URLQueryItem(name: "channels", value: "1"),
            URLQueryItem(name: "tag", value: "loomola-\(source.rawValue)")
        ]
        // Retry without provider hints if the first socket fails.
        if reconnectAttempts == 0, let vocabulary {
            components.queryItems?.append(contentsOf: vocabulary.queryItems)
        }
        // Only the call side has more than one voice; the mic is always
        // "Me", and diarization costs extra per stream.
        if source == .systemAudio {
            components.queryItems?.append(URLQueryItem(name: "diarize", value: "true"))
        }
        guard let url = components.url else {
            opening = false
            onState(.failed("Could not build Deepgram URL"))
            return
        }

        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let task = URLSession.shared.webSocketTask(with: request)
        webSocket = task
        opening = false
        closing = false
        captionClock = CaptionClock()
        speakerSlots.beginConnection()
        task.resume()
        startKeepAlive()
        receiveNext(on: task)
        flushPendingAudio()
        onState(.streaming)
    }

    private func startKeepAlive() {
        keepAliveTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 3, repeating: 3)
        timer.setEventHandler { [weak self] in
            self?.sendText(#"{"type":"KeepAlive"}"#)
        }
        timer.resume()
        keepAliveTimer = timer
    }

    private func flushPendingAudio() {
        guard let webSocket else { return }
        let chunks = pendingAudio
        pendingAudio = []
        for chunk in chunks {
            captionClock.packet(position: chunk.position, duration: chunk.duration)
            webSocket.send(.data(chunk.data)) { [weak self] error in
                guard let error else { return }
                self?.queue.async {
                    guard self?.webSocket === webSocket else { return }
                    self?.handleTransportFailure(error, requeue: chunk)
                }
            }
        }
    }

    private func sendText(_ text: String) {
        guard let webSocket else { return }
        webSocket.send(.string(text)) { [weak self] error in
            guard let error else { return }
            self?.queue.async {
                guard self?.webSocket === webSocket else { return }
                self?.handleTransportFailure(error)
            }
        }
    }

    private func receiveNext(on task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            guard let self else { return }
            self.queue.async {
                guard self.webSocket === task else { return }
                switch result {
                case .success(let message):
                    self.handle(message)
                    self.receiveNext(on: task)
                case .failure(let error):
                    if self.webSocket === task {
                        self.handleTransportFailure(error)
                    }
                }
            }
        }
    }

    private func handleTransportFailure(_ error: Error, requeue chunk: TimedPacket? = nil) {
        guard !closing else { return }
        if let chunk {
            pendingAudio.insert(chunk, at: 0)
            if pendingAudio.count > 120 {
                pendingAudio.removeFirst(pendingAudio.count - 120)
            }
        }
        keepAliveTimer?.cancel()
        keepAliveTimer = nil
        webSocket?.cancel(with: .goingAway, reason: nil)
        webSocket = nil
        opening = false
        let message = LiveTranscriptionTransportFailure.message(for: error)
        onState(.failed(message))
        guard LiveTranscriptionTransportFailure.isRetryable(error) else {
            failedMessage = message
            pendingAudio = []
            return
        }
        // Backoff instead of an immediate reopen: during a VPN toggle or
        // wifi handoff the network is still down "right now", and the
        // immediate retry's token mint was exactly what used to fail
        // terminally.
        scheduleReconnect()
    }

    private func handle(_ message: URLSessionWebSocketTask.Message) {
        let data: Data?
        switch message {
        case .data(let value):
            data = value
        case .string(let value):
            data = value.data(using: .utf8)
        @unknown default:
            data = nil
        }
        guard let data,
              let event = try? JSONDecoder().decode(DeepgramLiveEvent.self, from: data)
        else { return }

        if event.type == "Metadata" {
            requestId = event.requestId
            return
        }

        guard event.type == "Results",
              let alternative = event.channel?.alternatives.first,
              let transcript = alternative.transcript?.trimmingCharacters(in: .whitespacesAndNewlines)
        else { return }

        if event.isFinal == true {
            // A successfully decoded Results event means the connection is
            // healthy again — reset the reconnect backoff.
            reconnectAttempts = 0
            var words: [LiveTranscriptWord] = []
            for word in alternative.words ?? [] {
                let text = word.punctuatedWord ?? word.word
                guard !text.isEmpty else { continue }
                words.append(
                    LiveTranscriptWord(
                        word: text,
                        start: captionClock.position(word.start),
                        end: captionClock.position(word.end, isEnd: true),
                        confidence: word.confidence,
                        source: source,
                        speaker: source == .systemAudio ? speakerSlots.map(word.speaker) : nil
                    )
                )
            }
            words = vocabulary?.correct(words) ?? words
            let start = words.first?.start ?? captionClock.position(event.start ?? 0)
            let end = words.last?.end ?? captionClock.position((event.start ?? 0) + (event.duration ?? 0), isEnd: true)
            onResult(
                .final(
                    LiveTranscriptSegment(
                        source: source,
                        startSec: start,
                        endSec: end,
                        text: vocabulary?.correctText(transcript) ?? transcript,
                        words: words
                    )
                )
            )
        } else {
            onResult(.interim(source, vocabulary?.correctText(transcript) ?? transcript))
        }
    }
}

private struct DeepgramLiveEvent: Decodable {
    let type: String?
    let start: Double?
    let duration: Double?
    let isFinal: Bool?
    let speechFinal: Bool?
    let channel: DeepgramLiveChannel?
    let requestId: String?

    enum CodingKeys: String, CodingKey {
        case type
        case start
        case duration
        case isFinal = "is_final"
        case speechFinal = "speech_final"
        case channel
        case requestId = "request_id"
    }
}

private struct DeepgramLiveChannel: Decodable {
    let alternatives: [DeepgramLiveAlternative]
}

private struct DeepgramLiveAlternative: Decodable {
    let transcript: String?
    let words: [DeepgramLiveWord]?
}

private struct DeepgramLiveWord: Decodable {
    let word: String
    let start: Double
    let end: Double
    let confidence: Double?
    let punctuatedWord: String?
    let speaker: Int?

    enum CodingKeys: String, CodingKey {
        case word
        case start
        case end
        case confidence
        case punctuatedWord = "punctuated_word"
        case speaker
    }
}

private struct Linear16Packet {
    let data: Data
    let sampleRate: Int

    init?(buffer: AVAudioPCMBuffer) {
        let frameCount = Int(buffer.frameLength)
        let channelCount = Int(buffer.format.channelCount)
        guard frameCount > 0, channelCount > 0 else { return nil }
        sampleRate = max(8_000, Int(buffer.format.sampleRate.rounded()))
        data = Self.makeData(buffer: buffer, frameCount: frameCount, channelCount: channelCount)
    }

    private static func makeData(
        buffer: AVAudioPCMBuffer,
        frameCount: Int,
        channelCount: Int
    ) -> Data {
        switch buffer.format.commonFormat {
        case .pcmFormatFloat32:
            return makeFloat32Data(
                buffer: buffer,
                frameCount: frameCount,
                channelCount: channelCount
            )
        case .pcmFormatInt16:
            return makeInt16Data(
                buffer: buffer,
                frameCount: frameCount,
                channelCount: channelCount
            )
        default:
            return Data()
        }
    }

    private static func makeFloat32Data(
        buffer: AVAudioPCMBuffer,
        frameCount: Int,
        channelCount: Int
    ) -> Data {
        var data = Data(capacity: frameCount * 2)
        guard let channelData = buffer.floatChannelData else { return data }

        for frame in 0..<frameCount {
            var mixed: Float = 0
            if buffer.format.isInterleaved {
                let interleaved = channelData[0]
                for channel in 0..<channelCount {
                    mixed += interleaved[frame * channelCount + channel]
                }
            } else {
                for channel in 0..<channelCount {
                    mixed += channelData[channel][frame]
                }
            }
            appendSample(Float(mixed / Float(channelCount)), to: &data)
        }
        return data
    }

    private static func makeInt16Data(
        buffer: AVAudioPCMBuffer,
        frameCount: Int,
        channelCount: Int
    ) -> Data {
        var data = Data(capacity: frameCount * 2)
        guard let channelData = buffer.int16ChannelData else { return data }

        for frame in 0..<frameCount {
            var mixed: Int = 0
            if buffer.format.isInterleaved {
                let interleaved = channelData[0]
                for channel in 0..<channelCount {
                    mixed += Int(interleaved[frame * channelCount + channel])
                }
            } else {
                for channel in 0..<channelCount {
                    mixed += Int(channelData[channel][frame])
                }
            }
            var sample = Int16(
                max(Int(Int16.min), min(Int(Int16.max), mixed / channelCount))
            ).littleEndian
            withUnsafeBytes(of: &sample) { data.append(contentsOf: $0) }
        }
        return data
    }

    private static func appendSample(_ value: Float, to data: inout Data) {
        let clamped = max(-1, min(1, value))
        var sample = Int16(clamped * Float(Int16.max)).littleEndian
        withUnsafeBytes(of: &sample) { data.append(contentsOf: $0) }
    }
}

private extension String {
    var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}
