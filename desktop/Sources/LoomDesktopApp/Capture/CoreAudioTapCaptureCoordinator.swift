import AVFoundation
import CoreAudio
import Foundation
import OSLog

private let coreAudioTapLog = Logger(
    subsystem: "cloud.dissonance.loom.desktop",
    category: "core-audio-tap"
)

/// Records everything the Mac plays (minus Loomola itself) through a
/// Core Audio process tap on a private aggregate device.
///
/// A tap follows the output device that was current when it was created.
/// When the output changes mid-note (AirPods connecting, a Bluetooth
/// headset switching into call mode) the old tap keeps delivering buffers
/// of pure silence: on 2026-12-10 a 9-minute call kept 2 s of the other
/// speakers this way. So the coordinator watches the default output
/// device, that device's sample rate and the tap's own format, and
/// rebuilds the tap and aggregate when any of them change. The file
/// writer survives rebuilds (it resamples whatever rate arrives to its
/// 48 kHz file), and the gap a rebuild leaves is filled with silence so
/// this track stays aligned with the mic track.
final class CoreAudioTapCaptureCoordinator: @unchecked Sendable {
    var onLevel: ((Double) -> Void)?
    var recordingClock: RecordingClock?
    var onPCMBuffer: ((AVAudioPCMBuffer, Double) -> Void)?

    private let sampleQueue = DispatchQueue(label: "cloud.dissonance.loom.desktop.core-audio-tap-samples")
    /// Serialises start, stop, rebuilds and property-listener callbacks.
    private let controlQueue = DispatchQueue(label: "cloud.dissonance.loom.desktop.core-audio-tap-control")

    /// Guards the state the sample queue reads: writer, epoch, gap
    /// tracker, pause bookkeeping and the silence watchdog.
    private let lock = NSLock()
    private var writer: AudioAssetWriter?
    private var outputURL: URL?
    private var paused = false
    private var pausedSince: TimeInterval?
    private var pausedTotal: TimeInterval = 0
    private var gapTracker = MicRestartGapTracker()
    private var silenceWatchdog = TapSilenceWatchdog()

    // Owned by controlQueue.
    private var tapID = AudioObjectID(kAudioObjectUnknown)
    private var aggregateDeviceID = AudioObjectID(kAudioObjectUnknown)
    private var ioProcID: AudioDeviceIOProcID?
    private var watchedOutputDeviceID = AudioObjectID(kAudioObjectUnknown)
    private var systemListener: AudioObjectPropertyListenerBlock?
    private var tapFormatListener: AudioObjectPropertyListenerBlock?
    private var outputRateListener: AudioObjectPropertyListenerBlock?
    private var pendingRebuild: DispatchWorkItem?
    private var failedRebuilds = 0

    /// Health of the file this capture is writing, or nil when there
    /// is no file writer (composite flow / not recording).
    var writeHealth: AudioAssetWriter.WriteHealth? {
        lock.lock()
        defer { lock.unlock() }
        return writer?.writeHealth
    }

    var isPaused: Bool {
        get {
            lock.lock()
            defer { lock.unlock() }
            return paused
        }
        set {
            lock.lock()
            defer { lock.unlock() }
            let now = ProcessInfo.processInfo.systemUptime
            if newValue, pausedSince == nil {
                pausedSince = now
            } else if !newValue, let since = pausedSince {
                pausedTotal += now - since
                pausedSince = nil
            }
            paused = newValue
        }
    }

    @available(macOS 14.2, *)
    func start(outputURL: URL) throws {
        try controlQueue.sync {
            lock.lock()
            let alreadyRecording = writer != nil
            lock.unlock()
            if alreadyRecording { throw CoreAudioTapCaptureError.alreadyRecording }

            let writer = try AudioAssetWriter(
                outputURL: outputURL,
                sampleRate: AudioAssetWriter.outputSampleRate,
                channelCount: 2
            )
            try writer.start()

            lock.lock()
            self.writer = writer
            self.outputURL = outputURL
            paused = false
            pausedSince = nil
            pausedTotal = 0
            gapTracker = MicRestartGapTracker()
            silenceWatchdog = TapSilenceWatchdog()
            let epoch = gapTracker.activeEpoch
            lock.unlock()

            do {
                try buildCaptureLocked(epoch: epoch)
                installSystemListenerLocked()
            } catch {
                teardownCaptureLocked()
                lock.lock()
                self.writer = nil
                self.outputURL = nil
                lock.unlock()
                throw error
            }
            coreAudioTapLog.notice("Core Audio Tap system capture started")
        }
    }

