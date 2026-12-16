import AVFoundation
import XCTest
@testable import LoomDesktopApp

final class RecordingClockTests: XCTestCase {
    func testHostTimeWinsOverDelayedDeliveryAndExcludesPauseAndUpload() throws {
        let clock = RecordingClock(now: 100)
        XCTAssertEqual(try XCTUnwrap(clock.position(hostStart: 100.2, duration: 0.1, arrival: 101)), 0.2, accuracy: 1e-7)
        clock.pause(now: 110)
        XCTAssertNil(clock.position(hostStart: 111, duration: 0.1, arrival: 111.1))
        clock.resume(now: 130)
        XCTAssertNil(clock.position(hostStart: 129.95, duration: 0.1, arrival: 130.05))
        XCTAssertEqual(try XCTUnwrap(clock.position(hostStart: nil, duration: 0.1, arrival: 130.2)), 10.1, accuracy: 1e-6)
        XCTAssertEqual(clock.stop(now: 140), 20)
        XCTAssertNil(clock.position(hostStart: 141, duration: 0.1, arrival: 142))
        XCTAssertEqual(clock.stop(now: 190), 20)
    }

    func testStopDuringPauseFreezesBothTracks() {
        let clock = RecordingClock(now: 0)
        clock.pause(now: 4)
        XCTAssertEqual(clock.stop(now: 25), 4)
        clock.resume(now: 26)
        XCTAssertEqual(clock.finalDuration, 4)
    }

    func testCaptionClockMapsMissingBuffersAndFreshConnection() {
        var clock = CaptionClock()
        clock.packet(position: 0.3, duration: 1)
        clock.packet(position: 5.3, duration: 1)
        XCTAssertEqual(clock.position(1, isEnd: true), 1.3, accuracy: 1e-6)
        XCTAssertEqual(clock.position(1), 5.3, accuracy: 1e-6)
        clock = CaptionClock()
        clock.packet(position: 60, duration: 1)
        XCTAssertEqual(clock.position(0.1), 60.1, accuracy: 1e-6)
    }

    func testHourOfLiveClockDrift() {
        var clock = CaptionClock()
        for i in 0..<36_000 {
            let host = Double(i) * 0.1005
            clock.packet(position: host, duration: 0.1)
            XCTAssertEqual(clock.position(Double(i)*0.1+0.05), host+0.05, accuracy: 0.00201)
        }
    }

    private func buffer(rate: Double = 48_000, seconds: Double, marker: Bool = false) throws -> AVAudioPCMBuffer {
        let format = try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1))
        let frames = AVAudioFrameCount((rate * seconds).rounded())
        let pcm = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames))
        pcm.frameLength = frames
        let samples = try XCTUnwrap(pcm.floatChannelData)[0]
        for i in 0..<Int(frames) {
            samples[i] = marker ? Float(0.7 * sin(Double(i) * 2 * Double.pi * 1000 / rate)) : 0
        }
        return pcm
    }

    func testRepeatedBufferLossCannotAccumulateSecondsOfDrift() async throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID()).m4a")
        defer { try? FileManager.default.removeItem(at: url) }
        let writer = try AudioAssetWriter(outputURL: url)
        let packet = try buffer(seconds: 0.02)
        // Drop one 20 ms packet each second, then lose 18 seconds in one outage.
        for i in 0..<3000 where i % 50 != 0 {
            let position = Double(i) * 0.02 + (i >= 1500 ? 18 : 0)
            try writer.append(packet, at: position)
        }
        _ = try await writer.finish(at: 78)
        XCTAssertEqual(writer.writeHealth.framesWritten, 78 * 48_000, accuracy: 1)
        XCTAssertEqual(writer.writeHealth.paddedFrames, 19 * 48_000 + 9600, accuracy: 1)
        XCTAssertEqual(writer.writeHealth.failedAppends, 0)
    }

    func testTwoEncodedTracksRemainAlignedAcrossGapsRateChangesAndOverlap() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let mic = try AudioAssetWriter(outputURL: directory.appendingPathComponent("mic.m4a"))
        let call = try AudioAssetWriter(outputURL: directory.appendingPathComponent("call.m4a"))
        try mic.start()
        try call.start()
        try mic.append(buffer(seconds: 0.5), at: 0)
        try mic.append(buffer(seconds: 0.3), at: 0.4)
        XCTAssertEqual(mic.writeHealth.overlapFrames, 4800)
        try call.append(buffer(rate: 44_100, seconds: 0.3), at: 0.25)
        try call.append(buffer(rate: 24_000, seconds: 0.2), at: 1.25)
        // Restart after a gap. The marker must be in the same place on disk.
        for writer in [mic, call] {
            try writer.append(buffer(seconds: 0.1, marker: true), at: 2)
        }
        var starts: [Int] = []
        for writer in [mic, call] {
            let url = try await writer.finish(at: 2.5)
            XCTAssertEqual(writer.writeHealth.framesWritten, 120_000, accuracy: 1)
            let file = try AVAudioFile(forReading: url)
            let pcm = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length)))
            try file.read(into: pcm)
            let samples = try XCTUnwrap(pcm.floatChannelData)[0]
            let first = try XCTUnwrap((0..<Int(pcm.frameLength)).first { abs(samples[$0]) > 0.2 })
            XCTAssertEqual(first, 96_000, accuracy: 96)
            starts.append(first)
        }
        XCTAssertEqual(starts[0], starts[1], accuracy: 2)
    }
}
