import AppKit
import Carbon.HIToolbox
import Combine
import OSLog
import SwiftUI
@preconcurrency import UserNotifications

private let bootLog = Logger(subsystem: "cloud.dissonance.loom.desktop", category: "boot")

enum RecorderWindowGeometry {
    static let autosaveName = "LoomolaRecorderWindow"
    static let defaultContentSize = NSSize(width: 1240, height: 820)
    static let minimumContentSize = NSSize(width: 1100, height: 700)

    @MainActor
    static func enforceMinimumContentSize(for window: NSWindow) {
        let currentSize = window.contentLayoutRect.size
        let targetSize = NSSize(
            width: max(currentSize.width, minimumContentSize.width),
            height: max(currentSize.height, minimumContentSize.height)
        )

        guard targetSize != currentSize else {
            return
        }

        window.setContentSize(targetSize)
        window.center()
    }
}

@MainActor
final class CameraPreviewState: ObservableObject {
    static let shared = CameraPreviewState()
    static let toggle = Notification.Name("loomola.toggleCameraPreview")
    @Published fileprivate(set) var visible = false
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    // The recorder and the native Settings scene must share one auth/capture session.
    let recorderViewModel = RecorderViewModel()
    let onboardingProgress = OnboardingProgressStore()
    private var statusItem: NSStatusItem?
    /// Parity rank 7: the window hides the timer like Granola; the
    /// menu bar item carries the elapsed time while a note records.
    private var menuBarTimer: Timer?
    private var recordingObservers: Set<AnyCancellable> = []
    /// Bubble overlay wraps the shared camera + position-controller
    /// singletons (CameraCaptureCoordinator.shared,
    /// BubblePositionController.shared) so the RecorderViewModel's
    /// composite recorder reads from the same instances.
    private lazy var bubbleOverlay = BubbleOverlayWindowController(
        positionController: BubblePositionController.shared,
        cameraCoordinator: CameraCaptureCoordinator.shared
    )
    private var recorderWindow: NSWindow?
    private var bubbleHotkey: GlobalHotkey?
    private var recordHotkey: GlobalHotkey?
    private var wasVideoRecording = false

