import XCTest
@testable import LoomDesktopApp

final class LiveCaptionFeedCursorTests: XCTestCase {
    private func segment(
        _ source: LiveTranscriptAudioSource,
        _ start: Double,
        _ end: Double,
        _ text: String,
        speaker: Int? = nil
    ) -> LiveTranscriptSegment {
        LiveTranscriptSegment(source: source, startSec: start, endSec: end, text: text, words: [], speaker: speaker)
    }

    func testHoldsBackLinesThatCanStillBeTrimmed() {
        let cursor = LiveCaptionFeedCursor(runId: "run")
        let segments = [
            segment(.microphone, 0, 2, "Replace that shot"),
            segment(.systemAudio, 5, 7, "Which one", speaker: 1),
            segment(.microphone, 8, 10, "The temple wide"),
        ]
        let lines = cursor.pending(segments: segments, settleSeconds: 4)
        XCTAssertEqual(lines.map(\.text), ["Replace that shot"])
        XCTAssertEqual(lines.first?.source, "mic")
        XCTAssertEqual(lines.first?.key, "run-microphone-0")
    }

    func testFinalSendsEverythingInTimeOrder() {
        let cursor = LiveCaptionFeedCursor(runId: "run")
        let segments = [
            segment(.microphone, 8, 10, "The temple wide"),
            segment(.systemAudio, 5, 7, "Which one", speaker: 1),
        ]
        let lines = cursor.pending(segments: segments, final: true)
        XCTAssertEqual(lines.map(\.text), ["Which one", "The temple wide"])
        XCTAssertEqual(lines.first?.source, "system")
        XCTAssertEqual(lines.first?.speaker, 1)
    }

    func testSentLinesAreNotSentAgainEvenWithANewSegmentId() {
        var cursor = LiveCaptionFeedCursor(runId: "run")
        let first = [segment(.microphone, 0, 2, "Replace that shot")]
        cursor.markSent(cursor.pending(segments: first, final: true))
        // The echo suppressor rebuilds segments, so the same line comes back
        // with a different id.
        let rebuilt = [segment(.microphone, 0, 2, "Replace that shot"), segment(.microphone, 3, 4, "Yes")]
        XCTAssertEqual(cursor.pending(segments: rebuilt, final: true).map(\.text), ["Yes"])
    }

    func testAFailedSendLeavesLinesPending() {
        let cursor = LiveCaptionFeedCursor(runId: "run")
        let segments = [segment(.microphone, 0, 2, "Replace that shot")]
        _ = cursor.pending(segments: segments, final: true)
        XCTAssertEqual(cursor.pending(segments: segments, final: true).count, 1)
    }

    func testResumedNoteContinuesFromTheSavedDuration() {
        let cursor = LiveCaptionFeedCursor(runId: "run", offsetSeconds: 600)
        let line = cursor.pending(segments: [segment(.systemAudio, 1.5, 3, "Back again")], final: true).first
        XCTAssertEqual(line?.startSec, 601.5)
        XCTAssertEqual(line?.endSec, 603)
    }

    func testSkipsBlankTextAndCapsTheBatch() {
        let cursor = LiveCaptionFeedCursor(runId: "run")
        XCTAssertTrue(cursor.pending(segments: [segment(.microphone, 0, 1, "   ")], final: true).isEmpty)
        let many = (0..<250).map { segment(.microphone, Double($0), Double($0) + 0.5, "line \($0)") }
        XCTAssertEqual(cursor.pending(segments: many, final: true).count, LiveCaptionFeedCursor.maxBatch)
    }

    func testTwoRunsNeverShareKeys() {
        let a = LiveCaptionFeedCursor().pending(segments: [segment(.microphone, 0, 1, "Hi")], final: true)
        let b = LiveCaptionFeedCursor().pending(segments: [segment(.microphone, 0, 1, "Hi")], final: true)
        XCTAssertNotEqual(a.first?.key, b.first?.key)
    }
}
