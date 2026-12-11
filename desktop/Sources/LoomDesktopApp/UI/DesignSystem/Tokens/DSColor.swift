import AppKit
import SwiftUI

/// Loomola color tokens. Use these everywhere instead of
/// `Color(nsColor: .windowBackgroundColor)` and friends — system
/// semantic colors don't carry brand identity.
///
/// Each token resolves to an explicit light + dark RGB pair. The dark
/// values follow Granola's warm charcoal scale (parity audit,
/// `docs/superpowers/specs/2026-10-28-granola-pixel-parity-audit.md`,
/// rank 1); the light values come from the same family as Granola's
/// docs palette (#F2F2EC background).
enum DSColor {
    // Values come from design/tokens.json via DSTokens.generated.swift,
    // the same file that generates the web app's CSS variables. Change
    // a colour there, not here.
    enum Bg {
        /// Main window background. Warm off-white in light, warm charcoal in dark.
        static let canvas = Color.token(DSTokens.Color.canvas)
        /// The sidebar rail. One step darker than the canvas.
        static let sidebar = Color.token(DSTokens.Color.sidebar)
        /// Cards, pills, transcript bubbles — the layer above canvas.
        static let surface = Color.token(DSTokens.Color.surface)
        /// Hovered cards, popovers, menus — the layer above surface.
        static let surfaceRaised = Color.token(DSTokens.Color.surfaceRaised)
        /// Inset wells, secondary chips, disabled-button background.
        static let subtle = Color.token(DSTokens.Color.subtle)
    }

    enum Text {
        static let primary = Color.token(DSTokens.Color.textPrimary)
        static let secondary = Color.token(DSTokens.Color.textSecondary)
        static let tertiary = Color.token(DSTokens.Color.textTertiary)
    }

    enum Border {
        /// 1px hairlines, dividers.
        static let subtle = Color.token(DSTokens.Color.borderSubtle)
        /// Card outlines when used (rare — most cards use shadow only).
        static let strong = Color.token(DSTokens.Color.borderStrong)
    }

    enum Accent {
        /// Brand blue. Primary CTAs on the video product and brand moments.
        static let primary = Color.token(DSTokens.Color.accent)
        /// Soft hover/selected fills derived from accent.
        static let muted = Color.token(DSTokens.Color.accentMuted)
        /// CTA and AI accent: Generate notes, Enhanced, live-transcript
        /// dots, New folder, + New note. Granola uses its lime here;
        /// Loomola keeps its own blue so the two apps never read as
        /// the same thing side by side (Ian, 2026-10-28).
        static let ai = Color.token(DSTokens.Color.ai)
        /// Soft fill behind accent-tinted chips.
        static let aiMuted = Color.token(DSTokens.Color.aiMuted)
        /// Text and glyphs on a filled accent surface.
        static let onAccent = Color.token(DSTokens.Color.onAccent)
        /// Calendar event bars in the Coming up card. Same blue as the
        /// rest of the accent so the home reads as one product.
        static let calendar = primary
    }

    enum State {
        /// Live recording dot, HUD red.
        static let recording = Color.token(DSTokens.Color.recording)
        /// Granted, uploaded, success.
        static let success = Color.token(DSTokens.Color.success)
        /// Permission pending, "ask later," soft warn.
        static let warning = Color.token(DSTokens.Color.warning)
        /// Destructive actions — Delete, Discard, irreversible
        /// confirms. Distinct from `recording` (which is the live
        /// red HUD dot) so a refactor to either doesn't drag the
        /// other along.
        static let danger = Color.token(DSTokens.Color.danger)
    }

    /// Resolve a token under one appearance and return it as `#RRGGBB`
    /// (sRGB, uppercase). Used by the design-system tests to pin the
    /// Granola values; cheap enough for diagnostics too.
    static func hex(_ color: Color, dark: Bool) -> String {
        let appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        var resolved = NSColor(color)
        appearance?.performAsCurrentDrawingAppearance {
            resolved = NSColor(color).usingColorSpace(.sRGB) ?? NSColor(color)
        }
        let r = Int((resolved.redComponent * 255).rounded())
        let g = Int((resolved.greenComponent * 255).rounded())
        let b = Int((resolved.blueComponent * 255).rounded())
        return String(format: "#%02X%02X%02X", r, g, b)
    }
}

extension Color {
    /// `Color(hex: 0x252525)` — sRGB, opaque.
    init(hex: UInt32) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: 1
        )
    }
}

private extension Color {
    /// A generated token pair as a dynamic Color.
    static func token(_ pair: DSTokenPair) -> Color {
        let light = Color(hex: pair.light).opacity(pair.lightAlpha)
        let dark = Color(hex: pair.dark).opacity(pair.darkAlpha)
        return dynamic(light: light, dark: dark)
    }

    /// Build a Color that resolves to `light` in Aqua and `dark` in
    /// DarkAqua. Pulls through `NSColor`'s dynamic-provider initializer
    /// so it honors the user's system appearance + per-window override.
    static func dynamic(light: Color, dark: Color) -> Color {
        Color(NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            return NSColor(isDark ? dark : light)
        })
    }
}
