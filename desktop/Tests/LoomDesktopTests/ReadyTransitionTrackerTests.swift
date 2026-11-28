import XCTest
@testable import LoomDesktopApp

final class ReadyTransitionTrackerTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func item(_ id: String, _ status: String?, ageMin: Double = 60) -> ReadyTransitionTracker.Item {
        .init(id: id, status: status, createdAt: now.addingTimeInterval(-ageMin * 60))
    }

    func testFirstUpdateIsABaselineOnly() {
        var t = ReadyTransitionTracker()
        XCTAssertTrue(t.update([item("a", "ready", ageMin: 1)], now: now).isEmpty)
    }

    func testNotifiesOnceWhenProcessingFinishes() {
        var t = ReadyTransitionTracker()
        _ = t.update([item("a", "transcribing")], now: now)
        XCTAssertEqual(t.update([item("a", "processing")], now: now).count, 0)
        let done = t.update([item("a", "ready")], now: now)
        XCTAssertEqual(done.map(\.id), ["a"])
        XCTAssertEqual(done.first?.outcome, .ready)
        XCTAssertTrue(t.update([item("a", "ready")], now: now).isEmpty)
    }

    func testFailureNotifiesAndARetriedSuccessToo() {
        var t = ReadyTransitionTracker()
        _ = t.update([item("a", "uploading")], now: now)
        XCTAssertEqual(t.update([item("a", "failed")], now: now).first?.outcome, .failed)
        _ = t.update([item("a", "transcribing")], now: now)
        XCTAssertEqual(t.update([item("a", "ready")], now: now).first?.outcome, .ready)
    }

    func testNewFreshItemThatIsAlreadyReadyNotifiesButOldOnesDoNot() {
        var t = ReadyTransitionTracker()
        _ = t.update([], now: now)
        let out = t.update([item("fresh", "ready", ageMin: 3), item("old", "ready", ageMin: 120)], now: now)
        XCTAssertEqual(out.map(\.id), ["fresh"])
    }
}