    @available(macOS 14.2, *)
    func stop() async throws -> URL {
        let (writer, outputURL): (AudioAssetWriter?, URL?) = controlQueue.sync {
            pendingRebuild?.cancel()
            pendingRebuild = nil
            removeSystemListenerLocked()
            teardownCaptureLocked()
            lock.lock()
            defer { lock.unlock() }
            let result = (self.writer, self.outputURL)
            self.writer = nil
            self.outputURL = nil
            return result
        }
        guard let writer, let outputURL else {
            throw CoreAudioTapCaptureError.notRecording
        }
        _ = try await writer.finish(at: recordingClock?.finalDuration)
        coreAudioTapLog.notice("Core Audio Tap system capture stopped")
        return outputURL
    }

    // MARK: - Building and rebuilding (controlQueue)

    @available(macOS 14.2, *)
    private func buildCaptureLocked(epoch: Int) throws {
        let tapDescription = CATapDescription(
            stereoGlobalTapButExcludeProcesses: currentProcessObjectID().map { [$0] } ?? []
        )
        tapDescription.name = "Loomola System Audio"
        tapDescription.isPrivate = true
        tapDescription.muteBehavior = CATapMuteBehavior.unmuted

        var tapID = AudioObjectID(kAudioObjectUnknown)
        try check(
            AudioHardwareCreateProcessTap(tapDescription, &tapID),
            context: "create process tap"
        )
        self.tapID = tapID

        let tapUID = try readTapUID(tapID)
        var asbd = try readTapFormat(tapID)
        guard let format = AVAudioFormat(streamDescription: &asbd) else {
            throw CoreAudioTapCaptureError.cannotBuildAudioFormat
        }

        let aggregateUID = "cloud.dissonance.loomola.system-audio.\(UUID().uuidString)"
        let aggregateDescription: [String: Any] = [
            kAudioAggregateDeviceNameKey: "Loomola System Audio",
            kAudioAggregateDeviceUIDKey: aggregateUID,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceTapListKey: [
                [
                    kAudioSubTapUIDKey: tapUID,
                    kAudioSubTapDriftCompensationKey: true,
                    kAudioSubTapDriftCompensationQualityKey: kAudioAggregateDriftCompensationHighQuality
                ]
            ]
        ]

        var aggregateDeviceID = AudioObjectID(kAudioObjectUnknown)
        try check(
            AudioHardwareCreateAggregateDevice(aggregateDescription as CFDictionary, &aggregateDeviceID),
            context: "create aggregate device"
        )
        self.aggregateDeviceID = aggregateDeviceID

        // Each build's IO proc carries its own format and epoch, so a
        // buffer still queued from the torn-down tap is never decoded
        // with the new tap's format or allowed to close the rebuild gap.
        var ioProcID: AudioDeviceIOProcID?
        let block: AudioDeviceIOBlock = { [weak self] _, inputData, inputTime, _, _ in
            self?.handleInputData(inputData, inputTime: inputTime.pointee, format: format, epoch: epoch)
        }
        try check(
            AudioDeviceCreateIOProcIDWithBlock(&ioProcID, aggregateDeviceID, sampleQueue, block),
            context: "create IO proc"
        )
        self.ioProcID = ioProcID

        try check(
            AudioDeviceStart(aggregateDeviceID, ioProcID),
            context: "start aggregate device"
        )

        installTapFormatListenerLocked()
        installOutputRateListenerLocked()
        coreAudioTapLog.notice(
            "tap built epoch=\(epoch, privacy: .public) format=\(format.sampleRate, privacy: .public)Hz/\(format.channelCount, privacy: .public)ch output=\(defaultOutputDeviceUID() ?? "unknown", privacy: .public)"
        )
    }

    @available(macOS 14.2, *)
    private func teardownCaptureLocked() {
        removeTapFormatListenerLocked()
        removeOutputRateListenerLocked()
        if aggregateDeviceID != kAudioObjectUnknown {
            if let ioProcID {
                _ = AudioDeviceStop(aggregateDeviceID, ioProcID)
                _ = AudioDeviceDestroyIOProcID(aggregateDeviceID, ioProcID)
            }
            _ = AudioHardwareDestroyAggregateDevice(aggregateDeviceID)
        }
        if tapID != kAudioObjectUnknown {
            _ = AudioHardwareDestroyProcessTap(tapID)
        }
        ioProcID = nil
        aggregateDeviceID = AudioObjectID(kAudioObjectUnknown)
        tapID = AudioObjectID(kAudioObjectUnknown)
    }

