import AVFoundation
import CoreMedia
import Foundation
import OSLog

private let audioAssetWriterLog = Logger(
    subsystem: "cloud.dissonance.loom.desktop",
    category: "audio-asset-writer"
)

/// Writes microphone or system-audio capture to an AAC-in-M4A file.
///
/// Implementation note: this used to wrap `AVAssetWriter` +
/// `AVAssetWriterInput`. On macOS 26.4.1 the AAC variant of
/// `-[AVAssetWriterInput initWithMediaType:outputSettings:sourceFormatHint:]`
/// throws an uncatchable `NSInvalidArgumentException` from inside
/// AVFCore, even with valid AAC settings — Swift can't catch it,
/// so the process aborts. We sidestep the entire AVF input
/// pipeline by writing through `AVAudioFile`, which uses
/// `ExtAudioFile` (Audio Toolbox) under the hood. Same AAC m4a
/// output, completely different orchestration layer that doesn't
/// have the bug.
final class AudioAssetWriter: @unchecked Sendable {
    private let outputURL: URL
    private let settings: [String: Any]
    private var audioFile: AVAudioFile?
    private var converter: AVAudioConverter?
    private var converterInputSignature: AudioFormatSignature?
    private var converterOutputSignature: AudioFormatSignature?
    private var finished = false
    private let writeLock = NSLock()
    private var health = WriteHealth()

    /// What has actually reached the file. Capture callbacks call
    /// `append` from real-time threads and cannot surface errors, so
    /// the recorder polls this instead — a track whose appends keep
    /// failing is losing audio even though buffers (and the level
    /// meter) look healthy.
    struct WriteHealth: Equatable, Sendable {
        var framesWritten: Int64 = 0
        var paddedFrames: Int64 = 0
        var overlapFrames: Int64 = 0
        var failedAppends = 0
        var consecutiveFailures = 0
        var lastError: String?

        /// ~20 consecutive failed buffers is a few seconds of audio:
        /// long enough to ignore a one-off hiccup, short enough to warn
        /// before a meeting's worth is gone.
        static let failingThreshold = 20

        var isFailing: Bool { consecutiveFailures >= Self.failingThreshold }
    }

    var writeHealth: WriteHealth {
        writeLock.lock()
        defer { writeLock.unlock() }
        return health
    }

    /// The file is always encoded at 48 kHz, whatever rate the device
    /// delivers. The AAC encoder rejects a 128 kbps bitrate at low
    /// rates (a Bluetooth headset in call mode gives 24/16/8 kHz), and
    /// that rejection surfaced only as per-buffer write errors — the
    /// 2026-09-22 meeting lost its entire mic track this way. Input at
    /// any other rate goes through `convertedBufferLocked`. The
    /// `sampleRate` parameter is kept for call-site compatibility.
    static let outputSampleRate: Double = 48_000

    init(outputURL: URL, sampleRate: Double = 48_000, channelCount: Int = 1) throws {
        self.outputURL = outputURL
        self.settings = [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVSampleRateKey: Self.outputSampleRate,
            AVNumberOfChannelsKey: Self.aacSafeChannelCount(channelCount),
            AVEncoderBitRateKey: 128_000
        ]
    }

    /// AAC supports 1..8 channels. Anything ≤ 0 or > 8 falls back to 1.
    private static func aacSafeChannelCount(_ count: Int) -> Int {
        guard count >= 1, count <= 8 else { return 1 }
        return count
    }

    func start() throws {
        // No-op. The AVAudioFile is created lazily on the first
        // append, when we first see the actual incoming PCM format.
        // Init can't fail here because we don't open the file yet.
    }

    /// Mic flow: pass the original PCM buffer from the engine tap.
    /// Avoids the CMSampleBuffer round-trip (the tap already gives
    /// us a PCM buffer; AVAudioFile wants a PCM buffer).
    func append(_ pcmBuffer: AVAudioPCMBuffer, at position: Double? = nil) throws {
        try writePCM(pcmBuffer, position: position)
    }

