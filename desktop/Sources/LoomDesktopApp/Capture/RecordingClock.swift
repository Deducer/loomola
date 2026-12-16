import Foundation

/// A single monotonic origin for all devices in one audio-note segment.
/// Host times are in seconds since boot. The clock never includes upload time.
final class RecordingClock: @unchecked Sendable {
    private let lock = NSLock()
    private var runningSince: Double
    private var accumulated = 0.0
    private var paused = false
    private var stopped = false

    init(now: Double = ProcessInfo.processInfo.systemUptime) {
        runningSince = now
    }

    func pause(now: Double = ProcessInfo.processInfo.systemUptime) {
        lock.lock()
        defer { lock.unlock() }
        guard !paused, !stopped else { return }
        accumulated += max(0, now - runningSince)
        paused = true
    }

    func resume(now: Double = ProcessInfo.processInfo.systemUptime) {
        lock.lock()
        defer { lock.unlock() }
        guard paused, !stopped else { return }
        runningSince = now
        paused = false
    }

    var finalDuration: Double? {
        lock.lock()
        defer { lock.unlock() }
        return stopped ? accumulated : nil
    }

    @discardableResult
    func stop(now: Double = ProcessInfo.processInfo.systemUptime) -> Double {
        lock.lock()
        defer { lock.unlock() }
        if !paused && !stopped { accumulated += max(0, now - runningSince) }
        stopped = true
        return accumulated
    }

    /// Return nil for callbacks from the paused interval, including stale
    /// callbacks arriving after resume. Do not use wall time or device sampleTime.
    func position(hostStart: Double?, duration: Double,
                  arrival: Double = ProcessInfo.processInfo.systemUptime) -> Double? {
        lock.lock()
        defer { lock.unlock() }
        guard !paused, !stopped else { return nil }
        let start: Double
        if let hostStart, hostStart.isFinite, hostStart > 0, hostStart <= arrival + 0.25 {
            start = hostStart
        } else {
            start = arrival - duration
        }
        guard start >= runningSince else { return nil }
        return accumulated + start - runningSince
    }
}

/// Deepgram reports the duration of the audio it received, not elapsed time.
/// Keep a new mapping only at discontinuities, including a socket restart.
struct CaptionClock {
    private var checkpoints: [(stream: Double, offset: Double)] = []
    private var sent = 0.0

    mutating func packet(position: Double, duration: Double) {
        let offset = position - sent
        if checkpoints.isEmpty || abs(offset - checkpoints.last!.offset) > 0.002 {
            checkpoints.append((sent, offset))
        }
        sent += duration
    }

    func position(_ time: Double, isEnd: Bool = false) -> Double {
        // At a gap the preceding word ends before the gap, the next starts after.
        let point = checkpoints.last { isEnd ? $0.stream < time : $0.stream <= time }
        return time + (point?.offset ?? checkpoints.first?.offset ?? 0)
    }
}
