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

    private func item(_ id: String, _ state: String, mine: Bool? = nil) -> ActionReviewItem {
        .init(id: id, text: "Do \(id)", timestampSec: nil, origin: "ai", state: state, isMine: mine, assigneeLabel: nil, externalRef: nil, externalUrl: nil)
    }

    func testOffersApproveAllWhenNobodyIsAttributed() {
        let s = ActionReviewSummary(finalized: false, items: [item("a", "suggested"), item("b", "approved"), item("c", "suggested")])
        XCTAssertEqual(s.bulkTitle, "Approve all (2)")
        XCTAssertEqual(s.bulkIds, ["a", "c"])
        XCTAssertEqual(s.headline, "2 to review")
        XCTAssertEqual(s.finalizeTitle, "Finalize (1)")
    }

    func testOffersApproveMineOnceItemsAreAttributed() {
        let s = ActionReviewSummary(finalized: false, items: [item("a", "suggested", mine: true), item("b", "suggested", mine: false)])
        XCTAssertEqual(s.bulkTitle, "Approve mine (1)")
        XCTAssertEqual(s.bulkIds, ["a"])
    }

    func testNoBulkButtonWhenNoneOfTheSuggestionsAreMine() {
        XCTAssertNil(ActionReviewSummary(finalized: false, items: [item("b", "suggested", mine: false)]).bulkTitle)
    }

    func testFinalizeSaysWhenNothingWillBeKept() {
        let s = ActionReviewSummary(finalized: false, items: [item("a", "suggested")])
        XCTAssertEqual(s.finalizeTitle, "Finalize with none")
    }

    func testFinalizedListIsLocked() {
        let s = ActionReviewSummary(finalized: true, items: [item("a", "approved")])
        XCTAssertEqual(s.headline, "1 action, finalized")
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
