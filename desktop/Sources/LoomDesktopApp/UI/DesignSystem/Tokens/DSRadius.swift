import CoreGraphics

/// Corner radius tokens. Cards use `lg`. Buttons use `md` (regular)
/// or `pill` (CTA).
enum DSRadius {
    static let sm: CGFloat = DSTokens.Radius.sm
    static let md: CGFloat = DSTokens.Radius.md
    static let lg: CGFloat = DSTokens.Radius.lg
    static let xl: CGFloat = DSTokens.Radius.xl
    /// Effectively unbounded — use on pill buttons to get fully rounded ends.
    static let pill: CGFloat = 9999
}
