import XCTest
@testable import LoomDesktopApp

final class ActionReviewSummaryTests: XCTestCase {
    func testDeliveryStatusIsOptionalAndUsesDistinctIcons() throws {
        let legacy = #"{"items":[],"toReview":0}"#
        let waiting = #"{"items":[],"toReview":0,"handoff":{"message":"Awaiting confirmation","state":"waiting"}}"#
        let decoder = JSONDecoder()
        XCTAssertNil(try decoder.decode(ActionReviewResponse.self, from: Data(legacy.utf8)).handoff)
        XCTAssertEqual(try decoder.decode(ActionReviewResponse.self, from: Data(waiting.utf8)).handoff?.icon, "clock")
        XCTAssertEqual(ActionHandoff(message: "", state: "complete").icon, "checkmark.circle.fill")
        XCTAssertEqual(ActionHandoff(message: "", state: "blocked").icon, "exclamationmark.triangle")
    }

    func testColumnsReserveLongestReferenceAndClockIndependently() throws {
        let json = #"[{"id":"1","text":"Short","origin":"ai","state":"approved","externalRef":"LONGPROJECT-12345"},{"id":"2","text":"Long","origin":"ai","state":"approved","timestampSec":3601}]"#
        let rows = try JSONDecoder().decode([ActionReviewItem].self, from: Data(json.utf8))
        let wide = ActionReviewColumns(items: rows, width: 712)
        XCTAssertEqual(wide.reference, 17 * 8)
        XCTAssertEqual(wide.timestamp, 7 * 8)
        XCTAssertFalse(wide.compact)
        XCTAssertTrue(ActionReviewColumns(items: rows, width: 360).compact)
        XCTAssertEqual(ActionReviewColumns(items: [], width: 712).reference, 0)
    }

    func testWorkProgressDoesNotChangeReviewState() throws {
        let json = #"{"items":[{"id":"1","text":"Task","origin":"ai","state":"approved","externalRef":"AB-2","progress":"Completed"}],"toReview":0,"progress":{"message":"1 completed","stale":true,"checkedAt":"2026-12-15T17:00:00.000Z"}}"#
        let review = try JSONDecoder().decode(ActionReviewResponse.self, from: Data(json.utf8))
        XCTAssertEqual(review.items.first?.progress, "Completed")
        XCTAssertEqual(review.items.first?.state, "approved")
        XCTAssertTrue(try XCTUnwrap(review.progress).checkedLabel.hasPrefix("Sync delayed"))
        XCTAssertFalse(try XCTUnwrap(review.progress).checkedLabel.contains("T17:00"))
        XCTAssertGreaterThan(ActionReviewColumns(items: review.items, width: 712).reference, 64)
    }

    private func item(_ id: String, _ state: String, mine: Bool? = nil) -> ActionReviewItem {
        .init(id: id, text: "Do \(id)", timestampSec: nil, origin: "ai", state: state, isMine: mine, assigneeLabel: nil, externalRef: nil, externalUrl: nil)
    }

    func testOffersApproveAllWhenNobodyIsAttributed() {
        let s = ActionReviewSummary(finalized: false, items: [item("a", "suggested"), item("b", "approved"), item("c", "suggested")])
        XCTAssertEqual(s.bulkTitle, "Accept all (2)")
        XCTAssertEqual(s.bulkIds, ["a", "c"])
        XCTAssertEqual(s.headline, "2 to review")
        XCTAssertEqual(s.finalizeTitle, "Finalize review (1)")
    }

    func testOffersApproveMineOnceItemsAreAttributed() {
        let s = ActionReviewSummary(finalized: false, items: [item("a", "suggested", mine: true), item("b", "suggested", mine: false)])
        XCTAssertEqual(s.bulkTitle, "Accept mine (1)")
        XCTAssertEqual(s.bulkIds, ["a"])
    }

    func testNoBulkButtonWhenNoneOfTheSuggestionsAreMine() {
        XCTAssertNil(ActionReviewSummary(finalized: false, items: [item("b", "suggested", mine: false)]).bulkTitle)
    }

    func testFinalizeSaysWhenNothingWillBeKept() {
        let s = ActionReviewSummary(finalized: false, items: [item("a", "suggested")])
        XCTAssertEqual(s.finalizeTitle, "Finalize without items")
    }

    func testFinalizedListIsLocked() {
        let s = ActionReviewSummary(finalized: true, items: [item("a", "approved")])
        XCTAssertEqual(s.headline, "1 accepted · Review finalized")
        XCTAssertEqual(s.waiting, 0)
        XCTAssertNil(s.bulkTitle)
    }

    func testDecodesTheServerShape() throws {
        let json = #"{"finalizedAt":null,"toReview":1,"items":[{"id":"i1","text":"Send the cut","timestampSec":93.5,"origin":"ai","state":"suggested","kind":null,"assigneePersonId":null,"assigneeLabel":null,"isMine":null,"project":null,"dueOn":null,"edited":false,"externalRef":null,"externalUrl":null}]}"#
        let decoded = try JSONDecoder().decode(ActionReviewResponse.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.items.first?.text, "Send the cut")
        XCTAssertEqual(ActionReviewPanel.clock(93.5), "1:33")
    }
}
