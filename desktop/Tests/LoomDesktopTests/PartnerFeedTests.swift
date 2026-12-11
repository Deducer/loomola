import XCTest
@testable import LoomDesktopApp

final class PartnerFeedTests: XCTestCase {
    private func feed(seenSecondsAgo: Int?, events: [PartnerFeedResponse.Event] = []) -> PartnerFeedResponse {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let session = seenSecondsAgo.map {
            PartnerFeedResponse.Session(
                playbook: "team", lastSeq: 4,
                startedAt: f.string(from: now.addingTimeInterval(-600)),
                lastSeenAt: f.string(from: now.addingTimeInterval(-Double($0)))
            )
        }
        return PartnerFeedResponse(now: f.string(from: now), session: session, events: events)
    }

    private func event(_ lane: String, _ title: String, status: String = "open") -> PartnerFeedResponse.Event {
        .init(id: UUID().uuidString, lane: lane, status: status, title: title, detail: nil, sourceLabel: nil, sourceUrl: nil, evidence: nil, atSec: nil)
    }

    func testListeningWhileTheWatcherKeepsCheckingIn() {
        XCTAssertEqual(PartnerStatus.evaluate(feed: feed(seenSecondsAgo: 12), isRecording: true), .listening(secondsAgo: 12))
    }

    func testQuietAfterTwoMissedChecks() {
        XCTAssertEqual(PartnerStatus.evaluate(feed: feed(seenSecondsAgo: 90), isRecording: true), .quiet(secondsAgo: 90))
    }

    func testAbsentWithoutASession() {
        XCTAssertEqual(PartnerStatus.evaluate(feed: nil, isRecording: true), .absent)
        XCTAssertEqual(PartnerStatus.evaluate(feed: feed(seenSecondsAgo: nil), isRecording: true), .absent)
    }

    func testAPastNoteShowsItsHistoryNotAStaleWarning() {
        XCTAssertEqual(PartnerStatus.evaluate(feed: feed(seenSecondsAgo: 9000), isRecording: false), .finished)
    }

    func testDecodesTheServerShape() throws {
        let json = #"{"now":"2026-12-10T22:00:00.000Z","session":{"playbook":"team","lastSeq":9,"startedAt":"2026-12-10T21:50:00.000Z","lastSeenAt":"2026-12-10T21:59:50.000Z"},"events":[{"id":"e1","lane":"facts","status":"open","title":"Newest weekly folder","detail":"Which folder?","sourceLabel":"mail","sourceUrl":"https://mail.example.com/x","evidence":"which folder","atSec":61.5,"createdAt":"2026-12-10T21:55:00.000Z"}]}"#
        let decoded = try JSONDecoder().decode(PartnerFeedResponse.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.events.first?.lane, "facts")
        XCTAssertEqual(PartnerStatus.evaluate(feed: decoded, isRecording: true), .listening(secondsAgo: 10))
    }

    func testLanesKeepTheirOrderAndSkipEmptyOnes() {
        let lanes = PartnerLane.lanes(from: [event("ideas", "c"), event("heard", "a"), event("heard", "b", status: "cancelled")])
        XCTAssertEqual(lanes.map(\.title), ["Heard", "Ideas"])
        XCTAssertEqual(lanes.first?.events.count, 2)
    }

    func testConnectingWhileWaitingForTheFirstCheckIn() {
        XCTAssertEqual(PartnerStatus.evaluate(feed: feed(seenSecondsAgo: nil), isRecording: true, waiting: true), .connecting)
        XCTAssertEqual(PartnerStatus.evaluate(feed: nil, isRecording: true, waiting: true), .connecting)
        XCTAssertEqual(PartnerStatus.evaluate(feed: feed(seenSecondsAgo: nil), isRecording: false, waiting: true), .absent)
    }

    func testKeepsAskingAfterStopOnlyWhileThePartnerIsCheckingIn() {
        XCTAssertTrue(PartnerStatus.partnerStillActive(feed(seenSecondsAgo: 20)))
        XCTAssertFalse(PartnerStatus.partnerStillActive(feed(seenSecondsAgo: 200)))
        XCTAssertFalse(PartnerStatus.partnerStillActive(feed(seenSecondsAgo: nil)))
    }
}

final class PartnerNameTests: XCTestCase {
    func testFallsBackToPartnerWhenEmpty() {
        XCTAssertEqual(PartnerName.resolve(nil), "Partner")
        XCTAssertEqual(PartnerName.resolve("   "), "Partner")
    }

    func testTrimsAndCapsTheName() {
        XCTAssertEqual(PartnerName.resolve("  Athena "), "Athena")
        XCTAssertEqual(PartnerName.resolve(String(repeating: "a", count: 40)).count, PartnerName.maxLength)
    }

    func testDeclinedCallSaysNotFollowingWhileRecordingAndHidesAfter() {
        let now = "2027-01-15T08:00:00.000Z"
        let session = PartnerFeedResponse.Session(playbook: "team", lastSeq: 0, startedAt: now, lastSeenAt: now, declined: true)
        let declined = PartnerFeedResponse(now: now, session: session, events: [])
        XCTAssertEqual(PartnerStatus.evaluate(feed: declined, isRecording: true, waiting: true), .notFollowing)
        XCTAssertEqual(PartnerStatus.evaluate(feed: declined, isRecording: false), .absent)
        XCTAssertFalse(PartnerStatus.partnerStillActive(declined))
    }

    func testDeclinedDecodesAndIsOptional() throws {
        let json = #"{"now":"2027-01-15T08:00:00.000Z","session":{"playbook":"t","lastSeq":0,"startedAt":"2027-01-15T08:00:00.000Z","lastSeenAt":"2027-01-15T08:00:00.000Z","declined":true},"events":[]}"#
        let decoded = try JSONDecoder().decode(PartnerFeedResponse.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.session?.declined, true)
        XCTAssertEqual(PartnerStatus.evaluate(feed: decoded, isRecording: true), .notFollowing)
    }
}