    func applicationDidFinishLaunching(_ notification: Notification) {
        bootLog.notice("applicationDidFinishLaunching — Loomola booted, OSLog plumbing alive")
        NSLog("[loomola] applicationDidFinishLaunching — boot")
        configureMenuBar()
        configureGlobalHotkeys()
        observeAudioRecordingForMenuBar()
        UNUserNotificationCenter.current().delegate = self
        CalendarReminderCoordinator.shared.start()
        NotificationCenter.default.addObserver(
            self, selector: #selector(cameraPreferenceChanged),
            name: VideoCameraPreference.changed, object: nil
        )
        NotificationCenter.default.addObserver(
            self, selector: #selector(toggleIdlePreview),
            name: CameraPreviewState.toggle, object: nil
        )
        // Refresh menubar item titles when the recording state flips
        // so "Start Recording" ↔ "Stop Recording" tracks reality.
        // Also auto-show the bubble overlay when video recording
        // starts — that's the 95% case for what the user wants
        // visible. Auto-hide on video stop so the desktop returns to
        // a clean idle state; the user can still pull it back with
        // ⌥⇧B, and the next video recording auto-shows it again.
        NotificationCenter.default.addObserver(
            forName: RecorderCommands.videoRecordingStateChanged,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                guard let self else { return }
                self.statusItem?.menu?.update()
                let isVideoRecording = RecorderCommands.isVideoRecording
                if isVideoRecording, VideoCameraPreference.enabled(), !self.bubbleOverlay.isVisible {
                    self.bubbleOverlay.showPlaceholder(deviceID: self.recorderViewModel.selectedCameraDeviceID)
                } else if !isVideoRecording, self.wasVideoRecording {
                    self.bubbleOverlay.hide()
                }
                CameraPreviewState.shared.visible = self.bubbleOverlay.isVisible
                self.wasVideoRecording = isVideoRecording
            }
        }
        DispatchQueue.main.async { [weak self] in
            self?.showRecorder()
        }
    }

    /// Register system-wide keyboard shortcuts via Carbon. Unlike menu
    /// `keyEquivalent` (which only fires when the app is frontmost),
    /// these always reach us regardless of which app has focus —
    /// the right primitive for a status-bar app.
    ///
    /// Defaults:
    ///   ⌥⇧B — toggles the bubble overlay.
    ///   ⌥⇧R — toggles composite recording (start if idle, stop +
    ///         upload if recording). Routed to the view model via
    ///         RecorderCommands.toggleRecording NotificationCenter
    ///         broadcast.
    /// Avoid ⌘-only modifiers since every browser, text editor,
    /// and Slack hook them for other things.
    private func configureGlobalHotkeys() {
        bubbleHotkey = GlobalHotkey(
            keyCode: UInt32(kVK_ANSI_B),
            modifiers: UInt32(optionKey | shiftKey),
            handler: { [weak self] in
                Task { @MainActor in
                    self?.toggleBubbleOverlay()
                }
            }
        )
        recordHotkey = GlobalHotkey(
            keyCode: UInt32(kVK_ANSI_R),
            modifiers: UInt32(optionKey | shiftKey),
            handler: {
                RecorderCommands.postToggleRecording()
            }
        )
    }

    private func configureMenuBar() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = item.button {
            if let image = NSImage(named: "loomola-logo-mark") {
                // Constrain to a sensible menubar height (~18pt). Don't mark
                // as a template image — the loomola mark is intentionally
                // colored and should keep its blue/green branding.
                image.size = NSSize(width: 18, height: 18)
                image.isTemplate = false
                button.image = image
                button.imagePosition = .imageOnly
            } else {
                button.title = "Loomola"
            }
        }

        let menu = NSMenu()
        menu.addItem(NSMenuItem(title: "Show Recorder", action: #selector(showRecorder), keyEquivalent: ""))

        // Toggle Recording menu item — fires the same notification as
        // the ⌥⇧R global hotkey. View model in MainRecorderView
        // subscribes and decides start vs stop based on state.
        let recordItem = NSMenuItem(title: "Start Recording", action: #selector(toggleRecording), keyEquivalent: "r")
        recordItem.keyEquivalentModifierMask = [.option, .shift]
        menu.addItem(recordItem)

        // Bubble overlay toggle — title updates in validateMenuItem.
        let bubbleItem = NSMenuItem(title: "Show Bubble Overlay", action: #selector(toggleBubbleOverlay), keyEquivalent: "b")
        bubbleItem.keyEquivalentModifierMask = [.option, .shift]
        menu.addItem(bubbleItem)

        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "Open Dashboard", action: #selector(openDashboard), keyEquivalent: ""))
        menu.addItem(NSMenuItem.separator())
        menu.addItem(NSMenuItem(title: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        item.menu = menu
        statusItem = item
    }

    private func observeAudioRecordingForMenuBar() {
        recorderViewModel.$activeAudioRecordingStartedAt
            .combineLatest(recorderViewModel.$audioNotePausedAt)
            .receive(on: RunLoop.main)
            .sink { [weak self] startedAt, _ in
                guard let self else { return }
                self.menuBarTimer?.invalidate()
                self.menuBarTimer = nil
                guard startedAt != nil else {
                    self.updateMenuBarElapsed()
                    return
                }
                self.updateMenuBarElapsed()
                let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in
                    Task { @MainActor in self?.updateMenuBarElapsed() }
                }
                RunLoop.main.add(timer, forMode: .common)
                self.menuBarTimer = timer
            }
            .store(in: &recordingObservers)
    }

    private func updateMenuBarElapsed() {
        guard let button = statusItem?.button else { return }
        guard let startedAt = recorderViewModel.activeAudioRecordingStartedAt else {
            button.title = ""
            button.imagePosition = button.image == nil ? .noImage : .imageOnly
            button.toolTip = nil
            return
        }
        let elapsed = RecordingElapsedFormatter.elapsed(
            now: Date(),
            startedAt: startedAt,
            pausedAt: recorderViewModel.audioNotePausedAt,
            pausedAccumulatedSeconds: recorderViewModel.audioNotePausedAccumulatedSeconds
        )
        let label = RecordingElapsedFormatter.string(seconds: elapsed)
        button.attributedTitle = NSAttributedString(
            string: " " + label,
            attributes: [.font: NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium)]
        )
        button.imagePosition = button.image == nil ? .noImage : .imageLeft
        button.toolTip = recorderViewModel.audioNotePausedAt == nil
            ? "Loomola is recording"
            : "Loomola is paused"
    }

    @objc private func toggleRecording() {
        RecorderCommands.postToggleRecording()
    }

    @objc private func showRecorder() {
        NSApp.setActivationPolicy(.regular)
        NSApp.unhide(nil)
        NSApp.activate(ignoringOtherApps: true)

        let window = makeRecorderWindow()
        if window.isMiniaturized {
            window.deminiaturize(nil)
        }
        window.makeKeyAndOrderFront(nil)
        window.orderFrontRegardless()
    }

    @objc private func cameraPreferenceChanged() {
        if !VideoCameraPreference.enabled() { bubbleOverlay.hide() }
        CameraPreviewState.shared.visible = bubbleOverlay.isVisible
        statusItem?.menu?.update()
    }

    @objc private func toggleIdlePreview() {
        guard !recorderViewModel.isStartingRecording, recorderViewModel.activeRecordingKind == nil else { return }
        toggleBubbleOverlay()
    }

    @objc private func toggleBubbleOverlay() {
        guard VideoCameraPreference.enabled() else { return }
        if bubbleOverlay.isVisible {
            bubbleOverlay.hide()
        } else {
            bubbleOverlay.showPlaceholder(deviceID: recorderViewModel.selectedCameraDeviceID)
        }
        CameraPreviewState.shared.visible = bubbleOverlay.isVisible
    }

    @objc private func openDashboard() {
        let url = (try? DesktopAuthConfiguration.fromEnvironment().apiBaseURL)
            ?? URL(string: "https://loom.dissonance.cloud")!
        NSWorkspace.shared.open(url)
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard RecorderCommands.isAnyRecording else {
            return .terminateNow
        }

        let alert = NSAlert()
        alert.messageText = "Recording in progress"
        alert.informativeText = "Quit Loomola and discard the current recording?"
        alert.alertStyle = .warning
        alert.addButton(withTitle: "Keep Recording")
        let discardButton = alert.addButton(withTitle: "Discard & Quit")
        discardButton.hasDestructiveAction = true

        let response = alert.runModal()
        if response == .alertSecondButtonReturn {
            RecorderCommands.postDiscardRecordingAndQuit()
            return .terminateLater
        }

        showRecorder()
        return .terminateCancel
    }

    private func makeRecorderWindow() -> NSWindow {
        if let recorderWindow {
            return recorderWindow
        }

        let rootView = MainRecorderView(
            viewModel: recorderViewModel,
            onboardingProgress: onboardingProgress
        )
            .frame(
                minWidth: RecorderWindowGeometry.minimumContentSize.width,
                minHeight: RecorderWindowGeometry.minimumContentSize.height
            )
        let hostingController = NSHostingController(rootView: rootView)
        let window = NSWindow(
            contentRect: NSRect(
                x: 192,
                y: 280,
                width: RecorderWindowGeometry.defaultContentSize.width,
                height: RecorderWindowGeometry.defaultContentSize.height
            ),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.title = "Loomola"
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.collectionBehavior = [.managed, .moveToActiveSpace]
        window.isReleasedWhenClosed = false
        window.minSize = RecorderWindowGeometry.minimumContentSize
        window.tabbingMode = .disallowed
        window.setFrameAutosaveName(RecorderWindowGeometry.autosaveName)
        window.contentViewController = hostingController
        RecorderWindowGeometry.enforceMinimumContentSize(for: window)
        window.center()
        recorderWindow = window
        return window
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        showRecorder()
        return true
    }
}

extension AppDelegate: NSMenuItemValidation {
    func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
        if menuItem.action == #selector(toggleBubbleOverlay) {
            guard VideoCameraPreference.enabled() else {
                menuItem.title = "Camera Off"
                return false
            }
            menuItem.title = bubbleOverlay.isVisible
                ? "Hide Bubble Overlay"
                : "Show Bubble Overlay"
        } else if menuItem.action == #selector(toggleRecording) {
            menuItem.title = RecorderCommands.isVideoRecording
                ? "Stop Recording"
                : "Start Recording"
        }
        return true
    }
}

