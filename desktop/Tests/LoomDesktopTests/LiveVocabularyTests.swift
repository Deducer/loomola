import XCTest
@testable import LoomDesktopApp

final class LiveVocabularyTests: XCTestCase {
    func testLegacyServerAndBoundedHints() throws {
        let old = Data(#"{"accessToken":"test","expiresIn":30}"#.utf8)
        XCTAssertNil(try JSONDecoder().decode(LiveTranscriptionTokenResponse.self, from: old).vocabulary)
        let hints = LiveVocabulary(hints: ["Blue Moon", "skip:weight", "a,b"] + Array(repeating: "abc", count: 200), corrections: [:])
        XCTAssertEqual(hints.queryItems.first, URLQueryItem(name: "keyterm", value: "Blue Moon"))
        XCTAssertGreaterThanOrEqual(hints.queryItems.count, 70)
        XCTAssertLessThanOrEqual(hints.queryItems.count, 100)
        XCTAssertFalse(hints.queryItems.contains { $0.value == "skip:weight" })
    }

    func testCorrectsPhrasesWithinOneSpeaker() {
        let dictionary = LiveVocabulary(hints: [], corrections: ["blue moon": "BluMoon", "brie": "Bree"])
        XCTAssertEqual(dictionary.correctText("BRIE, Blue moon!"), "Bree, BluMoon!")
        XCTAssertEqual(dictionary.correctText("Brief"), "Brief")
        let words = [
            LiveTranscriptWord(word: "Blue", start: 1, end: 1.2, confidence: 1, source: .systemAudio, speaker: 2),
            LiveTranscriptWord(word: "moon.", start: 1.3, end: 1.9, confidence: 1, source: .systemAudio, speaker: 2)
        ]
        let result = dictionary.correct(words)
        XCTAssertEqual(result.map(\.word), ["BluMoon."])
        XCTAssertEqual(result.first?.start, 1)
        XCTAssertEqual(result.first?.end, 1.9)
        var other = words
        other[1].speaker = 3
        XCTAssertEqual(dictionary.correct(other), other)
    }
}