    /// Bluetooth route changes fire several notifications in a burst
    /// (new default device, then its rate, then the tap format), so
    /// rebuilds are coalesced.
    @available(macOS 14.2, *)
    private func scheduleRebuild(reason: String, delay: TimeInterval = 0.4) {
        controlQueue.async { [weak self] in
            guard let self else { return }
            self.pendingRebuild?.cancel()
            let item = DispatchWorkItem { [weak self] in
                self?.rebuildLocked(reason: reason)
            }
            self.pendingRebuild = item
            self.controlQueue.asyncAfter(deadline: .now() + delay, execute: item)
        }
    }

    @available(macOS 14.2, *)
    private func rebuildLocked(reason: String) {
        pendingRebuild = nil
        lock.lock()
        guard writer != nil else {
            lock.unlock()
            return
        }
        let epoch = gapTracker.activeEpoch + 1
        gapTracker.open(nextEpoch: epoch)
        lock.unlock()

        coreAudioTapLog.notice("rebuilding tap: \(reason, privacy: .public)")
        teardownCaptureLocked()
        do {
            try buildCaptureLocked(epoch: epoch)
            failedRebuilds = 0
        } catch {
            teardownCaptureLocked()
            failedRebuilds += 1
            // The device may still be settling; keep trying for about a
            // minute rather than leaving the rest of the call unrecorded.
            if failedRebuilds <= 20 {
                coreAudioTapLog.error(
                    "tap rebuild failed (attempt \(self.failedRebuilds, privacy: .public)): \(String(describing: error), privacy: .public); retrying"
                )
                scheduleRebuild(reason: "retry after failed rebuild", delay: 3)
            } else {
                coreAudioTapLog.fault("tap rebuild gave up after \(self.failedRebuilds, privacy: .public) attempts; system audio is no longer being recorded")
            }
        }
    }

    // MARK: - Property listeners (controlQueue)