extension AppDelegate: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        // Meeting reminders should remain visible even when Loomola happens
        // to be the active app; no auto-recording or surprise window focus.
        completionHandler([.banner, .sound])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        // "Video ready" / "Note ready": open its page.
        if let raw = response.notification.request.content.userInfo[ReadyNotification.openURLKey] as? String,
           let url = URL(string: raw) {
            Task { @MainActor in
                NSWorkspace.shared.open(url)
                completionHandler()
            }
            return
        }
        guard let context = CalendarReminderNotification.context(
            from: response.notification.request.content.userInfo
        ) else {
            completionHandler()
            return
        }

        let actionIdentifier = response.actionIdentifier
        Task { @MainActor [weak self] in
            defer { completionHandler() }
            guard let self else { return }
            switch actionIdentifier {
            case CalendarReminderNotification.joinActionIdentifier:
                if let url = context.joinURL {
                    NSWorkspace.shared.open(url)
                }
            case CalendarReminderNotification.takeNotesActionIdentifier:
                showRecorder()
                RecorderCommands.postCalendarMeetingAction(
                    .init(context: context, intent: .startNotes)
                )
            case UNNotificationDefaultActionIdentifier:
                showRecorder()
                RecorderCommands.postCalendarMeetingAction(
                    .init(context: context, intent: .show)
                )
            default:
                break
            }
        }
    }
}
