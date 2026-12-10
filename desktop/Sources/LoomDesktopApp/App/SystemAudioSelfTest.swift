import Foundation

/// `Loomola --system-audio-selftest <dir> [seconds]`
///
/// Records system audio through the real Core Audio tap into
/// `<dir>/system-audio.m4a` for `seconds` (default 30), then exits before
/// the app itself starts: no window, no sign-in, nothing uploaded. Switch
/// the output device while it runs (connect AirPods, change Sound output)
/// and check the file keeps sound after the switch; the `core-audio-tap`
/// log category shows each rebuild.
///
/// System-audio permission belongs to the installed app, so this only
/// works from inside it:
///
///     open -n -a /Applications/Loomola.app --args --system-audio-selftest /tmp/sys 60
enum SystemAudioSelfTest {
    static let flag = "--system-audio-selftest"

    /// Returns normally when the flag is absent. Otherwise never returns.
    static func runAndExitIfRequested(arguments: [String] = CommandLine.arguments) {
        guard let index = arguments.firstIndex(of: flag), arguments.count > index + 1 else { return }
        let directory = URL(fileURLWithPath: arguments[index + 1], isDirectory: true)
        let seconds = arguments.count > index + 2 ? TimeInterval(arguments[index + 2]) ?? 30 : 30
        Task.detached {
            await run(directory: directory, seconds: seconds)
            exit(0)
        }
        dispatchMain()
    }

    private static func run(directory: URL, seconds: TimeInterval) async {
        guard #available(macOS 14.2, *) else {
            FileHandle.standardError.write(Data("system audio tap needs macOS 14.2\n".utf8))
            return
        }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let url = directory.appendingPathComponent("system-audio.m4a")
        try? FileManager.default.removeItem(at: url)
        let capture = CoreAudioTapCaptureCoordinator()
        do {
            try capture.start(outputURL: url)
            try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            _ = try await capture.stop()
        } catch {
            FileHandle.standardError.write(Data("system audio selftest failed: \(error)\n".utf8))
        }
    }
}
