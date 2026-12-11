import CoreGraphics

/// 4pt-based spacing rhythm. Granola is on 4pt; we follow them so cards
/// breathe at the smaller window sizes our desktop app uses.
enum DSSpacing {
    static let xs: CGFloat = DSTokens.Spacing.xs
    static let sm: CGFloat = DSTokens.Spacing.sm
    static let md: CGFloat = DSTokens.Spacing.md
    static let lg: CGFloat = DSTokens.Spacing.lg
    static let xl: CGFloat = DSTokens.Spacing.xl
    static let xxl: CGFloat = DSTokens.Spacing.xxl
    static let xxxl: CGFloat = DSTokens.Spacing.xxxl
}