    @available(macOS 14.2, *)
    private func installSystemListenerLocked() {
        var address = Self.defaultOutputAddress
        let listener: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            self?.scheduleRebuild(reason: "default output device changed to \(defaultOutputDeviceUID() ?? "unknown")")
        }
        if AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, controlQueue, listener) == noErr {
            systemListener = listener
        }
    }

    private func removeSystemListenerLocked() {
        guard let listener = systemListener else { return }
        var address = Self.defaultOutputAddress
        _ = AudioObjectRemovePropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, controlQueue, listener)
        systemListener = nil
    }

    @available(macOS 14.2, *)
    private func installTapFormatListenerLocked() {
        guard tapID != kAudioObjectUnknown else { return }
        var address = Self.tapFormatAddress
        let listener: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            self?.scheduleRebuild(reason: "tap format changed")
        }
        if AudioObjectAddPropertyListenerBlock(tapID, &address, controlQueue, listener) == noErr {
            tapFormatListener = listener
        }
    }

    private func removeTapFormatListenerLocked() {
        guard let listener = tapFormatListener, tapID != kAudioObjectUnknown else { return }
        var address = Self.tapFormatAddress
        _ = AudioObjectRemovePropertyListenerBlock(tapID, &address, controlQueue, listener)
        tapFormatListener = nil
    }

    /// A headset switching into call mode often keeps its device ID and
    /// only changes rate, so the default-device listener alone misses it.
    @available(macOS 14.2, *)
    private func installOutputRateListenerLocked() {
        guard let deviceID = defaultOutputDeviceID() else { return }
        var address = Self.nominalRateAddress
        let listener: AudioObjectPropertyListenerBlock = { [weak self] _, _ in
            self?.scheduleRebuild(reason: "output device sample rate changed")
        }
        if AudioObjectAddPropertyListenerBlock(deviceID, &address, controlQueue, listener) == noErr {
            outputRateListener = listener
            watchedOutputDeviceID = deviceID
        }
    }

    private func removeOutputRateListenerLocked() {
        guard let listener = outputRateListener, watchedOutputDeviceID != kAudioObjectUnknown else { return }
        var address = Self.nominalRateAddress
        _ = AudioObjectRemovePropertyListenerBlock(watchedOutputDeviceID, &address, controlQueue, listener)
        outputRateListener = nil
        watchedOutputDeviceID = AudioObjectID(kAudioObjectUnknown)
    }

    private static let defaultOutputAddress = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultOutputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    private static let tapFormatAddress = AudioObjectPropertyAddress(
        mSelector: kAudioTapPropertyFormat,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    private static let nominalRateAddress = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyNominalSampleRate,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )

    // MARK: - Samples (sampleQueue)

    private func handleInputData(
        _ inputData: UnsafePointer<AudioBufferList>,
        inputTime: AudioTimeStamp,
        format: AVAudioFormat,
        epoch: Int
    ) {
        guard let pcmBuffer = makePCMBuffer(from: inputData, format: format) else { return }
        let now = ProcessInfo.processInfo.systemUptime
        let duration = Double(pcmBuffer.frameLength) / max(format.sampleRate, 1)
        let hostTimeValid = inputTime.mFlags.contains(.hostTimeValid) && inputTime.mHostTime != 0
        // The input time stamps when this buffer's audio began.
        let audioEnd = hostTimeValid
            ? AVAudioTime.seconds(forHostTime: inputTime.mHostTime) + duration
            : now
        let level = AudioLevelSampler.linearLevel(from: pcmBuffer)

        lock.lock()
        guard gapTracker.isCurrent(epoch: epoch), let writer, !paused else {
            lock.unlock()
            return
        }
        let silence = gapTracker.isOpen
            ? gapTracker.close(arrivalUptime: audioEnd, bufferDuration: duration, pausedTotal: pausedTotal)
            : 0
        gapTracker.markBuffer(uptime: audioEnd, pausedTotal: pausedTotal)
        let watchdogAction = silenceWatchdog.observe(level: level ?? 0, uptime: now)
        lock.unlock()

        if recordingClock == nil, silence > 0 {
            let written = writer.appendSilence(seconds: silence)
            if written + 0.001 < silence {
                lock.lock()
                gapTracker.reopenAfterPartialFill(written: written)
                lock.unlock()
                coreAudioTapLog.error(
                    "system audio gap fill wrote \(String(format: "%.2f", written), privacy: .public)s of \(String(format: "%.2f", silence), privacy: .public)s; retrying on the next buffer"
                )
                return
            }
            coreAudioTapLog.notice("system audio gap filled: \(String(format: "%.2f", silence), privacy: .public)s")
        }

        if let recordingClock {
            guard let position = recordingClock.position(hostStart: hostTimeValid ? audioEnd-duration : nil,
                                                         duration: duration, arrival: now) else { return }
            try? writer.append(pcmBuffer, at: position)
            onPCMBuffer?(pcmBuffer, position)
        } else {
            try? writer.append(pcmBuffer)
        }
        if let level {
            onLevel?(level)
        }

        if watchdogAction == .rebuild, #available(macOS 14.2, *) {
            // Exact digital silence for a long stretch is what a tap stuck
            // on a stale device produces. A rebuild costs a few
            // milliseconds of silence, so it is a cheap safety net for
            // route changes no listener reported.
            scheduleRebuild(reason: "\(Int(TapSilenceWatchdog.rebuildAfter))s of digital silence (output \(defaultOutputDeviceUID() ?? "unknown"))", delay: 0)
        }
    }
}

/// Decides when a run of exact-zero buffers is long enough to rebuild the
/// tap. One rebuild per silent stretch: if the call really is quiet, the
/// fresh tap stays silent too and nothing loops. Any sound re-arms it.
struct TapSilenceWatchdog {
    static let rebuildAfter: TimeInterval = 30

    enum Action: Equatable { case none, rebuild }

    private var silentSince: TimeInterval?
    private var rebuiltThisStretch = false

    mutating func observe(level: Double, uptime: TimeInterval) -> Action {
        guard level == 0 else {
            silentSince = nil
            rebuiltThisStretch = false
            return .none
        }
        let start = silentSince ?? uptime
        silentSince = start
        if !rebuiltThisStretch, uptime - start >= Self.rebuildAfter {
            rebuiltThisStretch = true
            return .rebuild
        }
        return .none
    }
}

private func defaultOutputDeviceID() -> AudioObjectID? {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultOutputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var deviceID = AudioObjectID(kAudioObjectUnknown)
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    let status = AudioObjectGetPropertyData(
        AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &deviceID
    )
    return status == noErr && deviceID != kAudioObjectUnknown ? deviceID : nil
}