    /// System-audio flow: SCStream hands us CMSampleBuffer, so we
    /// have to convert to AVAudioPCMBuffer first.
    func append(_ sampleBuffer: CMSampleBuffer) throws {
        guard sampleBuffer.isValid else { return }
        guard let pcmBuffer = Self.makePCMBuffer(from: sampleBuffer) else { return }
        try writePCM(pcmBuffer)
    }

    /// Writes `seconds` of digital silence in the file's own format.
    /// Used when the mic engine restarts mid-note (device change): the
    /// gap is filled so the mic track stays time-aligned with the system
    /// track — mix_audio and speaker detection both assume the two
    /// tracks share a timeline. Before the first real buffer (a restart
    /// before the mic ever delivered audio) the file is opened in a
    /// standard 48 kHz float format so the leading gap is written too;
    /// later real buffers are converted to it. No-op after finish.
    ///
    /// Returns the seconds actually written. A failure is recorded in
    /// `writeHealth` (so the recorder's write-health alert sees it) and the
    /// caller keeps the rest of the gap open to retry, rather than writing
    /// later audio at the wrong time.
    @discardableResult
    func appendSilence(seconds: TimeInterval) -> TimeInterval {
        guard seconds > 0 else { return 0 }
        writeLock.lock()
        defer { writeLock.unlock() }
        return appendSilenceLocked(seconds: seconds)
    }

