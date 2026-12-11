import XCTest
@testable import LoomDesktopApp

final class MarkdownDisplayNormalizerTests: XCTestCase {
    func testNormalizesGeneratedTaskTableIntoBullets() {
        let markdown = """
        # Next Week

        | Task | Owner | Notes |
        |---|---|---|
        | Retry first sequence shot | Omar | Report back Monday |
        | Check timeline | Ian/Jeremy | Sarah traveling overseas |
        """

        let normalized = MarkdownDisplayNormalizer.normalizeGeneratedNotes(markdown)

        XCTAssertFalse(normalized.contains("| Task | Owner | Notes |"))
        XCTAssertFalse(normalized.contains("|---|---|---|"))
        XCTAssertTrue(normalized.contains("- **Retry first sequence shot** (Omar): Report back Monday"))
        XCTAssertTrue(normalized.contains("- **Check timeline** (Ian/Jeremy): Sarah traveling overseas"))
    }

    func testRemovesGeneratedHorizontalRulesAndCollapsesDoubledBold() {
        let markdown = """
        ****Highlights****

        ---

        - ****Reviewer notes**** arrived.
        """

        let normalized = MarkdownDisplayNormalizer.normalizeGeneratedNotes(markdown)

        XCTAssertFalse(normalized.contains("---"))
        XCTAssertFalse(normalized.contains("****"))
        XCTAssertTrue(normalized.contains("**Highlights**"))
        XCTAssertTrue(normalized.contains("- **Reviewer notes** arrived."))
    }

    func testCollapsesDoubledBoldWhenInnerTextContainsMarkdown() {
        let markdown = #"****Key finding: using the **`@mention`** syntax helps.****"#

        let normalized = MarkdownDisplayNormalizer.normalizeGeneratedNotes(markdown)

        XCTAssertFalse(normalized.hasPrefix("****"))
        XCTAssertFalse(normalized.hasSuffix("****"))
        XCTAssertTrue(normalized.hasPrefix("**Key finding:"))
        XCTAssertTrue(normalized.hasSuffix("helps.**"))
    }

    func testCompactsGeneratedHeadingGapsWithoutRemovingParagraphBreaks() {
        let markdown = """
        # Summary

        The venue is not confirmed.

        The team needs the address.



        ## Next steps

        - Text Vivek
        """

        let normalized = MarkdownDisplayNormalizer.normalizeGeneratedNotes(markdown)

        XCTAssertTrue(normalized.contains("# Summary\nThe venue is not confirmed."))
        XCTAssertTrue(normalized.contains("The venue is not confirmed.\n\nThe team needs the address."))
        XCTAssertTrue(normalized.contains("## Next steps\n- Text Vivek"))
        XCTAssertTrue(normalized.contains("The team needs the address.\n## Next steps"))
        XCTAssertFalse(normalized.contains("\n\n\n"))
    }

    func testOneGapBetweenSectionsOfGeneratedNotes() {
        let markdown = "# Untitled note\n\n## Summary\nShort recording.\n\n## Decisions\n- Drop the storm shot.\n\n## Action items\n- Send the cut."
        XCTAssertEqual(
            MarkdownDisplayNormalizer.normalizeGeneratedNotes(markdown),
            "# Untitled note\n## Summary\nShort recording.\n## Decisions\n- Drop the storm shot.\n## Action items\n- Send the cut."
        )
    }
}