private func defaultOutputDeviceUID() -> String? {
    guard let deviceID = defaultOutputDeviceID() else { return nil }
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyDeviceUID,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    var unmanaged: Unmanaged<CFString>?
    guard AudioObjectGetPropertyData(deviceID, &address, 0, nil, &size, &unmanaged) == noErr else {
        return nil
    }
    return unmanaged?.takeRetainedValue() as String?
}

@available(macOS 14.2, *)
private func readTapUID(_ tapID: AudioObjectID) throws -> CFString {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioTapPropertyUID,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var dataSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    var unmanaged: Unmanaged<CFString>?
    try check(
        AudioObjectGetPropertyData(tapID, &address, 0, nil, &dataSize, &unmanaged),
        context: "read tap uid"
    )
    guard let unmanaged else {
        throw CoreAudioTapCaptureError.missingTapUID
    }
    return unmanaged.takeRetainedValue()
}

@available(macOS 14.2, *)
private func readTapFormat(_ tapID: AudioObjectID) throws -> AudioStreamBasicDescription {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioTapPropertyFormat,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var description = AudioStreamBasicDescription()
    var dataSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    try check(
        AudioObjectGetPropertyData(tapID, &address, 0, nil, &dataSize, &description),
        context: "read tap format"
    )
    return description
}

@available(macOS 14.2, *)
private func currentProcessObjectID() -> AudioObjectID? {
    var pid = pid_t(ProcessInfo.processInfo.processIdentifier)
    var processObjectID = AudioObjectID(kAudioObjectUnknown)
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyTranslatePIDToProcessObject,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var dataSize = UInt32(MemoryLayout<AudioObjectID>.size)
    let status = withUnsafePointer(to: &pid) { pidPointer in
        AudioObjectGetPropertyData(
            AudioObjectID(kAudioObjectSystemObject),
            &address,
            UInt32(MemoryLayout<pid_t>.size),
            pidPointer,
            &dataSize,
            &processObjectID
        )
    }
    if status != noErr || processObjectID == kAudioObjectUnknown {
        return nil
    }
    return processObjectID
}

private func makePCMBuffer(
    from inputData: UnsafePointer<AudioBufferList>,
    format: AVAudioFormat
) -> AVAudioPCMBuffer? {
    let sourceBuffers = UnsafeMutableAudioBufferListPointer(
        UnsafeMutablePointer(mutating: inputData)
    )
    guard let firstBuffer = sourceBuffers.first else { return nil }

    let bytesPerFrame = Int(max(format.streamDescription.pointee.mBytesPerFrame, 1))
    let frameCount = Int(firstBuffer.mDataByteSize) / bytesPerFrame
    guard frameCount > 0 else { return nil }
    guard let pcmBuffer = AVAudioPCMBuffer(
        pcmFormat: format,
        frameCapacity: AVAudioFrameCount(frameCount)
    ) else { return nil }
    pcmBuffer.frameLength = AVAudioFrameCount(frameCount)

    let destinationBuffers = UnsafeMutableAudioBufferListPointer(pcmBuffer.mutableAudioBufferList)
    let copyCount = min(sourceBuffers.count, destinationBuffers.count)
    for index in 0..<copyCount {
        guard let source = sourceBuffers[index].mData,
              let destination = destinationBuffers[index].mData
        else { continue }
        let byteCount = min(
            Int(sourceBuffers[index].mDataByteSize),
            Int(destinationBuffers[index].mDataByteSize)
        )
        memcpy(destination, source, byteCount)
        destinationBuffers[index].mDataByteSize = UInt32(byteCount)
    }
    return pcmBuffer
}

@available(macOS 14.2, *)
private func check(_ status: OSStatus, context: String) throws {
    guard status == noErr else {
        coreAudioTapLog.error("Core Audio Tap failed: \(context, privacy: .public) status=\(status, privacy: .public)")
        throw CoreAudioTapCaptureError.coreAudioFailure(context: context, status: status)
    }
}

enum CoreAudioTapCaptureError: LocalizedError {
    case alreadyRecording
    case notRecording
    case missingTapUID
    case cannotBuildAudioFormat
    case coreAudioFailure(context: String, status: OSStatus)

    var errorDescription: String? {
        switch self {
        case .alreadyRecording:
            return "System audio is already recording."
        case .notRecording:
            return "There is no active system audio recording to stop."
        case .missingTapUID:
            return "System audio tap did not provide an audio stream identifier."
        case .cannotBuildAudioFormat:
            return "System audio tap returned an unsupported audio format."
        case .coreAudioFailure(let context, let status):
            return "System audio capture failed while trying to \(context) (OSStatus \(status))."
        }
    }
}
