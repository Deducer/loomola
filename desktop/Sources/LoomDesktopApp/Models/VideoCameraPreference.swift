import Foundation

/// The device picker still remembers which camera to use when re-enabled.
enum VideoCameraPreference {
    static let key = "loomola.videoCameraEnabled"
    static let changed = Notification.Name("loomola.videoCameraPreferenceChanged")

    static func enabled(in defaults: UserDefaults = .standard) -> Bool {
        defaults.object(forKey: key) as? Bool ?? true
    }
}