    private func appendSilenceLocked(seconds: Double) -> Double {
        guard !finished else { return seconds }
        let file: AVAudioFile
        do {
            let channels = AVAudioChannelCount((settings[AVNumberOfChannelsKey] as? Int) ?? 1)
            guard let standard = AVAudioFormat(standardFormatWithSampleRate: Self.outputSampleRate, channels: channels) else {
                return 0
            }
            file = try ensureFileLocked(inputFormat: audioFile?.processingFormat ?? standard)
        } catch {
            health.failedAppends += 1
            health.consecutiveFailures += 1
            health.lastError = "silence fill: \(error)"
            return 0
        }
        let format = file.processingFormat
        let total = AVAudioFrameCount((min(seconds, 4 * 3600) * format.sampleRate).rounded())
        guard total > 0 else { return 0 }
        var remaining = total
        let chunkFrames = min(total, AVAudioFrameCount(max(1, format.sampleRate)))
        do {
            guard let chunk = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: chunkFrames) else {
                throw AudioAssetWriterError.conversionUnavailable
            }
            // Freshly allocated PCM buffers are not guaranteed zeroed, and
            // mDataByteSize is 0 until frameLength is set — size it to the
            // full capacity first, or the memset clears nothing.
            chunk.frameLength = chunkFrames
            let abl = UnsafeMutableAudioBufferListPointer(chunk.mutableAudioBufferList)
            for buffer in abl {
                if let data = buffer.mData { memset(data, 0, Int(buffer.mDataByteSize)) }
            }
            while remaining > 0 {
                chunk.frameLength = min(remaining, chunkFrames)
                try file.write(from: chunk)
                health.framesWritten += Int64(chunk.frameLength)
                health.paddedFrames += Int64(chunk.frameLength)
                remaining -= chunk.frameLength
            }
            health.consecutiveFailures = 0
        } catch {
            health.failedAppends += 1
            health.consecutiveFailures += 1
            health.lastError = "silence fill: \(error)"
        }
        return Double(total - remaining) / format.sampleRate
    }

    func finish(at duration: Double? = nil) async throws -> URL {
        closeFile(at: duration)
        return outputURL
    }

    private func closeFile(at duration: Double?) {
        writeLock.lock()
        defer { writeLock.unlock() }
        if let duration, duration.isFinite, health.framesWritten > 0, !finished {
            let gap = duration - Double(health.framesWritten)/Self.outputSampleRate
            if gap > 0.002 { _ = appendSilenceLocked(seconds: gap) }
            audioAssetWriterLog.notice("note clock frames=\(self.health.framesWritten, privacy: .public) padded=\(self.health.paddedFrames, privacy: .public) overlap=\(self.health.overlapFrames, privacy: .public)")
        }
        finished = true
        // Releasing the AVAudioFile flushes and closes the file.
        audioFile = nil
    }

    private func writePCM(_ pcmBuffer: AVAudioPCMBuffer, position: Double? = nil) throws {
        writeLock.lock()
        defer { writeLock.unlock() }
        if finished { return }
        do {
            let file = try ensureFileLocked(inputFormat: pcmBuffer.format)
            let writableBuffer = Self.formatsMatch(pcmBuffer.format, file.processingFormat)
                ? pcmBuffer
                : try convertedBufferLocked(pcmBuffer, to: file.processingFormat)
            // Compare against what actually reached the 48 kHz file. Never
            // accumulate rounded buffer durations across rate changes.
            let output: AVAudioPCMBuffer
            if let position {
                let target = Int64((position * Self.outputSampleRate).rounded())
                let delta = target - health.framesWritten
                let tolerance: Int64 = 96 // 2 ms, absorb timestamp jitter
                if delta > tolerance {
                    _ = appendSilenceLocked(seconds: Double(delta) / Self.outputSampleRate)
                    guard target - health.framesWritten <= 1 else { return }
                }
                if delta < -tolerance {
                    let overlap = min(-delta, Int64(writableBuffer.frameLength))
                    health.overlapFrames += overlap
                    guard overlap < writableBuffer.frameLength else { return }
                    output = try Self.suffix(writableBuffer, dropping: AVAudioFrameCount(overlap))
                } else {
                    output = writableBuffer
                }
            } else {
                output = writableBuffer
            }
            guard output.frameLength > 0 else { return }
            try file.write(from: output)
            health.framesWritten += Int64(output.frameLength)
            health.consecutiveFailures = 0
        } catch {
            health.failedAppends += 1
            health.consecutiveFailures += 1
            health.lastError = String(describing: error)
            if health.failedAppends == 1 || health.failedAppends % 1000 == 0 {
                audioAssetWriterLog.error(
                    "append failed (\(self.health.failedAppends, privacy: .public) total) file=\(self.outputURL.lastPathComponent, privacy: .public) input=\(pcmBuffer.format.sampleRate, privacy: .public)Hz/\(pcmBuffer.format.channelCount, privacy: .public)ch: \(String(describing: error), privacy: .public)"
                )
            }
            throw error
        }
    }

    private static func suffix(_ input: AVAudioPCMBuffer, dropping: AVAudioFrameCount) throws -> AVAudioPCMBuffer {
        let frames = input.frameLength - dropping
        guard let copy = AVAudioPCMBuffer(pcmFormat: input.format, frameCapacity: frames) else {
            throw AudioAssetWriterError.conversionUnavailable
        }
        copy.frameLength = frames
        let stride = Int(input.format.streamDescription.pointee.mBytesPerFrame)
        let source = UnsafeMutableAudioBufferListPointer(input.mutableAudioBufferList)
        let target = UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)
        for i in source.indices {
            guard let src = source[i].mData, let dst = target[i].mData else {
                throw AudioAssetWriterError.conversionUnavailable
            }
            memcpy(dst, src.advanced(by: stride * Int(dropping)), stride * Int(frames))
        }
        return copy
    }

    private func ensureFileLocked(inputFormat: AVAudioFormat) throws -> AVAudioFile {
        if let audioFile { return audioFile }
        // `settings` drives the OUTPUT (compressed AAC m4a) format.
        // `commonFormat` + `interleaved` describe the INPUT PCM
        // buffers we'll be writing — AVAudioFile transcodes on the
        // fly via an internal AVAudioConverter.
        let file = try AVAudioFile(
            forWriting: outputURL,
            settings: settings,
            commonFormat: inputFormat.commonFormat,
            interleaved: inputFormat.isInterleaved
        )
        audioFile = file
        return file
    }

    private func convertedBufferLocked(
        _ inputBuffer: AVAudioPCMBuffer,
        to outputFormat: AVAudioFormat
    ) throws -> AVAudioPCMBuffer {
        let inputSignature = AudioFormatSignature(inputBuffer.format)
        let outputSignature = AudioFormatSignature(outputFormat)
        if converter == nil ||
            converterInputSignature != inputSignature ||
            converterOutputSignature != outputSignature {
            converter = AVAudioConverter(from: inputBuffer.format, to: outputFormat)
            converterInputSignature = inputSignature
            converterOutputSignature = outputSignature
        }
        guard let converter else {
            throw AudioAssetWriterError.conversionUnavailable
        }

        let sampleRateRatio = outputFormat.sampleRate / max(inputBuffer.format.sampleRate, 1)
        let capacity = AVAudioFrameCount(
            max(1, ceil(Double(inputBuffer.frameLength) * sampleRateRatio) + 32)
        )
        guard let outputBuffer = AVAudioPCMBuffer(
            pcmFormat: outputFormat,
            frameCapacity: capacity
        ) else {
            throw AudioAssetWriterError.conversionUnavailable
        }

        var didProvideInput = false
        var conversionError: NSError?
        let status = converter.convert(to: outputBuffer, error: &conversionError) { _, outStatus in
            if didProvideInput {
                outStatus.pointee = .noDataNow
                return nil
            }
            didProvideInput = true
            outStatus.pointee = .haveData
            return inputBuffer
        }

        if status == .error {
            throw conversionError ?? AudioAssetWriterError.conversionFailed
        }
        return outputBuffer
    }

    private static func formatsMatch(
        _ lhs: AVAudioFormat,
        _ rhs: AVAudioFormat
    ) -> Bool {
        lhs.sampleRate == rhs.sampleRate &&
            lhs.channelCount == rhs.channelCount &&
            lhs.commonFormat == rhs.commonFormat &&
            lhs.isInterleaved == rhs.isInterleaved
    }

    private static func makePCMBuffer(from sampleBuffer: CMSampleBuffer) -> AVAudioPCMBuffer? {
        guard let formatDescription = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(formatDescription)
        else { return nil }
        let frameCount = CMSampleBufferGetNumSamples(sampleBuffer)
        guard frameCount > 0 else { return nil }
        guard let format = AVAudioFormat(streamDescription: asbdPtr) else { return nil }
        guard let pcmBuffer = AVAudioPCMBuffer(
            pcmFormat: format,
            frameCapacity: AVAudioFrameCount(frameCount)
        ) else { return nil }
        pcmBuffer.frameLength = AVAudioFrameCount(frameCount)
        let abl = pcmBuffer.mutableAudioBufferList
        let status = CMSampleBufferCopyPCMDataIntoAudioBufferList(
            sampleBuffer,
            at: 0,
            frameCount: Int32(frameCount),
            into: abl
        )
        guard status == noErr else { return nil }
        return pcmBuffer
    }
}

private struct AudioFormatSignature: Equatable {
    let sampleRate: Double
    let channelCount: AVAudioChannelCount
    let commonFormat: AVAudioCommonFormat
    let isInterleaved: Bool

    init(_ format: AVAudioFormat) {
        sampleRate = format.sampleRate
        channelCount = format.channelCount
        commonFormat = format.commonFormat
        isInterleaved = format.isInterleaved
    }
}

private enum AudioAssetWriterError: LocalizedError {
    case conversionUnavailable
    case conversionFailed

    var errorDescription: String? {
        switch self {
        case .conversionUnavailable:
            return "Could not convert changed audio format for writing."
        case .conversionFailed:
            return "Audio format conversion failed."
        }
    }
}
