import AppKit
import Combine
import CoreGraphics
import Foundation
import OSLog
import UserNotifications

private let recorderLog = Logger(subsystem: "cloud.dissonance.loom.desktop", category: "recorder")

private enum AudioInactivityAutoStop {
    static let meaningfulLevelThreshold = 0.02
    static let silenceInterval: TimeInterval = 15 * 60
    static let pollIntervalNanoseconds: UInt64 = 5_000_000_000
}

@MainActor
final class RecorderViewModel: ObservableObject {
    @Published private(set) var state: RecorderState = .signedOut
    @Published var email = ""
    @Published var password = ""
    @Published private(set) var isSigningIn = false
    @Published var audioTitle = ""
    @Published private(set) var audioTitleManuallyEdited = false
    @Published var includeMicInAudioNote = true
    @Published var includeSystemAudioInAudioNote =
        RecorderViewModel.defaultIncludeSystemAudioInAudioNote()
    @Published private(set) var statusMessage = "Sign in to capture with Loomola."
    @Published private(set) var configuration: DesktopAuthConfiguration?
    @Published private(set) var activeRecordingKind: DesktopRecordingKind? {
        didSet {
            guard oldValue != activeRecordingKind else { return }
            if activeRecordingKind != nil {
                startSessionKeepAlive()
            } else {
                stopSessionKeepAlive()
            }
            updateCaptureMarker()
        }
    }
    @Published private(set) var finalizingRecordingKind: DesktopRecordingKind? {
        didSet { updateCaptureMarker() }
    }

    /// Tells the auto-updater a recording, its start, its upload or a
    /// Recovery upload is in progress.
    private func updateCaptureMarker() {
        CaptureActivityMarker.shared.set(
            active: activeRecordingKind != nil
                || finalizingRecordingKind != nil
                || isStartingRecording
                || orphanRetryInProgress != nil
        )
    }
    @Published private(set) var activeAudioRecordingStartedAt: Date?
    @Published private(set) var activeAudioRecordingSlug: String?
    /// Backend media_object UUID for the active audio recording.
    /// Used by the live-notes side panel to PUT the typed body to
    /// /api/notes/<id> via debounced autosave. Cleared when the
    /// recording stops.
    @Published private(set) var activeAgenda: MeetingAgenda?
    @Published private(set) var activeAudioRecordingId: String?
    /// True while the audio note recording is paused. Drives the
    /// Pause↔Resume UI state in RecordingHomeView. Mirrors
    /// AudioNoteRecorder.paused but kept as an @Published mirror
    /// so SwiftUI re-renders on transition.
    @Published private(set) var isAudioNotePaused: Bool = false
    /// True only while a confirmed audio-note discard is stopping capture
    /// and deleting its local/backend draft. This keeps the UI honest without
    /// routing a discard through the upload-oriented `.finalizing` state.
    @Published private(set) var isDiscardingAudioNote: Bool = false
    /// Wall-clock time of the most recent pause for the active audio
    /// note recording. Used to freeze the elapsed-timer display while
    /// paused. Nil when running.
    @Published private(set) var audioNotePausedAt: Date?
    /// Total time (seconds) the active recording has spent paused.
    /// The timer in RecordingHomeView shows
    /// (now - startedAt) - audioNotePausedAccumulatedSeconds so
    /// it matches the actual recorded audio duration.
    @Published private(set) var audioNotePausedAccumulatedSeconds: TimeInterval = 0
    /// Live-typed manual notes body for the active audio recording.
    /// Bound to the NotesSidePanel textarea, debounced-saved to
    /// /api/notes/<mediaId> while recording.
    @Published var liveNotesBody: String = ""
    @Published private(set) var activeVideoRecordingStartedAt: Date?
    /// Video pause state. While paused the composite drops frames and
    /// audio, so the file skips the paused span.
    @Published private(set) var isVideoPaused = false
    @Published private(set) var videoPausedSince: Date?
    @Published private(set) var videoPausedAccumulatedSeconds: TimeInterval = 0
    private var videoMicResumedAt: Date?
    /// True while a discarded take's capture is still shutting down.
    @Published private(set) var videoTeardownInFlight = false
    /// True while the composite recorder is being set up off the
    /// main actor. The Start button binds to !isStartingRecording so
    /// double-clicks during cold-start can't re-enter and the UI
    /// reads as "starting…" instead of dead.
    @Published private(set) var isStartingRecording: Bool = false {
        didSet { updateCaptureMarker() }
    }
    @Published private(set) var audioLevel = 0.0
    /// What the video recording HUD shows about the microphone. Driven
    /// by `monitorVideoMic`, which watches audio actually reaching the
    /// composite file, not just the mic meter.
    @Published private(set) var videoMicStatus: VideoMicStatus = .starting
    @Published private(set) var meetingContext: MeetingContext?
    @Published private(set) var meetingPromptContext: MeetingContext?
    @Published private(set) var meetingDetectionEnabled: Bool =
        UserDefaults.standard.object(forKey: "loomola.meetingDetectionEnabled") as? Bool ?? true
    @Published private(set) var floatingRecordingIndicatorEnabled: Bool =
        UserDefaults.standard.object(forKey: "loomola.floatingRecordingIndicatorEnabled") as? Bool ?? true
    @Published private(set) var liveTranscriptionEnabled: Bool =
        UserDefaults.standard.object(forKey: "loomola.liveTranscriptionEnabled") as? Bool ?? true
    @Published private(set) var calendarAttendeesEnabled: Bool =
        UserDefaults.standard.object(forKey: "loomola.calendarAttendeesEnabled") as? Bool ?? true
    /// Off unless the user turns it on: it saves pictures of the meeting
    /// window (other people's shared screens) into the note.
    @Published private(set) var meetingScreenshotsEnabled: Bool =
        UserDefaults.standard.object(forKey: "loomola.meetingScreenshotsEnabled") as? Bool ?? false
    /// Send finished caption lines to the server during a recording so an
    /// agent can follow the call. Off by default.
    @Published private(set) var liveCaptionFeedEnabled: Bool =
        UserDefaults.standard.object(forKey: "loomola.liveCaptionFeedEnabled") as? Bool ?? false
    @Published private(set) var calendarRemindersEnabled: Bool =
        CalendarReminderPreferences.isEnabled
    @Published private(set) var nativeMessagingStatus = "Chrome bridge can be installed after the extension is loaded."
    @Published private(set) var isInstallingNativeMessagingHost = false
    @Published private(set) var captureSources = CaptureSourceSnapshot(
        displays: [],
        windows: [],
        cameras: [],
        microphones: []
    )
    @Published private(set) var recorderReadiness =
        RecorderReadinessSnapshot.checking(mode: .video)
    /// User's chosen camera + mic device ids. nil means "system default."
    /// Persisted to UserDefaults so the choice carries across launches.
    @Published var selectedCameraDeviceID: String? = UserDefaults.standard
        .string(forKey: "loomola.selectedCameraDeviceID")
    @Published var selectedMicDeviceID: String? = UserDefaults.standard
        .string(forKey: "loomola.selectedMicDeviceID")
    @Published var systemAudioCaptureMode: SystemAudioCaptureMode =
        RecorderViewModel.initialSystemAudioCaptureMode()
    @Published var selectedSystemAudioDeviceID: String? = UserDefaults.standard
        .string(forKey: "loomola.selectedSystemAudioDeviceID")

    /// Lazily-built service powering the Recent strip on the idle
    /// home view. Created on first access once the backend client
    /// exists; nil on signed-out state. Read by MainRecorderView via
    /// `recentRecordings` accessor.
    private var _recentService: RecentRecordingsService?

    var recentRecordings: RecentRecordingsService {
        if let existing = _recentService { return existing }
        // If the backend isn't ready yet, vend a dummy service that
        // never fetches (it'll be replaced when the user signs in).
        let usingRealBackend = backendClient != nil
        let backend = backendClient ?? BackendClient(
            baseURL: configuration?.apiBaseURL ?? URL(string: "https://loom.dissonance.cloud")!
        ) { throw RecorderViewModelError.missingAccessToken }
        let service = RecentRecordingsService(backend: backend)
        recorderLog.notice("recentRecordings — created service (real backend: \(usingRealBackend, privacy: .public))")
        _recentService = service
        return service
    }

    private var authService: DesktopAuthService?
    private var accessToken: String?
    private(set) var backendClient: BackendClient?
    private var audioNoteRecorder: AudioNoteRecorder?
    let liveTranscription = LiveTranscriptionCoordinator()
    private var meetingScreenshots: MeetingScreenshotCapturer?
    private var liveCaptionFeed: LiveCaptionFeed?
    /// Recorded-audio seconds already in the note when this segment started
    /// (a resumed note), so screenshot offsets continue from there.
    private var meetingScreenshotOffsetBase: TimeInterval = 0
    private var obsidianExportWriter: ObsidianExportWriter?
    private var obsidianRealtimeSubscriber: ObsidianRealtimeSubscriber?
    private var obsidianSyncTask: Task<Void, Never>?
    private var obsidianRealtimeTask: Task<Void, Never>?
    private var meetingWatchTask: Task<Void, Never>?
    private var audioInactivityMonitorTask: Task<Void, Never>?
    private var obsidianSyncInFlight = false
    private var meetingPromptSuppression: MeetingPromptSuppression?
    private var autoSuggestedAudioTitle: String?
    private var audioTitleAutosaveTask: Task<Void, Never>?
    private var liveTranscriptionCancellable: AnyCancellable?
    @Published private(set) var lastStoppedAudioRecordingForReview: RecentRecording?
    /// Resume after Stop: the saved note the active audio recording is
    /// appending a segment to. nil for a fresh note.
    private var resumingSavedNote: AudioNoteResumeTarget?
    /// The Recent row that note was opened from, so Discard returns to it.
    private var resumingSavedNoteRecording: RecentRecording?
    private var lastSyncedAudioTitle: String = ""
    private var lastAudioLevelUpdate = Date.distantPast
    private var lastMeaningfulAudioAt: Date?
    private var audioInactivityHasSeenMeaningfulAudio = false
    /// Tracks already flagged as failing to write this session, so the
    /// 5-second tick raises one alert per track rather than one per tick.
    private var warnedFailingAudioTracks: Set<TrackKind> = []
    private var lastAudioBufferAt: Date?
    private var audioBufferActivityHasStarted = false
    private var recorderReadinessMode: RecorderReadinessMode = .video
    private var readinessRefreshTask: Task<Void, Never>?
    private var lastBackendReadinessStatus: BackendReadinessStatus = .unknown
    private let captureSourceProvider: CaptureSourceProvider?
    private let screenCaptureCoordinator: ScreenCaptureCoordinator?
    private let nativeMessagingInstaller = NativeMessagingHostInstaller()
    private var activeRecordingURL: URL?
    /// Composite recorder for the M2 video flow. Holds AVAssetWriter +
    /// CIContext + sample-buffer plumbing for screen + bubble + mic.
    /// nil when no composite recording is active.
    private var compositeRecorder: Any? // CompositeRecorder gated on macOS 14
    /// Mic coordinator dedicated to the active composite recording.
    /// Separate from audioNoteRecorder so video + audio note flows don't
    /// share state. Stops on stopLocalRecordingAndUpload.
    private var compositeMicCoordinator: MicrophoneCaptureCoordinator?
    private var compositeStartWatchdogTask: Task<Void, Never>?
    private var pendingCompositeMicTask: Task<Void, Never>?
    private var videoMicMonitorTask: Task<Void, Never>?
    private var videoMicLastSoundAt: Date?
    private var pendingCompositeStartToken: UUID?
    private var activeCompositeRecordingToken: UUID?

    private static let allowAppleSystemAudioCaptureKey = "loomola.allowAppleSystemAudioCapture"

    static var allowsAppleSystemAudioCapture: Bool {
        UserDefaults.standard.bool(forKey: allowAppleSystemAudioCaptureKey)
    }

    static var systemAudioCaptureModesForSettings: [SystemAudioCaptureMode] {
        var modes: [SystemAudioCaptureMode] = []
        if #available(macOS 14.2, *) {
            modes.append(.coreAudioTap)
        }
        modes.append(.audioDevice)
        if allowsAppleSystemAudioCapture {
            modes.append(.screenCaptureKit)
        }
        return modes
    }

    private static func defaultIncludeSystemAudioInAudioNote() -> Bool {
        if #available(macOS 14.2, *) {
            return true
        }
        return false
    }

    private static func initialSystemAudioCaptureMode() -> SystemAudioCaptureMode {
        let defaultMode: SystemAudioCaptureMode
        if #available(macOS 14.2, *) {
            defaultMode = .coreAudioTap
        } else {
            defaultMode = .audioDevice
        }
        let stored = SystemAudioCaptureMode(
            rawValue: UserDefaults.standard.string(forKey: "loomola.systemAudioCaptureMode") ?? ""
        ) ?? defaultMode
        if stored == .coreAudioTap {
            if #available(macOS 14.2, *) {
                return .coreAudioTap
            }
            UserDefaults.standard.set(
                SystemAudioCaptureMode.audioDevice.rawValue,
                forKey: "loomola.systemAudioCaptureMode"
            )
            return .audioDevice
        }
        if stored == .screenCaptureKit && !allowsAppleSystemAudioCapture {
            UserDefaults.standard.set(
                defaultMode.rawValue,
                forKey: "loomola.systemAudioCaptureMode"
            )
            return defaultMode
        }
        return stored
    }

    /// Persist + apply the user's chosen camera device ID. Restarting
    /// the shared camera coordinator with the new ID swaps the input
    /// without tearing the session down.
    func setSelectedCameraDevice(id: String?) {
        selectedCameraDeviceID = id
        if let id {
            UserDefaults.standard.set(id, forKey: "loomola.selectedCameraDeviceID")
        } else {
            UserDefaults.standard.removeObject(forKey: "loomola.selectedCameraDeviceID")
        }
        // If the camera is currently running (bubble visible or
        // composite recording in progress), swap the input now.
        CameraCaptureCoordinator.shared.requestPermissionAndStart(deviceID: id)
        scheduleReadinessRefresh(checkBackend: false)
    }

    /// Persist the chosen mic ID. The active composite recording (if
    /// any) keeps its current mic — the swap takes effect on the next
    /// startLocalRecording call. We could swap mid-recording too but
    /// it's surprising UX, so defer.
    func setSelectedMicDevice(id: String?) {
        selectedMicDeviceID = id
        if let id {
            UserDefaults.standard.set(id, forKey: "loomola.selectedMicDeviceID")
        } else {
            UserDefaults.standard.removeObject(forKey: "loomola.selectedMicDeviceID")
        }
        scheduleReadinessRefresh(checkBackend: false)
    }

    func setSystemAudioCaptureMode(_ mode: SystemAudioCaptureMode) {
        guard mode != .screenCaptureKit || Self.allowsAppleSystemAudioCapture else {
            systemAudioCaptureMode = .coreAudioTap
            UserDefaults.standard.set(
                SystemAudioCaptureMode.coreAudioTap.rawValue,
                forKey: "loomola.systemAudioCaptureMode"
            )
            scheduleReadinessRefresh(checkBackend: false)
            return
        }
        systemAudioCaptureMode = mode
        UserDefaults.standard.set(mode.rawValue, forKey: "loomola.systemAudioCaptureMode")
        scheduleReadinessRefresh(checkBackend: false)
    }

    func setSelectedSystemAudioDevice(id: String?) {
        selectedSystemAudioDeviceID = id
        if let id {
            UserDefaults.standard.set(id, forKey: "loomola.selectedSystemAudioDeviceID")
        } else {
            UserDefaults.standard.removeObject(forKey: "loomola.selectedSystemAudioDeviceID")
        }
        scheduleReadinessRefresh(checkBackend: false)
    }

    var needsSystemAudioDeviceSelection: Bool {
        includeSystemAudioInAudioNote &&
            systemAudioCaptureMode == .audioDevice &&
            selectedSystemAudioDeviceID == nil
    }
    private let obsidianSyncIntervalNanoseconds: UInt64 = 300_000_000_000
    private let meetingWatchIntervalNanoseconds: UInt64 = 15_000_000_000

    init() {
        if #available(macOS 14.0, *) {
            captureSourceProvider = CaptureSourceProvider()
            screenCaptureCoordinator = ScreenCaptureCoordinator()
        } else {
            captureSourceProvider = nil
            screenCaptureCoordinator = nil
        }

        do {
            let config = try DesktopAuthConfiguration.fromEnvironment()
            configuration = config
            let service = DesktopAuthService(configuration: config)
            authService = service
            backendClient = BackendClient(baseURL: config.apiBaseURL) { [weak self] in
                guard let token = try await self?.currentAccessToken() else {
                    throw RecorderViewModelError.missingAccessToken
                }
                return token
            }
            audioNoteRecorder = backendClient.map {
                let recorder = AudioNoteRecorder(backend: $0)
                recorder.onAudioLevel = { [weak self] level in
                    Task { @MainActor in
                        self?.recordAudioLevel(level)
                    }
                }
                recorder.onLiveAudioBuffer = { [weak self] source, buffer, position in
                    let copy = buffer.loomolaCopyForAsyncUse()
                    Task { @MainActor in
                        self?.recordAudioBuffer(source: source)
                        if let copy {
                            self?.liveTranscription.append(buffer: copy, source: source, position: position)
                        }
                    }
                }
                return recorder
            }
            liveTranscriptionCancellable = liveTranscription.objectWillChange.sink { [weak self] _ in
                self?.objectWillChange.send()
            }
            obsidianExportWriter = backendClient.map { ObsidianExportWriter(backend: $0) }
            obsidianRealtimeSubscriber = ObsidianRealtimeSubscriber(configuration: config) { [weak self] in
                guard let token = try await self?.currentAccessToken() else {
                    throw RecorderViewModelError.missingAccessToken
                }
                return token
            }
            statusMessage = "Ready to sign in. Saved sessions are not auto-restored in this dev build."
        } catch {
            state = .failed(message: error.localizedDescription)
            statusMessage = error.localizedDescription
        }
    }

    func restoreSession() async {
        guard let authService else {
            recorderLog.notice("restoreSession — no authService configured (env missing?)")
            return
        }
        recorderLog.notice("restoreSession — attempting restore")
        do {
            // Plain REST call with a bounded timeoutInterval — the old
            // continuation-race workaround existed because the Supabase
            // SDK's setSession could hang forever; the SDK is gone from
            // the auth path.
            if let session = try await authService.restoreSession() {
                apply(session: session)
                statusMessage = "Signed in from saved session."
                recorderLog.notice("restoreSession — succeeded, applied session")
            } else {
                recorderLog.notice("restoreSession — returned nil (no saved session)")
            }
        } catch {
            recorderLog.error("restoreSession — failed: \(error.localizedDescription, privacy: .public)")
            statusMessage = "Saved session could not be restored. Sign in again."
        }
    }

    func signIn() {
        guard let authService else { return }
        guard !isSigningIn else { return }
        isSigningIn = true
        statusMessage = "Signing in..."
        let email = email.trimmingCharacters(in: .whitespacesAndNewlines)
        let password = password
        Task { @MainActor in
            defer { isSigningIn = false }
            do {
                let session = try await authService.signIn(email: email, password: password)
                apply(session: session)
                statusMessage = "Signed in. Backend upload client is ready."
                recorderLog.notice("signIn — succeeded")
            } catch {
                state = .signedOut
                let message = signInFailureMessage(for: error)
                statusMessage = message
                recorderLog.error("signIn — failed: \(message, privacy: .public)")
            }
        }
    }

    private func signInFailureMessage(for error: Error) -> String {
        let raw = error.localizedDescription
        let lower = raw.lowercased()
        if lower.contains("exceed_egress_quota") ||
            lower.contains("payment required") ||
            lower.contains("service for this project is restricted") {
            return "Sign-in failed: Supabase has restricted this project for exceeding its egress quota. Upgrade or remove the spend cap in Supabase, then try again."
        }
        return "Sign-in failed: \(raw)"
    }

    func signOut() {
        guard let authService else { return }
        Task {
            compositeStartWatchdogTask?.cancel()
            pendingCompositeMicTask?.cancel()
            compositeStartWatchdogTask = nil
            pendingCompositeMicTask = nil
            pendingCompositeStartToken = nil
            activeCompositeRecordingToken = nil
            isStartingRecording = false
            if let screenCaptureCoordinator {
                try? await screenCaptureCoordinator.stop()
                screenCaptureCoordinator.onScreenSampleBuffer = nil
            }
            _ = try? await compositeMicCoordinator?.stop()
            compositeRecorder = nil
            compositeMicCoordinator = nil
            activeRecordingURL = nil
            activeVideoRecordingStartedAt = nil
            await audioNoteRecorder?.cancel()
            obsidianSyncTask?.cancel()
            obsidianRealtimeTask?.cancel()
            meetingWatchTask?.cancel()
            readinessRefreshTask?.cancel()
            notesAutosaveTask?.cancel()
            audioTitleAutosaveTask?.cancel()
            cancelAudioInactivityMonitor()
            await obsidianRealtimeSubscriber?.stop()
            obsidianSyncTask = nil
            obsidianRealtimeTask = nil
            meetingWatchTask = nil
            readinessRefreshTask = nil
            notesAutosaveTask = nil
            audioTitleAutosaveTask = nil
            lastSyncedNotesBody = ""
            lastSyncedAudioTitle = ""
            liveNotesBody = ""
            audioTitle = ""
            audioTitleManuallyEdited = false
            isDiscardingAudioNote = false
            lastStoppedAudioRecordingForReview = nil
            obsidianSyncInFlight = false
            meetingContext = nil
            meetingPromptContext = nil
            meetingPromptSuppression = nil
            autoSuggestedAudioTitle = nil
            activeAudioRecordingSlug = nil
            activeAudioRecordingId = nil
            audioLevel = 0
            liveTranscription.reset()
            try? await authService.signOut()
            accessToken = nil
            activeRecordingKind = nil
            finalizingRecordingKind = nil
            activeAudioRecordingStartedAt = nil
            state = .signedOut
            statusMessage = "Signed out."
            lastBackendReadinessStatus = .unknown
            recorderReadiness = RecorderReadinessEvaluator.evaluate(
                RecorderReadinessInput(
                    mode: recorderReadinessMode,
                    isSignedIn: false,
                    backendStatus: .unknown,
                    permissionStatus: PermissionChecker.currentStatus(),
                    captureSources: captureSources,
                    captureSourcesLoaded: hasLoadedCaptureSources(captureSources),
                    selectedCameraDeviceID: selectedCameraDeviceID,
                    selectedMicDeviceID: selectedMicDeviceID,
                    includeMic: includeMicInAudioNote,
                    includeSystemAudio: includeSystemAudioInAudioNote,
                    systemAudioCaptureMode: systemAudioCaptureMode,
                    selectedSystemAudioDeviceID: selectedSystemAudioDeviceID,
                    allowsAppleSystemAudioCapture: Self.allowsAppleSystemAudioCapture,
                    supportsScreenCaptureKit: screenCaptureCoordinator != nil,
                    hasMainScreen: NSScreen.main != nil,
                    hasUnrescuedOrphans: OrphanedRecordingStore.shared.hasUnrescuedOrphans
                )
            )
        }
    }

    func installNativeMessagingHost() {
        guard !isInstallingNativeMessagingHost else { return }
        isInstallingNativeMessagingHost = true
        nativeMessagingStatus = "Installing Chrome bridge..."
        Task {
            do {
                let result = try await nativeMessagingInstaller.install()
                let lastLine = result.output
                    .split(separator: "\n")
                    .last
                    .map(String.init)
                isInstallingNativeMessagingHost = false
                nativeMessagingStatus = lastLine.map {
                    "Chrome bridge installed. \($0)"
                } ?? "Chrome bridge installed. Reload the extension if Chrome was already open."
                statusMessage = nativeMessagingStatus
            } catch {
                isInstallingNativeMessagingHost = false
                nativeMessagingStatus = "Chrome bridge install failed."
                statusMessage = error.localizedDescription
            }
        }
    }

    func openExtensionFolder() {
        guard let url = NativeMessagingHostInstaller.extensionDirectoryURL() else {
            statusMessage = "Could not find the extension folder in this repo checkout."
            return
        }
        NSWorkspace.shared.activateFileViewerSelecting([url])
    }

    func setMeetingDetectionEnabled(_ enabled: Bool) {
        guard meetingDetectionEnabled != enabled else { return }
        meetingDetectionEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: "loomola.meetingDetectionEnabled")
        if enabled {
            statusMessage = "Meeting detection enabled."
            if accessToken != nil {
                startMeetingWatch()
            }
        } else {
            meetingWatchTask?.cancel()
            meetingWatchTask = nil
            applyMeetingContext(nil, clearSuppressionImmediately: true)
            statusMessage = "Meeting detection disabled."
        }
    }

    func setFloatingRecordingIndicatorEnabled(_ enabled: Bool) {
        guard floatingRecordingIndicatorEnabled != enabled else { return }
        floatingRecordingIndicatorEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: "loomola.floatingRecordingIndicatorEnabled")
        statusMessage = enabled
            ? "Floating recording indicator enabled."
            : "Floating recording indicator disabled."
    }

    func applySyncedUserPreferences(_ preferences: UserPreferencesDTO) {
        meetingDetectionEnabled = preferences.meetingDetectionEnabled
        UserDefaults.standard.set(
            preferences.meetingDetectionEnabled,
            forKey: "loomola.meetingDetectionEnabled"
        )
        if preferences.meetingDetectionEnabled {
            if accessToken != nil {
                startMeetingWatch()
            }
        } else {
            meetingWatchTask?.cancel()
            meetingWatchTask = nil
            applyMeetingContext(nil, clearSuppressionImmediately: true)
        }

        floatingRecordingIndicatorEnabled = preferences.floatingRecordingIndicatorEnabled
        UserDefaults.standard.set(
            preferences.floatingRecordingIndicatorEnabled,
            forKey: "loomola.floatingRecordingIndicatorEnabled"
        )
    }

    func refreshUserPreferencesFromBackend(showStatus: Bool = false) {
        guard let backendClient else { return }
        Task { [weak self] in
            do {
                let response = try await backendClient.getUserPreferences()
                await MainActor.run {
                    self?.applySyncedUserPreferences(response.preferences)
                    if showStatus {
                        self?.statusMessage = "Preferences synced."
                    }
                }
            } catch {
                await MainActor.run {
                    if showStatus {
                        self?.statusMessage = "Preferences sync failed: \(error.localizedDescription)"
                    }
                }
            }
        }
    }

    func setCalendarAttendeesEnabled(_ enabled: Bool) {
        guard calendarAttendeesEnabled != enabled else { return }
        calendarAttendeesEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: "loomola.calendarAttendeesEnabled")
        if enabled, !CalendarAttendeeService.shared.hasAccess {
            Task { await CalendarAttendeeService.shared.requestAccess() }
        }
    }

    func setCalendarRemindersEnabled(_ enabled: Bool) {
        guard calendarRemindersEnabled != enabled else { return }
        calendarRemindersEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: CalendarReminderPreferences.enabledKey)
        if enabled, !CalendarAttendeeService.shared.hasAccess {
            Task {
                _ = await CalendarAttendeeService.shared.requestAccess()
                NotificationCenter.default.post(name: CalendarReminderPreferences.changed, object: nil)
            }
        } else {
            NotificationCenter.default.post(name: CalendarReminderPreferences.changed, object: nil)
        }
        statusMessage = enabled
            ? "Calendar reminders enabled."
            : "Calendar reminders disabled."
    }

    func setMeetingScreenshotsEnabled(_ enabled: Bool) {
        guard meetingScreenshotsEnabled != enabled else { return }
        meetingScreenshotsEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: "loomola.meetingScreenshotsEnabled")
        if enabled {
            startMeetingScreenshotsIfEnabled()
        } else {
            meetingScreenshots?.stop()
            meetingScreenshots = nil
        }
        statusMessage = enabled
            ? "Meeting screenshots enabled."
            : "Meeting screenshots disabled."
    }

    func setLiveCaptionFeedEnabled(_ enabled: Bool) {
        guard liveCaptionFeedEnabled != enabled else { return }
        liveCaptionFeedEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: "loomola.liveCaptionFeedEnabled")
        if enabled {
            startLiveCaptionFeedIfEnabled()
        } else {
            liveCaptionFeed?.stop()
            liveCaptionFeed = nil
        }
        statusMessage = enabled
            ? "Live captions for agents enabled."
            : "Live captions for agents disabled."
    }

    /// Like the screenshot loop, this ends by itself once the note stops
    /// being the active recording. The stop path sends the last lines.
    private func startLiveCaptionFeedIfEnabled() {
        liveCaptionFeed?.stop()
        liveCaptionFeed = nil
        guard liveCaptionFeedEnabled,
              liveTranscriptionEnabled,
              activeRecordingKind == .audio,
              let mediaId = activeAudioRecordingId,
              let backendClient
        else { return }
        let feed = LiveCaptionFeed(
            offsetSeconds: meetingScreenshotOffsetBase,
            segments: { [weak self] in self?.liveTranscription.segments ?? [] },
            isActive: { [weak self] in
                self?.activeAudioRecordingId == mediaId && self?.liveCaptionFeedEnabled == true
            },
            send: { lines in
                try await backendClient.appendLiveCaptionLines(mediaId: mediaId, lines: lines)
            }
        )
        liveCaptionFeed = feed
        feed.start()
    }

    /// Starts saving meeting-window screenshots to the active audio note.
    /// The loop ends by itself once that note stops being the active one, so
    /// the stop, discard and failure paths need no hook of their own.
    private func startMeetingScreenshotsIfEnabled() {
        meetingScreenshots?.stop()
        meetingScreenshots = nil
        guard meetingScreenshotsEnabled,
              activeRecordingKind == .audio,
              let mediaId = activeAudioRecordingId,
              let backendClient,
              CGPreflightScreenCaptureAccess()
        else { return }
        let capturer = MeetingScreenshotCapturer(
            clock: { [weak self] in
                await self?.meetingScreenshotClock(mediaId: mediaId) ?? .ended
            },
            upload: { shot in
                do {
                    let stored = try await backendClient.uploadNoteScreenshot(
                        mediaId: mediaId,
                        jpeg: shot.jpeg,
                        offsetMs: shot.offsetMs
                    )
                    return stored == nil ? .noSharedContent : .stored
                } catch let error as BackendClientError {
                    if case .badStatus(409, _, _) = error { return .limitReached }
                    return .failed
                } catch {
                    return .failed
                }
            }
        )
        meetingScreenshots = capturer
        capturer.start()
    }

    private func meetingScreenshotClock(mediaId: String) -> MeetingScreenshotClock {
        guard meetingScreenshotsEnabled,
              activeRecordingKind == .audio,
              activeAudioRecordingId == mediaId,
              let startedAt = activeAudioRecordingStartedAt
        else { return .ended }
        if isAudioNotePaused { return .paused }
        return .recording(
            seconds: meetingScreenshotOffsetBase
                + Date().timeIntervalSince(startedAt)
                - audioNotePausedAccumulatedSeconds
        )
    }

    func setLiveTranscriptionEnabled(_ enabled: Bool) {
        guard liveTranscriptionEnabled != enabled else { return }
        liveTranscriptionEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: "loomola.liveTranscriptionEnabled")
        if enabled, activeRecordingKind == .audio, let backendClient {
            liveTranscription.start(
                backend: backendClient,
                includeMic: includeMicInAudioNote,
                includeSystemAudio: includeSystemAudioInAudioNote,
                enabled: true
            )
        } else if !enabled {
            liveTranscription.stop()
        }
        statusMessage = enabled
            ? "Live transcription enabled."
            : "Live transcription disabled."
    }

    func startRecordingPlaceholder() {
        state = .recording
    }

    func stopRecordingPlaceholder() {
        state = .finalizing
    }

    func startAndAbortBackendHandshake() {
        guard let backendClient else { return }
        state = .uploading(progress: 0)
        statusMessage = "Creating a desktop-shaped recording row..."
        Task {
            do {
                let response = try await backendClient.startRecording(
                    StartRecordingRequest(
                        tracks: [
                            .init(kind: .composite, mimeType: "video/mp4"),
                            .init(kind: .mic, mimeType: "audio/mp4")
                        ],
                        resolution: "screen-native",
                        brandProfileId: nil
                    )
                )
                try await backendClient.abort(recordingId: response.recordingId)
                state = .signedInIdle
                statusMessage = "Backend handshake passed and test row was aborted. Slug: \(response.slug)"
            } catch {
                state = .failed(message: error.localizedDescription)
                statusMessage = "Backend handshake failed: \(error.localizedDescription)"
            }
        }
    }

    func startAndAbortAudioBackendHandshake() {
        guard let backendClient else { return }
        state = .uploading(progress: 0)
        statusMessage = "Creating an audio recording row..."
        Task {
            do {
                let response = try await backendClient.startRecording(
                    StartRecordingRequest(
                        type: .audio,
                        tracks: [
                            .init(kind: .mic, mimeType: "audio/mp4"),
                            .init(kind: .systemAudio, mimeType: "audio/mp4")
                        ],
                        resolution: "audio-only",
                        brandProfileId: nil,
                        title: "Desktop audio test",
                        meetingStartedAtLocal: ISO8601DateFormatter().string(from: Date()),
                        attendees: [],
                        sourceContextHint: "manual desktop audio backend handshake"
                    )
                )
                try await backendClient.abort(recordingId: response.recordingId)
                state = .signedInIdle
                statusMessage = "Audio backend handshake passed and test row was aborted. Slug: \(response.slug)"
            } catch {
                state = .failed(message: error.localizedDescription)
                statusMessage = "Audio backend handshake failed: \(error.localizedDescription)"
            }
        }
    }

    func refreshCaptureSources() {
        refreshCaptureSources(showStatus: true)
    }

    func checkMeetingContext() {
        meetingPromptSuppression = nil
        if !refreshChromeMeetingContext(showStatus: true) {
            refreshCaptureSources(showStatus: true)
        }
    }

    func setReadinessMode(_ mode: RecorderReadinessMode) {
        guard recorderReadinessMode != mode else { return }
        recorderReadinessMode = mode
        recorderReadiness = .checking(mode: mode)
        scheduleReadinessRefresh(checkBackend: false)
    }

    func refreshRecorderReadiness() {
        scheduleReadinessRefresh(checkBackend: true)
    }

    private func scheduleReadinessRefresh(checkBackend requestedBackendCheck: Bool) {
        let shouldCheckBackend = requestedBackendCheck ||
            (accessToken != nil && lastBackendReadinessStatus != .reachable)
        readinessRefreshTask?.cancel()
        readinessRefreshTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 150_000_000)
            guard let self, !Task.isCancelled else { return }
            _ = await self.runReadinessRefresh(
                checkBackend: shouldCheckBackend,
                forceSourceRefresh: false
            )
        }
    }

    @discardableResult
    private func runReadinessRefresh(
        mode requestedMode: RecorderReadinessMode? = nil,
        checkBackend: Bool,
        forceSourceRefresh: Bool
    ) async -> RecorderReadinessSnapshot {
        if let requestedMode {
            recorderReadinessMode = requestedMode
        }

        let mode = recorderReadinessMode
        if checkBackend {
            recorderReadiness = .checking(mode: mode)
            lastBackendReadinessStatus = .checking
        }

        var sources = captureSources
        if shouldRefreshCaptureSourcesForReadiness(mode: mode, force: forceSourceRefresh),
           let captureSourceProvider
        {
            do {
                sources = try await captureSourceProvider.snapshot()
                captureSources = sources
                if let context = ChromeMeetingSignalStore.readLatest() ?? MeetingDetector.detect(from: sources) {
                    applyMeetingContext(context)
                }
            } catch {
                recorderLog.warning("readiness source refresh failed: \(error.localizedDescription, privacy: .public)")
            }
        }

        let isSignedIn = accessToken != nil && state != .signedOut
        if checkBackend {
            if let backendClient, isSignedIn {
                lastBackendReadinessStatus = await checkBackendReadiness(backendClient)
            } else {
                // Signed out ≠ offline: the evaluator already surfaces its
                // own "Sign in needed" blocker from isSignedIn.
                lastBackendReadinessStatus = .unknown
            }
        }

        let snapshot = RecorderReadinessEvaluator.evaluate(
            RecorderReadinessInput(
                mode: mode,
                isSignedIn: isSignedIn,
                backendStatus: lastBackendReadinessStatus,
                permissionStatus: PermissionChecker.currentStatus(),
                captureSources: sources,
                captureSourcesLoaded: hasLoadedCaptureSources(sources),
                selectedCameraDeviceID: selectedCameraDeviceID,
                selectedMicDeviceID: selectedMicDeviceID,
                includeMic: includeMicInAudioNote,
                includeSystemAudio: includeSystemAudioInAudioNote,
                systemAudioCaptureMode: systemAudioCaptureMode,
                selectedSystemAudioDeviceID: selectedSystemAudioDeviceID,
                allowsAppleSystemAudioCapture: Self.allowsAppleSystemAudioCapture,
                supportsScreenCaptureKit: screenCaptureCoordinator != nil,
                hasMainScreen: NSScreen.main != nil,
                hasUnrescuedOrphans: OrphanedRecordingStore.shared.hasUnrescuedOrphans
            )
        )
        recorderReadiness = snapshot
        return snapshot
    }

    private func hardPreflight(_ mode: RecorderReadinessMode) async -> Bool {
        let snapshot = await runReadinessRefresh(
            mode: mode,
            checkBackend: true,
            forceSourceRefresh: true
        )
        guard snapshot.canStart else {
            if state != .signedOut {
                state = .signedInIdle
            }
            statusMessage = snapshot.primaryIssue?.message ?? "Loomola is not ready to record yet."
            return false
        }
        return true
    }

    private func checkBackendReadiness(_ backendClient: BackendClient) async -> BackendReadinessStatus {
        await withTaskGroup(of: BackendReadinessStatus.self) { group in
            group.addTask {
                do {
                    _ = try await backendClient.serverVersion()
                    return .reachable
                } catch {
                    return .unreachable(error.localizedDescription)
                }
            }
            group.addTask {
                try? await Task.sleep(nanoseconds: 2_500_000_000)
                return .unreachable("Connection check timed out.")
            }
            let result = await group.next() ?? .unreachable("Connection check failed.")
            group.cancelAll()
            return result
        }
    }

    private func shouldRefreshCaptureSourcesForReadiness(
        mode: RecorderReadinessMode,
        force: Bool
    ) -> Bool {
        guard force || !hasLoadedCaptureSources(captureSources) else { return false }
        switch mode {
        case .video:
            return canListCaptureSourcesWithoutPrompt()
        case .audio:
            return canListCaptureSourcesWithoutPrompt() && includeSystemAudioInAudioNote
        }
    }

    private func hasLoadedCaptureSources(_ sources: CaptureSourceSnapshot) -> Bool {
        !sources.displays.isEmpty ||
            !sources.windows.isEmpty ||
            !sources.cameras.isEmpty ||
            !sources.microphones.isEmpty
    }

    private func refreshCaptureSources(showStatus: Bool) {
        let hasChromeContext = refreshChromeMeetingContext(showStatus: false)
        guard let captureSourceProvider else {
            if showStatus && !hasChromeContext {
                statusMessage = "ScreenCaptureKit source listing requires macOS 14 or newer."
            }
            return
        }
        if showStatus {
            statusMessage = "Refreshing capture sources..."
        }
        Task {
            do {
                let snapshot = try await captureSourceProvider.snapshot()
                let context = ChromeMeetingSignalStore.readLatest() ?? MeetingDetector.detect(from: snapshot)
                let previousContext = meetingContext
                captureSources = snapshot
                applyMeetingContext(context)
                let detected = context.map { " Detected \($0.detectedApp)." } ?? ""
                if showStatus || (context != nil && context != previousContext) {
                    statusMessage = "Found \(snapshot.displays.count) display(s), \(snapshot.windows.count) window(s), \(snapshot.cameras.count) camera(s), and \(snapshot.microphones.count) mic(s).\(detected)"
                }
                scheduleReadinessRefresh(checkBackend: false)
            } catch {
                if showStatus && !hasChromeContext {
                    statusMessage = "Could not list capture sources: \(error.localizedDescription)"
                }
            }
        }
    }

    /// Returns the view model to idle after a successful upload. The
    /// FinalizingHomeView keeps the success checkmark visible for ~1.5s
    /// after state flips to .complete, then calls this so the router
    /// swaps back to IdleHomeView and the new recording shows up in
    /// the Recent strip.
    func acknowledgeUploadComplete() {
        guard case .complete = state else { return }
        finalizingRecordingKind = nil
        state = .signedInIdle
        statusMessage = "Ready to record."
    }

    func dismissMeetingPrompt() {
        suppressMeetingPrompt(for: meetingPromptContext)
        meetingPromptContext = nil
        statusMessage = "Meeting prompt dismissed. Manual audio notes still use detected context while the meeting remains visible."
    }

    func startDetectedMeetingAudioNote() {
        if let suggested = meetingPromptContext?.suggestedTitle ?? meetingContext?.suggestedTitle {
            autoSuggestedAudioTitle = suggested
        }
        suppressMeetingPrompt(for: meetingPromptContext ?? meetingContext)
        meetingPromptContext = nil
        startAudioNoteRecording()
    }

    func handleCalendarMeetingAction(_ action: RecorderCommands.CalendarMeetingAction) {
        applyMeetingContext(action.context)
        if action.intent == .startNotes {
            startDetectedMeetingAudioNote()
        }
    }

    /// Open the detected meeting — direct URL when we have one (Meet
    /// or any Chrome-extension-supplied source), or activate the host
    /// app's bundle as a fallback (Zoom, Teams, Webex desktop clients).
    /// Doesn't dismiss the prompt — the user might want to also start
    /// a note after joining.
    func joinDetectedMeeting() {
        let context = meetingPromptContext ?? meetingContext
        guard let context else { return }
        // Direct URL from detection (Chrome tab), else the calendar
        // invite's conferencing link — window-title detection (Zoom/
        // Teams desktop apps) never has a URL, and "activate the app"
        // is invisible when the app is already frontmost, which read
        // as a dead button.
        if let url = context.joinURL ?? CalendarAttendeeService.shared.joinURLForCurrentMeeting() {
            NSWorkspace.shared.open(url)
            statusMessage = "Opening meeting link…"
            return
        }
        if let bundleID = context.bundleIdentifier,
           let app = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first {
            if app.isActive {
                statusMessage = "The meeting app is already in front."
            } else {
                app.activate(options: [.activateAllWindows])
                statusMessage = "Brought the meeting forward."
            }
            return
        }
        statusMessage = "Couldn't find a meeting link — open it manually from your dock."
    }

    /// Prompt-panel variant: join, then retire the prompt so the click
    /// always has visible feedback and the panel doesn't linger looking
    /// ignored (and doesn't re-show on the next detection tick).
    func joinDetectedMeetingFromPrompt() {
        joinDetectedMeeting()
        suppressMeetingPrompt(for: meetingPromptContext)
        meetingPromptContext = nil
    }

    func startScreenPreview() {
        guard let screenCaptureCoordinator else {
            statusMessage = "ScreenCaptureKit requires macOS 14 or newer."
            return
        }
        state = .recording
        statusMessage = "Starting first-display screen stream..."
        Task {
            do {
                let display = try await screenCaptureCoordinator.startFirstDisplayCapture()
                statusMessage = "Capturing \(display.name) at \(display.width)x\(display.height)."
            } catch {
                state = .failed(message: error.localizedDescription)
                statusMessage = "Screen stream failed: \(error.localizedDescription)"
            }
        }
    }

    func stopScreenPreview() {
        guard let screenCaptureCoordinator else { return }
        Task {
            do {
                try await screenCaptureCoordinator.stop()
                state = .signedInIdle
                statusMessage = "Stopped screen stream after \(screenCaptureCoordinator.frameCount) frame(s)."
            } catch {
                state = .failed(message: error.localizedDescription)
                statusMessage = "Could not stop screen stream: \(error.localizedDescription)"
            }
        }
    }

    func startLocalRecording() {
        Task { @MainActor in
            guard await hardPreflight(.video) else { return }
            startLocalRecordingAfterReadiness()
        }
    }

    private func startLocalRecordingAfterReadiness() {
        guard #available(macOS 14.0, *) else {
            statusMessage = "ScreenCaptureKit requires macOS 14 or newer."
            return
        }
        guard screenCaptureCoordinator != nil else {
            statusMessage = "ScreenCaptureKit requires macOS 14 or newer."
            return
        }
        guard let screen = NSScreen.main else {
            statusMessage = "No active display found."
            return
        }
        guard activeRecordingKind == nil, !isStartingRecording, !videoTeardownInFlight else {
            // Defensive: ignore double-clicks or re-entry while already
            // setting up.
            return
        }

        // Composite output dimensions = screen dimensions in pixels.
        let scale = screen.backingScaleFactor
        let pixelSize = CGSize(
            width: screen.frame.width * scale,
            height: screen.frame.height * scale
        )
        let displayBounds = DisplayPixelBounds(
            appKitOriginPoints: screen.frame.origin,
            sizePoints: screen.frame.size,
            backingScaleFactor: scale
        )

        let outputURL = FileManager.default.temporaryDirectory
            .appending(path: "loom-composite-\(UUID().uuidString).mp4")
        // The composite recorder muxes mic audio into the MP4
        // inline, so we don't need a separate per-mic .m4a file
        // here. Passing nil to MicrophoneCaptureCoordinator.start
        // skips its AudioAssetWriter construction — sidesteps the
        // AVAssetWriterInput crash on macOS 26.4.1, and saves an
        // unnecessary file write.

        // Optimistic UI state BEFORE the heavyweight setup. Lets
        // SwiftUI repaint (showing "Starting..." status + disabling
        // the Start button) before we hand off to a background task.
        isStartingRecording = true
        finalizingRecordingKind = nil
        statusMessage = "Starting composite recording..."

        let micDeviceID = selectedMicDeviceID
        let camDeviceID = selectedCameraDeviceID
        let startToken = UUID()
        pendingCompositeStartToken = startToken
        activeCompositeRecordingToken = nil
        compositeStartWatchdogTask?.cancel()
        compositeStartWatchdogTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 12_000_000_000)
            self?.handleCompositeStartTimeout(
                token: startToken,
                outputURL: outputURL
            )
        }

        // Heavyweight writer setup OFF the main actor. Microphone startup
        // deliberately happens after the screen recorder is live; CoreAudio
        // can stall, and video should still start instead of pinning the UI
        // to "Starting..." forever.
        Task.detached(priority: .userInitiated) { [weak self] in
            let compositor = CompositeRecorder(
                bubbleController: BubblePositionController.shared,
                cameraCoordinator: CameraCaptureCoordinator.shared,
                displayBoundsProvider: { displayBounds }
            )
            do {
                try compositor.prepare(outputURL: outputURL, frameSize: pixelSize)
            } catch {
                await self?.failCompositeRecorderSetup(error, token: startToken)
                return
            }

            await self?.installLocalRecordingState(
                compositor: compositor,
                outputURL: outputURL,
                camDeviceID: camDeviceID,
                micDeviceID: micDeviceID,
                startToken: startToken
            )
        }
    }

    /// Main-actor tail of `startLocalRecording`. Wires callbacks,
    /// flips activeRecordingKind, and kicks the (already-async)
    /// screen capture. Split out so the off-main setup task can
    /// hop back here cleanly.
    @MainActor
    private func installLocalRecordingState(
        compositor: CompositeRecorder,
        outputURL: URL,
        camDeviceID: String?,
        micDeviceID: String?,
        startToken: UUID
    ) async {
        guard #available(macOS 14.0, *) else { return }
        guard let screenCaptureCoordinator else { return }

        // If the user discarded mid-setup, tear it back down.
        guard isStartingRecording, pendingCompositeStartToken == startToken else {
            _ = try? await compositor.finish()
            try? FileManager.default.removeItem(at: outputURL)
            return
        }

        CameraCaptureCoordinator.shared.requestPermissionAndStart(
            deviceID: camDeviceID
        )

        screenCaptureCoordinator.onScreenSampleBuffer = { [weak compositor] sampleBuffer in
            compositor?.appendScreenFrame(sampleBuffer)
        }

        compositeRecorder = compositor
        videoMicStatus = .starting
        resetVideoPauseState()
        activeVideoRecordingStartedAt = Date()
        activeRecordingURL = outputURL
        finalizingRecordingKind = nil
        activeRecordingKind = .video
        activeCompositeRecordingToken = startToken
        state = .recording
        isStartingRecording = false
        pendingCompositeStartToken = nil
        compositeStartWatchdogTask?.cancel()
        compositeStartWatchdogTask = nil

        do {
            let display = try await screenCaptureCoordinator.startFirstDisplayCapture()
            statusMessage = "Recording \(display.name) (composite with bubble)."
            startCompositeMicAsync(
                deviceID: micDeviceID,
                compositor: compositor,
                token: startToken
            )
        } catch {
            screenCaptureCoordinator.onScreenSampleBuffer = nil
            compositeRecorder = nil
            compositeMicCoordinator = nil
            activeVideoRecordingStartedAt = nil
            activeRecordingKind = nil
            finalizingRecordingKind = nil
            activeCompositeRecordingToken = nil
            activeRecordingURL = nil
            state = .failed(message: error.localizedDescription)
            statusMessage = "Composite recording failed: \(error.localizedDescription)"
        }
    }

    private func failCompositeRecorderSetup(_ error: Error, token: UUID) {
        guard pendingCompositeStartToken == token else { return }
        pendingCompositeStartToken = nil
        activeCompositeRecordingToken = nil
        compositeStartWatchdogTask?.cancel()
        compositeStartWatchdogTask = nil
        isStartingRecording = false
        finalizingRecordingKind = nil
        state = .failed(message: error.localizedDescription)
        statusMessage = "Composite recorder setup failed: \(error.localizedDescription)"
    }

    private func handleCompositeStartTimeout(token: UUID, outputURL: URL) {
        guard pendingCompositeStartToken == token, isStartingRecording else { return }
        pendingCompositeStartToken = nil
        activeCompositeRecordingToken = nil
        isStartingRecording = false
        finalizingRecordingKind = nil
        state = .failed(message: "Video recorder took too long to start.")
        statusMessage = "Video recorder took too long to start. Try again, or check Screen Recording and Microphone permissions."
        try? FileManager.default.removeItem(at: outputURL)
    }

    private func startCompositeMicAsync(
        deviceID: String?,
        compositor: CompositeRecorder,
        token: UUID
    ) {
        pendingCompositeMicTask?.cancel()
        videoMicStatus = .starting
        videoMicLastSoundAt = nil
        monitorVideoMic(compositor: compositor, token: token)
        let micCoordinator = MicrophoneCaptureCoordinator()
        micCoordinator.onSampleBuffer = { [weak compositor] sampleBuffer in
            compositor?.appendMicSample(sampleBuffer)
        }
        micCoordinator.onLevel = { [weak self] level in
            Task { @MainActor in
                if level >= VideoMicStatus.soundThreshold {
                    self?.videoMicLastSoundAt = Date()
                }
                self?.recordAudioLevel(level)
            }
        }
        pendingCompositeMicTask = Task { [weak self, micCoordinator] in
            do {
                try await micCoordinator.startWithTimeout(
                    deviceID: deviceID,
                    outputURL: nil,
                    voiceProcessingEnabled: false
                )
            } catch {
                recorderLog.error("video mic start failed: \(error.localizedDescription, privacy: .public)")
                self?.markVideoMicFailed(token: token)
                self?.clearPendingCompositeMicTask(token: token)
                return
            }
            recorderLog.notice("video mic started device=\(deviceID ?? "system default", privacy: .public)")

            if Task.isCancelled {
                self?.stopLateCompositeMicCoordinator(micCoordinator)
                return
            }
            self?.installCompositeMicCoordinator(micCoordinator, token: token)
        }
    }

    private func installCompositeMicCoordinator(
        _ micCoordinator: MicrophoneCaptureCoordinator,
        token: UUID
    ) {
        guard activeCompositeRecordingToken == token,
              activeRecordingKind == .video
        else {
            stopLateCompositeMicCoordinator(micCoordinator)
            return
        }
        compositeMicCoordinator = micCoordinator
        pendingCompositeMicTask = nil
    }

    private func markVideoMicFailed(token: UUID) {
        guard activeCompositeRecordingToken == token else { return }
        videoMicStatus = .noMic
    }

    /// Once a second while a video records, decide what the HUD says
    /// about audio. The truth is the composite file: if no mic buffers
    /// were written in the last few seconds the video is silent, even
    /// if the mic itself looks fine. Ends on its own when the recording
    /// it was started for is no longer the active one.
    private func monitorVideoMic(compositor: CompositeRecorder, token: UUID) {
        videoMicMonitorTask?.cancel()
        videoMicMonitorTask = Task { [weak self, weak compositor] in
            let startedAt = Date()
            var lastCount = 0
            var lastWriteAt: Date?
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard let self, let compositor,
                      self.activeCompositeRecordingToken == token
                else { return }
                // Nothing is written while paused; judge the mic again
                // from the moment recording resumes.
                if self.isVideoPaused { continue }
                let now = Date()
                let count = compositor.writtenAudioSampleCount
                if count > lastCount {
                    lastCount = count
                    lastWriteAt = now
                }
                var lastSoundAt = self.videoMicLastSoundAt
                if let resumedAt = self.videoMicResumedAt {
                    if let written = lastWriteAt, written < resumedAt { lastWriteAt = resumedAt }
                    if lastSoundAt.map({ $0 < resumedAt }) ?? true { lastSoundAt = resumedAt }
                }
                let next = VideoMicStatus.evaluate(
                    current: self.videoMicStatus,
                    now: now,
                    // A pause before the mic's first buffer restarts its grace.
                    startedAt: max(startedAt, self.videoMicResumedAt ?? startedAt),
                    lastWriteAt: lastWriteAt,
                    lastSoundAt: lastSoundAt
                )
                if next != self.videoMicStatus {
                    recorderLog.notice("video mic status \(String(describing: next), privacy: .public) written=\(count, privacy: .public)")
                    self.videoMicStatus = next
                }
            }
        }
    }

    private func clearPendingCompositeMicTask(token: UUID) {
        guard activeCompositeRecordingToken == token else { return }
        pendingCompositeMicTask = nil
    }

    private func stopLateCompositeMicCoordinator(
        _ micCoordinator: MicrophoneCaptureCoordinator
    ) {
        Task {
            _ = try? await micCoordinator.stop()
        }
    }

    func stopLocalRecordingAndUpload() {
        guard #available(macOS 14.0, *) else { return }
        guard let screenCaptureCoordinator,
              let backendClient,
              let compositor = compositeRecorder as? CompositeRecorder
        else { return }
        let micCoordinator = compositeMicCoordinator
        // Shift the start forward by the paused time so every duration
        // computed from it below matches what was actually recorded.
        let startedAt = (activeVideoRecordingStartedAt ?? Date())
            .addingTimeInterval(videoPausedSeconds(now: Date()))
        resetVideoPauseState()
        let audioSamples = compositor.writtenAudioSampleCount
        if audioSamples == 0 {
            recorderLog.error("video stop: no microphone audio was written to this recording")
        } else {
            recorderLog.notice("video stop: audio buffers written=\(audioSamples, privacy: .public)")
        }
        compositeStartWatchdogTask?.cancel()
        pendingCompositeMicTask?.cancel()
        compositeStartWatchdogTask = nil
        pendingCompositeMicTask = nil
        pendingCompositeStartToken = nil
        activeCompositeRecordingToken = nil
        isStartingRecording = false
        compositeRecorder = nil
        compositeMicCoordinator = nil
        activeVideoRecordingStartedAt = nil

        // Clear activeRecordingKind IMMEDIATELY (instead of after the
        // upload completes) so the router can swap RecordingHomeView
        // out for the FinalizingHomeView right away. Without this,
        // the user sees no feedback after clicking Stop & upload —
        // the timer goes to 00:00 but the surface stays the same,
        // and they re-click thinking the first click missed.
        finalizingRecordingKind = .video
        activeRecordingKind = nil
        state = .finalizing
        statusMessage = "Finalizing composite recording..."

        Task {
            // Hoisted so the catch block can rescue a finalized MP4 into
            // the orphan store (and reference the server row, if one was
            // created) after any downstream failure.
            var finalizedURL: URL?
            var startedRecordingId: String?
            var startedSlug: String?
            do {
                // Stop screen capture first so no more frames arrive.
                try? await screenCaptureCoordinator.stop()
                screenCaptureCoordinator.onScreenSampleBuffer = nil

                // Stop mic — fire-and-forget the file (compositor has
                // the audio inline already).
                _ = try? await micCoordinator?.stop()

                // Finalize composite MP4.
                let outputURL = try await compositor.finish()
                finalizedURL = outputURL
                let durationSeconds = max(Date().timeIntervalSince(startedAt), 1)
                let outputBytes = Self.fileSize(outputURL)
                recorderLog.notice(
                    "video upload: finalized composite bytes=\(outputBytes, privacy: .public) duration=\(durationSeconds, privacy: .public) path=\(outputURL.path, privacy: .public)"
                )

                state = .uploading(progress: 0.1)
                statusMessage = "Creating upload row..."
                let start = try await backendClient.startRecording(
                    StartRecordingRequest(
                        tracks: [.init(kind: .composite, mimeType: "video/mp4")],
                        resolution: "screen-native",
                        brandProfileId: nil
                    )
                )
                recorderLog.notice(
                    "video upload: backend row created id=\(start.recordingId, privacy: .public) slug=\(start.slug, privacy: .public)"
                )
                startedRecordingId = start.recordingId
                startedSlug = start.slug
                let uploader = MultipartUploadCoordinator(backend: backendClient)
                statusMessage = "Uploading video..."
                let parts = try await uploader.uploadFile(
                    url: outputURL,
                    recordingId: start.recordingId,
                    track: .composite
                ) { [weak self] progress in
                    await MainActor.run {
                        guard let self else { return }
                        let uploadProgress = 0.1 + (progress.fraction * 0.78)
                        self.state = .uploading(progress: min(uploadProgress, 0.88))
                        self.statusMessage = "Uploading video part \(progress.completedParts) of \(progress.totalParts)..."
                    }
                }
                recorderLog.notice(
                    "video upload: uploaded composite parts=\(parts.count, privacy: .public) recording=\(start.recordingId, privacy: .public)"
                )
                state = .uploading(progress: 0.9)
                statusMessage = "Processing recording..."
                let complete = try await backendClient.complete(
                    recordingId: start.recordingId,
                    request: CompleteRecordingRequest(
                        tracks: [.composite: parts],
                        durationSeconds: durationSeconds
                    )
                )
                recorderLog.notice(
                    "video upload: complete accepted slug=\(complete.slug, privacy: .public)"
                )
                state = .complete(slug: complete.slug)
                statusMessage = "Uploaded. Transcription will finish in the background."
                // Refresh the Recent strip so the freshly-uploaded
                // recording appears immediately instead of waiting
                // for the 60-second polling tick.
                _recentService?.refresh()
            } catch {
                recorderLog.error("video upload: failed \(error.localizedDescription, privacy: .public)")
                // Rescue the finalized MP4 into the durable orphan store —
                // it lives in a temp dir the OS can purge, and until Stage
                // 12.5 a failed video upload was simply gone (audio had
                // Recovery since Stage 9; video did not).
                var recoveryHint = error.localizedDescription
                if let finalizedURL {
                    do {
                        try OrphanedRecordingStore.shared.captureVideo(
                            compositeURL: finalizedURL,
                            startedAt: startedAt,
                            durationSeconds: max(Date().timeIntervalSince(startedAt), 1),
                            originalRecordingId: startedRecordingId,
                            originalSlug: startedSlug,
                            lastError: error.localizedDescription
                        )
                        recoveryHint += " Recording saved locally — open Settings → Recovery to retry."
                    } catch {
                        recorderLog.error("video orphan capture failed: \(error.localizedDescription, privacy: .public)")
                    }
                }
                state = .failed(message: recoveryHint)
                statusMessage = "Composite upload failed: \(recoveryHint)"
            }
        }
    }

    /// Discard the active composite recording without uploading. Stops
    /// capture, finalizes the writer (so resources release cleanly),
    /// and best-effort deletes the temp file.
    @discardableResult
    func cancelLocalRecording() -> Task<Void, Never>? {
        guard #available(macOS 14.0, *) else { return nil }
        resetVideoPauseState()
        if isStartingRecording {
            compositeStartWatchdogTask?.cancel()
            pendingCompositeMicTask?.cancel()
            compositeStartWatchdogTask = nil
            pendingCompositeMicTask = nil
            pendingCompositeStartToken = nil
            activeCompositeRecordingToken = nil
            isStartingRecording = false
            finalizingRecordingKind = nil
            state = .signedInIdle
            statusMessage = "Recording start cancelled."
            return nil
        }
        guard let screenCaptureCoordinator,
              let compositor = compositeRecorder as? CompositeRecorder
        else { return nil }
        let micCoordinator = compositeMicCoordinator
        let outputURL = activeRecordingURL
        compositeStartWatchdogTask?.cancel()
        pendingCompositeMicTask?.cancel()
        compositeStartWatchdogTask = nil
        pendingCompositeMicTask = nil
        pendingCompositeStartToken = nil
        activeCompositeRecordingToken = nil
        isStartingRecording = false
        compositeRecorder = nil
        compositeMicCoordinator = nil
        activeVideoRecordingStartedAt = nil
        finalizingRecordingKind = nil
        activeRecordingKind = nil
        activeRecordingURL = nil
        state = .signedInIdle
        statusMessage = "Recording discarded."
        // Clear the frame callback now, not after stop(): a new take
        // started during the await installs its own, which a late
        // clear would wipe. Starts wait for this teardown to finish.
        screenCaptureCoordinator.onScreenSampleBuffer = nil
        videoTeardownInFlight = true
        return Task { @MainActor [weak self] in
            defer { self?.videoTeardownInFlight = false }
            try? await screenCaptureCoordinator.stop()
            _ = try? await micCoordinator?.stop()
            _ = try? await compositor.finish()
            if let outputURL {
                try? FileManager.default.removeItem(at: outputURL)
            }
        }
    }

    func pauseVideoRecording() {
        guard #available(macOS 14.0, *),
              activeRecordingKind == .video, !isVideoPaused,
              let compositor = compositeRecorder as? CompositeRecorder
        else { return }
        compositor.pause()
        isVideoPaused = true
        videoPausedSince = Date()
        recorderLog.notice("video paused")
    }

    func resumeVideoRecording() {
        guard #available(macOS 14.0, *),
              activeRecordingKind == .video, isVideoPaused,
              let compositor = compositeRecorder as? CompositeRecorder
        else { return }
        let now = Date()
        compositor.resume()
        if let since = videoPausedSince {
            videoPausedAccumulatedSeconds += now.timeIntervalSince(since)
        }
        videoPausedSince = nil
        isVideoPaused = false
        videoMicResumedAt = now
        recorderLog.notice("video resumed paused_total=\(self.videoPausedAccumulatedSeconds, privacy: .public)")
    }

    /// Throw this take away and start a new one with the same sources.
    func restartVideoRecording() {
        guard activeRecordingKind == .video else { return }
        recorderLog.notice("video restart requested")
        let cleanup = cancelLocalRecording()
        Task { @MainActor [weak self] in
            await cleanup?.value
            self?.startLocalRecording()
        }
    }

    /// Paused time so far, including a pause still in progress.
    func videoPausedSeconds(now: Date) -> TimeInterval {
        videoPausedAccumulatedSeconds + (videoPausedSince.map { now.timeIntervalSince($0) } ?? 0)
    }

    private func resetVideoPauseState() {
        isVideoPaused = false
        videoPausedSince = nil
        videoPausedAccumulatedSeconds = 0
        videoMicResumedAt = nil
    }

    func startAudioNoteRecording(event: CalendarEventCandidate? = nil) {
        Task { @MainActor in
            guard await hardPreflight(.audio) else { return }
            startAudioNoteRecordingAfterReadiness(event: event)
        }
    }

    /// Resume after Stop: record another segment onto a saved audio note.
    /// `title` and `body` are the workspace's current copies, so the live
    /// editor opens on the note as it is and autosave never blanks it.
    /// The server re-transcribes the whole note when this segment stops.
    func resumeSavedAudioNote(_ recording: RecentRecording, title: String, body: String) {
        guard recording.kind == .audio else { return }
        Task { @MainActor in
            guard await hardPreflight(.audio) else { return }
            startAudioNoteRecordingAfterReadiness(
                resume: AudioNoteResumeSeed(
                    target: AudioNoteResumeTarget(mediaId: recording.id, slug: recording.slug),
                    recording: recording,
                    title: title,
                    body: body
                )
            )
        }
    }

    private struct AudioNoteResumeSeed {
        let target: AudioNoteResumeTarget
        let recording: RecentRecording
        let title: String
        let body: String
    }

    private func startAudioNoteRecordingAfterReadiness(resume: AudioNoteResumeSeed? = nil, event: CalendarEventCandidate? = nil) {
        recorderLog.notice("startAudioNoteRecording — entered (isStartingRecording=\(self.isStartingRecording, privacy: .public), activeRecordingKind=\(String(describing: self.activeRecordingKind), privacy: .public), resume=\(resume?.target.mediaId ?? "none", privacy: .public))")
        guard !isStartingRecording else {
            recorderLog.error("startAudioNoteRecording — blocked: isStartingRecording=true")
            statusMessage = "Another recording is still starting. Wait a moment, then try again."
            return
        }
        guard let audioNoteRecorder else {
            recorderLog.error("startAudioNoteRecording — blocked: audioNoteRecorder is nil")
            return
        }
        prepareForFreshAudioNote()
        if let resume {
            resumingSavedNote = resume.target
            resumingSavedNoteRecording = resume.recording
            audioTitle = resume.title
            audioTitleManuallyEdited = !resume.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            liveNotesBody = resume.body
        }
        // SCStream + backend.startRecording can take 3-4 seconds.
        // Flip isStartingRecording so the button shows "Starting…"
        // and disables — without this the click looked dead.
        isStartingRecording = true
        finalizingRecordingKind = nil
        state = .preparingPermissions
        statusMessage = "Starting audio note..."
        let trimmedTitle = audioTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        let title: String?
        if trimmedTitle.isEmpty || trimmedTitle == autoSuggestedAudioTitle {
            title = nil
        } else {
            title = trimmedTitle
        }
        let includeMic = includeMicInAudioNote
        var includeSystemAudio = includeSystemAudioInAudioNote
        let meetingContext = meetingContext
        let microphoneDeviceID = selectedMicDeviceID
        let systemAudioCaptureMode = systemAudioCaptureMode
        let systemAudioDeviceID = selectedSystemAudioDeviceID
        // Starting manually counts as handling the currently detected call.
        // Otherwise the prompt returns as soon as recording stops while the
        // same Zoom window is still visible.
        suppressMeetingPrompt(for: meetingPromptContext ?? meetingContext)
        meetingPromptContext = nil
        if includeSystemAudio &&
            systemAudioCaptureMode == .screenCaptureKit &&
            !Self.allowsAppleSystemAudioCapture
        {
            if includeMic {
                recorderLog.error("startAudioNoteRecording — Apple system audio blocked; falling back to mic-only")
                includeSystemAudio = false
                statusMessage = "Recording with mic only to keep call audio stable. Use the default System audio mode for call audio."
            } else {
                recorderLog.error("startAudioNoteRecording — blocked: Apple system audio disabled and mic is off")
                state = .signedInIdle
                statusMessage = "Turn on Mic or use the default System audio mode before starting."
                isStartingRecording = false
                return
            }
        }
        if includeSystemAudio && systemAudioCaptureMode == .audioDevice && systemAudioDeviceID == nil {
            recorderLog.error("startAudioNoteRecording — blocked: system audio device required")
            state = .signedInIdle
            statusMessage = "Choose a system audio device in Settings before starting."
            isStartingRecording = false
            return
        }
        recorderLog.notice("startAudioNoteRecording — Task launching (mic=\(includeMic, privacy: .public), sys=\(includeSystemAudio, privacy: .public), sysMode=\(systemAudioCaptureMode.rawValue, privacy: .public))")
        Task {
            do {
                try await refreshStoredSessionBeforeRecordingStart()
                if let backendClient {
                    liveTranscription.start(
                        backend: backendClient,
                        includeMic: includeMic,
                        includeSystemAudio: includeSystemAudio,
                        enabled: liveTranscriptionEnabled
                    )
                }
                let session = try await startAudioNoteSessionWithRetry(
                    recorder: audioNoteRecorder,
                    title: title,
                    includeMic: includeMic,
                    includeSystemAudio: includeSystemAudio,
                    meetingContext: meetingContext,
                    microphoneDeviceID: microphoneDeviceID,
                    systemAudioCaptureMode: systemAudioCaptureMode,
                    systemAudioDeviceID: systemAudioDeviceID,
                    resuming: resume?.target
                )
                recorderLog.notice("startAudioNoteRecording — succeeded (backendId=\(session.backendRecordingId ?? "nil", privacy: .public), slug=\(session.backendSlug ?? "nil", privacy: .public), tracks=\(session.tracks.count, privacy: .public))")
                let recordingStartedAt = audioNoteRecorder.captureStartedAt
                finalizingRecordingKind = nil
                activeRecordingKind = .audio
                activeAudioRecordingStartedAt = recordingStartedAt
                activeAudioRecordingSlug = session.backendSlug
                activeAgenda = nil
                activeAudioRecordingId = session.backendRecordingId
                if let resume {
                    lastSyncedAudioTitle = resume.title
                    audioTitleManuallyEdited = !resume.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    liveNotesBody = resume.body
                } else {
                    lastSyncedAudioTitle = title ?? ""
                    audioTitleManuallyEdited = title != nil
                    liveNotesBody = ""
                }
                isAudioNotePaused = false
                audioNotePausedAt = nil
                audioNotePausedAccumulatedSeconds = 0
                startNotesAutosave(initialSyncedBody: resume?.body ?? "")
                audioLevel = 0
                state = .recording
                statusMessage = "Recording audio note with \(session.tracks.count) track(s)."
                startAudioInactivityMonitor()
                isStartingRecording = false
                meetingScreenshotOffsetBase = resume?.recording.durationSeconds ?? 0
                startMeetingScreenshotsIfEnabled()
                startLiveCaptionFeedIfEnabled()
                if resume == nil {
                    attachCalendarAttendees(recordingId: session.backendRecordingId, selected: event)
                    if let event, let id = session.backendRecordingId, let backendClient {
                        Task {
                            do {
                                let result = try await backendClient.attachAgenda(AgendaRequest(event: event, mediaId: id))
                                if activeAudioRecordingId == id { activeAgenda = result.agenda }
                            } catch {
                                if activeAudioRecordingId == id { statusMessage = "Recording started, but the agenda could not be linked." }
                            }
                        }
                    }
                }
            } catch {
                liveTranscription.stop()
                cancelAudioInactivityMonitor()
                recorderLog.error("startAudioNoteRecording — FAILED: \(error.localizedDescription, privacy: .public) (\(String(describing: error), privacy: .public))")
                resumingSavedNote = nil
                resumingSavedNoteRecording = nil
                activeRecordingKind = nil
                finalizingRecordingKind = nil
                activeAudioRecordingStartedAt = nil
                if Self.isAuthRefreshFailure(error) {
                    state = .signedOut
                    statusMessage = "Session expired. Sign in again before recording."
                } else {
                    state = .failed(message: error.localizedDescription)
                    statusMessage = "Audio note failed to start: \(error.localizedDescription)"
                }
                isStartingRecording = false
            }
        }
    }

    /// A new recording is a new draft boundary. Clear every user-visible
    /// field and pending autosave before starting so a previous note cannot
    /// survive a reused SwiftUI view or a failed/aborted upload path.
    private func prepareForFreshAudioNote() {
        notesAutosaveTask?.cancel()
        notesAutosaveTask = nil
        audioTitleAutosaveTask?.cancel()
        audioTitleAutosaveTask = nil
        lastSyncedNotesBody = ""
        lastSyncedAudioTitle = ""
        liveNotesBody = ""
        audioTitle = ""
        audioTitleManuallyEdited = false
        activeAudioRecordingStartedAt = nil
        activeAudioRecordingSlug = nil
        activeAudioRecordingId = nil
        lastStoppedAudioRecordingForReview = nil
        isDiscardingAudioNote = false
        resumingSavedNote = nil
        resumingSavedNoteRecording = nil
        liveTranscription.reset()
    }

    private func startAudioNoteSessionWithRetry(
        recorder: AudioNoteRecorder,
        title: String?,
        includeMic: Bool,
        includeSystemAudio: Bool,
        meetingContext: MeetingContext?,
        microphoneDeviceID: String?,
        systemAudioCaptureMode: SystemAudioCaptureMode,
        systemAudioDeviceID: String?,
        resuming: AudioNoteResumeTarget? = nil
    ) async throws -> AudioRecordingSession {
        let maxAttempts = 3
        var lastError: Error?
        for attempt in 1...maxAttempts {
            do {
                recorderLog.notice("startAudioNoteRecording — calling audioNoteRecorder.start attempt=\(attempt, privacy: .public)")
                return try await recorder.start(
                    title: title,
                    includeMic: includeMic,
                    includeSystemAudio: includeSystemAudio,
                    meetingContext: meetingContext,
                    microphoneDeviceID: microphoneDeviceID,
                    systemAudioCaptureMode: systemAudioCaptureMode,
                    systemAudioDeviceID: systemAudioDeviceID,
                    resuming: resuming
                )
            } catch {
                lastError = error
                guard Self.isTransientStartError(error), attempt < maxAttempts else {
                    throw error
                }
                let nextAttempt = attempt + 1
                recorderLog.warning(
                    "startAudioNoteRecording — transient start failure, retrying attempt=\(nextAttempt, privacy: .public)/\(maxAttempts, privacy: .public): \(error.localizedDescription, privacy: .public)"
                )
                statusMessage = "Loomola is temporarily unavailable. Retrying audio note start \(nextAttempt) of \(maxAttempts)..."
                try await Task.sleep(nanoseconds: UInt64(nextAttempt) * 1_000_000_000)
            }
        }
        throw lastError ?? AudioNoteStartRetryError.exhaustedWithoutError
    }

    /// Pause the active audio-note capture. The mic + system-audio
    /// engines stay running; their tap callbacks discard buffers while
    /// `paused == true`. The on-disk audio file naturally elides the
    /// gap. Resume is instant — no device re-acquisition.
    ///
    /// Safe to call only when an audio note recording is active and
    /// not already paused. UI gates this; defensive no-op otherwise.
    func pauseAudioNoteRecording() {
        guard let audioNoteRecorder,
              activeRecordingKind == .audio,
              !isAudioNotePaused
        else { return }
        audioNoteRecorder.pause()
        liveTranscription.pause()
        isAudioNotePaused = true
        audioNotePausedAt = Date()
    }

    /// Resume after a previous pauseAudioNoteRecording(). Recomputes
    /// total paused-time so the displayed timer + uploaded
    /// durationSeconds match the actual recorded audio duration.
    func resumeAudioNoteRecording() {
        guard let audioNoteRecorder,
              activeRecordingKind == .audio,
              isAudioNotePaused,
              let pausedAt = audioNotePausedAt
        else { return }
        audioNoteRecorder.resume()
        liveTranscription.resume()
        audioNotePausedAccumulatedSeconds += Date().timeIntervalSince(pausedAt)
        if audioInactivityHasSeenMeaningfulAudio {
            lastMeaningfulAudioAt = Date()
        }
        lastAudioBufferAt = Date()
        audioBufferActivityHasStarted = true
        audioNotePausedAt = nil
        isAudioNotePaused = false
    }

    func stopAudioNoteRecordingAndUpload() {
        guard let audioNoteRecorder else { return }
        cancelAudioInactivityMonitor()
        let captureDuration = audioNoteRecorder.freezeCapture()
        // Match the video Stop & upload pattern: clear
        // activeRecordingKind immediately so the router swaps to
        // FinalizingHomeView right away. Without this the audio
        // recording surface would stay up while the upload runs in
        // the background and the user might re-click thinking
        // nothing happened.
        notesAutosaveTask?.cancel()
        notesAutosaveTask = nil
        audioTitleAutosaveTask?.cancel()
        audioTitleAutosaveTask = nil
        let pendingMediaId = activeAudioRecordingId
        let pendingSlug = activeAudioRecordingSlug
        let pendingTitle = audioTitle
        let pendingBody = liveNotesBody
        // A resumed segment's live snapshot covers only that segment; the
        // server drops the old transcript and re-runs the batch pass over
        // the joined audio when this upload completes, so don't publish it.
        let isResumedSegment = resumingSavedNote != nil
        resumingSavedNote = nil
        resumingSavedNoteRecording = nil
        if let pendingMediaId, let pendingSlug {
            let title = pendingTitle.trimmingCharacters(in: .whitespacesAndNewlines)
            lastStoppedAudioRecordingForReview = RecentRecording(
                id: pendingMediaId,
                slug: pendingSlug,
                title: title.isEmpty ? "New note" : title,
                kind: .audio,
                createdAt: activeAudioRecordingStartedAt ?? Date(),
                durationSeconds: nil,
                status: "uploading",
                transcriptReady: liveTranscription.hasTranscriptText,
                thumbnailURL: nil,
                folderId: nil,
                folderName: nil
            )
        }
        finalizingRecordingKind = .audio
        activeRecordingKind = nil
        activeAudioRecordingStartedAt = nil
        activeAudioRecordingSlug = nil
        isAudioNotePaused = false
        audioNotePausedAt = nil
        audioNotePausedAccumulatedSeconds = 0
        // Keep activeAudioRecordingId until after the final flush.
        audioLevel = 0
        state = .finalizing
        statusMessage = "Finalizing audio note..."
        Task { [audioNoteRecorder] in
            // Snapshot the session BEFORE attempting the upload so
            // that on failure we still have a reference to the local
            // files (the recorder retains session through a thrown
            // stopAndUpload — it only clears on success).
            let preSnapshot = audioNoteRecorder.currentSessionSnapshot
            var finalTranscriptSnapshot: LiveTranscriptSnapshot?
            do {
                // Final notes flush BEFORE upload completes so the
                // server-side regen (Phase E) sees the user's full
                // typed content. Best-effort — failure here doesn't
                // abort the upload.
                if let mediaId = pendingMediaId, !pendingBody.isEmpty {
                    try? await backendClient?.putNoteBody(
                        mediaId: mediaId,
                        body: pendingBody
                    )
                }
                if let mediaId = pendingMediaId {
                    _ = await persistAudioTitle(mediaId: mediaId, title: pendingTitle)
                    let transcriptSnapshot = await liveTranscription.finishAndSnapshot()
                    await liveCaptionFeed?.flush(final: true)
                    liveCaptionFeed?.stop()
                    liveCaptionFeed = nil
                    finalTranscriptSnapshot = transcriptSnapshot
                    if !isResumedSegment,
                       !transcriptSnapshot.fullText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        try? await backendClient?.persistLiveTranscript(
                            mediaId: mediaId,
                            snapshot: transcriptSnapshot
                        )
                    }
                }
                state = .uploading(progress: 0.2)
                statusMessage = "Uploading audio note..."
                let complete = try await audioNoteRecorder.stopAndUpload()
                activeAudioRecordingId = nil
                liveNotesBody = ""
                // The title belongs to the note that just finished — the
                // workspace's review mode reads its own server-fetched copy,
                // and leaving it here made the NEXT note inherit it.
                audioTitle = ""
                audioTitleManuallyEdited = false
                lastSyncedAudioTitle = ""
                autoSuggestedAudioTitle = nil
                state = .complete(slug: complete.slug)
                statusMessage = "Uploaded audio note. Slug: \(complete.slug)"
                _recentService?.refresh()
            } catch {
                // The upload failed (network, brownout, server error).
                // The recorder kept session.directory intact and left
                // the local files on disk in /var/folders. Copy them
                // somewhere durable BEFORE telling the user, so the
                // recovery offer in `state.failed` is real.
                let snapshot = audioNoteRecorder.currentSessionSnapshot ?? preSnapshot
                var captured: OrphanedRecording?
                if let snapshot {
                    if finalTranscriptSnapshot == nil {
                        finalTranscriptSnapshot = await liveTranscription.finishAndSnapshot()
                    }
                    let duration = max(captureDuration, 1)
                    do {
                        captured = try OrphanedRecordingStore.shared.capture(
                            from: snapshot,
                            durationSeconds: duration,
                            lastError: error.localizedDescription,
                            liveTranscriptSnapshot: finalTranscriptSnapshot
                        )
                        // Detach the in-memory session — the orphan
                        // store owns the durable copy now.
                        audioNoteRecorder.detachSessionAfterOrphanSave()
                    } catch {
                        // Capture itself failed (very unusual — no
                        // disk space?). Surface but don't stomp the
                        // original upload error.
                        recorderLog.error("orphan capture failed: \(error.localizedDescription, privacy: .public)")
                    }
                }
                let recoveryHint = captured == nil
                    ? error.localizedDescription
                    : "\(error.localizedDescription) Recording saved locally — open Settings → Recovery to retry."
                // Title is preserved in the orphan metadata; don't let it
                // leak into the next recording.
                audioTitle = ""
                audioTitleManuallyEdited = false
                lastSyncedAudioTitle = ""
                autoSuggestedAudioTitle = nil
                state = .failed(message: recoveryHint)
                statusMessage = "Audio note upload failed: \(recoveryHint)"
            }
        }
    }

    func clearLastStoppedAudioRecordingForReview() {
        lastStoppedAudioRecordingForReview = nil
    }

    // MARK: - Live notes autosave

    func setAudioTitle(_ title: String) {
        audioTitle = title
        audioTitleManuallyEdited = isUserOwnedAudioTitle(title)
        scheduleAudioTitleAutosave()
    }

    private func isUserOwnedAudioTitle(_ title: String) -> Bool {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed != autoSuggestedAudioTitle
    }

    private func scheduleAudioTitleAutosave() {
        audioTitleAutosaveTask?.cancel()
        guard activeRecordingKind == .audio, activeAudioRecordingId != nil else {
            return
        }
        audioTitleAutosaveTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 800_000_000)
            guard !Task.isCancelled else { return }
            _ = await self?.flushActiveAudioTitle()
        }
    }

    @discardableResult
    private func flushActiveAudioTitle() async -> Bool {
        guard let mediaId = activeAudioRecordingId else { return false }
        return await persistAudioTitle(mediaId: mediaId, title: audioTitle)
    }

    @discardableResult
    private func persistAudioTitle(mediaId: String, title: String) async -> Bool {
        guard let backendClient else { return false }
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != autoSuggestedAudioTitle else { return false }
        guard trimmed != lastSyncedAudioTitle else { return true }

        do {
            try await backendClient.updateRecordingTitle(
                recordingId: mediaId,
                title: trimmed
            )
            lastSyncedAudioTitle = trimmed
            recorderLog.notice("audio title synced for \(mediaId, privacy: .public)")
            _recentService?.refresh()
            return true
        } catch {
            recorderLog.error("audio title sync failed for \(mediaId, privacy: .public): \(error.localizedDescription, privacy: .public)")
            statusMessage = "Couldn't save title yet. Loomola will retry when the note finishes."
            return false
        }
    }

    /// Background task that watches `liveNotesBody` for changes and
    /// debounces a PUT /api/notes/<mediaId> for the active recording.
    /// Lives only while an audio note is recording. Cancelled on
    /// stop / cancel / signOut.
    private var notesAutosaveTask: Task<Void, Never>?
    /// Last body successfully synced to the server. Avoids
    /// re-PUTting identical content on every debounce tick.
    private var lastSyncedNotesBody: String = ""

    private func startNotesAutosave(initialSyncedBody: String = "") {
        notesAutosaveTask?.cancel()
        lastSyncedNotesBody = initialSyncedBody
        notesAutosaveTask = Task { [weak self] in
            // 2-second idle window: every time liveNotesBody
            // changes, restart the wait. After 2s of no edits, push
            // to the backend. The Combine-style "debounce" operator
            // would be cleaner but we don't import Combine here.
            var lastSeen: String = ""
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000) // 1s tick
                guard let self else { return }
                let current = self.liveNotesBody
                if current == lastSeen, current != self.lastSyncedNotesBody {
                    // Two consecutive ticks (~2s) of no change AND
                    // not yet synced → push to backend.
                    await self.flushLiveNotes()
                }
                lastSeen = current
            }
        }
    }

    @discardableResult
    private func flushLiveNotes() async -> Bool {
        guard let backendClient,
              let mediaId = activeAudioRecordingId
        else { return false }
        let body = liveNotesBody
        do {
            try await backendClient.putNoteBody(mediaId: mediaId, body: body)
            lastSyncedNotesBody = body
            return true
        } catch {
            print("[notes-autosave] PUT failed: \(error.localizedDescription)")
            return false
        }
    }

    @discardableResult
    func flushActiveAudioNoteDraft() async -> Bool {
        let notesOK = await flushLiveNotes()
        let titleOK = await flushActiveAudioTitle()
        return notesOK || titleOK
    }

    @discardableResult
    func persistActiveLiveTranscript() async -> Bool {
        guard let backendClient,
              let mediaId = activeAudioRecordingId
        else { return false }
        return await persistLiveTranscript(mediaId: mediaId, backend: backendClient)
    }

    @discardableResult
    func persistLiveTranscript(mediaId: String) async -> Bool {
        guard let backendClient else { return false }
        return await persistLiveTranscript(mediaId: mediaId, backend: backendClient)
    }

    @discardableResult
    private func persistLiveTranscript(mediaId: String, backend: BackendClient) async -> Bool {
        return await liveTranscription.persistSnapshot(
            mediaId: mediaId,
            backend: backend
        )
    }

    func applyGeneratedAudioNote(mediaId: String, title: String?, body: String?) {
        guard activeRecordingKind == .audio,
              activeAudioRecordingId == mediaId
        else {
            recorderLog.notice("Ignoring generated note result for inactive media id")
            return
        }
        if let title, !title.isEmpty, shouldApplyGeneratedAudioTitle {
            audioTitle = title
            lastSyncedAudioTitle = title
        }
        if let body, !body.isEmpty {
            liveNotesBody = body
            lastSyncedNotesBody = body
        }
    }

    private var shouldApplyGeneratedAudioTitle: Bool {
        !audioTitleManuallyEdited &&
            audioTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func discardActiveRecordingForQuit() async {
        switch activeRecordingKind {
        case .video:
            cancelLocalRecording()
        case .audio:
            await discardAudioNoteRecording()
        case nil:
            break
        }
    }

    func cancelAudioNoteRecording() {
        guard !isDiscardingAudioNote else { return }
        Task {
            await discardAudioNoteRecording()
        }
    }

    private func discardAudioNoteRecording() async {
        guard let audioNoteRecorder, !isDiscardingAudioNote else { return }
        isDiscardingAudioNote = true
        // A discarded Resume segment leaves the saved note as it was;
        // reopen it in review instead of dropping to Home.
        let resumedRecording = resumingSavedNoteRecording
        resumingSavedNote = nil
        resumingSavedNoteRecording = nil
        notesAutosaveTask?.cancel()
        notesAutosaveTask = nil
        audioTitleAutosaveTask?.cancel()
        audioTitleAutosaveTask = nil
        lastSyncedAudioTitle = ""
        audioTitleManuallyEdited = false
        statusMessage = "Discarding audio note..."
        await audioNoteRecorder.cancel()
        liveTranscription.reset()
        cancelAudioInactivityMonitor()
        activeRecordingKind = nil
        finalizingRecordingKind = nil
        activeAudioRecordingStartedAt = nil
        activeAudioRecordingSlug = nil
        activeAudioRecordingId = nil
        isAudioNotePaused = false
        audioNotePausedAt = nil
        audioNotePausedAccumulatedSeconds = 0
        audioLevel = 0
        liveNotesBody = ""
        lastSyncedNotesBody = ""
        audioTitle = ""
        autoSuggestedAudioTitle = nil
        lastStoppedAudioRecordingForReview = resumedRecording
        state = .signedInIdle
        isDiscardingAudioNote = false
        statusMessage = resumedRecording == nil ? "Audio note discarded." : "Resumed segment discarded."
    }

    // MARK: - Orphan recovery

    /// While a retry is running we expose its orphan id so the UI
    /// can dim the row's Retry button. Nil between retries.
    @Published var orphanRetryInProgress: UUID? {
        didSet { updateCaptureMarker() }
    }

    /// Re-runs the upload pipeline for an orphaned recording. Calls
    /// the same /api/recordings/start → multipart → /complete sequence
    /// the live flow uses, but driven from the durable on-disk copies
    /// of mic.m4a / system-audio.m4a in the orphan store.
    func retryOrphan(_ orphan: OrphanedRecording) {
        guard let backendClient else {
            statusMessage = "Cannot retry: not signed in."
            return
        }
        guard orphanRetryInProgress == nil else { return }
        orphanRetryInProgress = orphan.id
        statusMessage = "Retrying orphaned upload..."
        Task {
            let coordinator = OrphanRetryCoordinator(backend: backendClient)
            do {
                let outcome = try await coordinator.retry(orphan)
                try? OrphanedRecordingStore.shared.markRescued(
                    orphan,
                    rescuedSlug: outcome.slug
                )
                let noteName = (orphan.title?.isEmpty == false) ? orphan.title! : "the saved note"
                statusMessage = orphan.isResumedSegment
                    ? "Recovered segment added to \(noteName); transcribing again."
                    : "Recovered audio note uploaded as \(outcome.slug)."
                _recentService?.refresh()
            } catch {
                try? OrphanedRecordingStore.shared.updateError(
                    orphan,
                    error: error.localizedDescription
                )
                statusMessage = "Retry failed: \(error.localizedDescription)"
            }
            orphanRetryInProgress = nil
        }
    }

    /// Permanently remove an orphan from the local recovery store.
    /// This never deletes the cloud recording created by a successful rescue.
    func discardOrphan(_ orphan: OrphanedRecording) {
        do {
            try OrphanedRecordingStore.shared.discard(orphan)
            statusMessage = orphan.isRescued
                ? "Deleted local recovery copy. Cloud recording was not changed."
                : "Deleted local recovery copy."
        } catch {
            statusMessage = "Could not delete local recovery copy: \(error.localizedDescription)"
        }
    }

    func syncPendingObsidianNotes() {
        syncPendingObsidianNotes(showStatus: true)
    }

    func saveNoteToObsidianNow(mediaId: String) async throws -> URL {
        guard let backendClient, let obsidianExportWriter else {
            throw ObsidianDesktopSaveError.unavailable
        }
        let queued = try await backendClient.requestObsidianSave(mediaId: mediaId)
        let download = try await backendClient.downloadNoteExport(
            mediaId: mediaId,
            kind: .fullMarkdown
        )
        guard let markdown = String(data: download.data, encoding: .utf8) else {
            throw BackendClientError.invalidTextResponse(path: "/api/notes/\(mediaId)/export.md")
        }
        let destination = try await obsidianExportWriter.write(
            markdown: markdown,
            mediaId: mediaId,
            path: queued.path,
            filename: download.filename
        )
        try await backendClient.markObsidianSynced(
            mediaId: mediaId,
            filePath: destination.path
        )
        return destination
    }

    private func syncPendingObsidianNotes(showStatus: Bool) {
        guard let obsidianExportWriter else { return }
        guard !obsidianSyncInFlight else { return }
        obsidianSyncInFlight = true
        if showStatus {
            statusMessage = "Checking for pending Obsidian notes..."
        }
        Task {
            do {
                let count = try await obsidianExportWriter.syncPending()
                obsidianSyncInFlight = false
                if showStatus || count > 0 {
                    statusMessage = count == 0
                        ? "No Obsidian notes are pending."
                        : "Synced \(count) note(s) to Obsidian."
                }
            } catch {
                obsidianSyncInFlight = false
                if showStatus {
                    statusMessage = "Obsidian sync failed: \(error.localizedDescription)"
                }
            }
        }
    }

    private func apply(session: StoredDesktopSession) {
        applyAuthenticatedSession(
            accessToken: session.accessToken,
            email: session.email,
            userId: session.userId,
            status: "Signed in from saved session.",
            logSource: "stored session"
        )
    }

    private func applyAuthenticatedSession(
        accessToken: String,
        email: String?,
        userId: UUID?,
        status: String,
        logSource: String
    ) {
        self.accessToken = accessToken
        recorderLog.notice("applyAuthenticatedSession — accessToken set from \(logSource, privacy: .public), state → signedInIdle")
        state = .signedInIdle
        statusMessage = status
        if self.email.isEmpty {
            self.email = email ?? ""
        }
        // Eagerly construct the recent service if not yet built, then
        // kick a fresh refresh.
        //
        // Why both: signIn() flips state to .preparingPermissions
        // BEFORE this method runs (apply runs from the network task's
        // success continuation). That intermediate state often falls
        // through to IdleHomeView (when permissions are already
        // granted), which accesses viewModel.recentRecordings and
        // creates the service — at which point accessToken is still
        // nil and the service's init refresh() throws
        // missingAccessToken. The failure caches as
        // hasLoaded=true, items=[], and the strip stays empty until a
        // later trigger (60s timer, didBecomeActive, ScrollView
        // re-onAppear) happens to align with a token-having state.
        //
        // The first call below ensures the service exists at all (for
        // the cold-restore path where state goes straight from
        // .signedOut → .signedInIdle). The second call replaces any
        // failed first refresh with one that uses the now-valid
        // token (refresh() bails if a task is in flight, but the
        // failed-auth refresh completes within ms, so refreshTask
        // is reliably nil by the time apply() runs).
        _ = recentRecordings
        _recentService?.refresh()
        refreshChromeMeetingContext(showStatus: false)
        if canListCaptureSourcesWithoutPrompt() {
            refreshCaptureSources()
        }
        startObsidianAutoSync()
        // Supabase Realtime kept a Postgres changes stream polling in
        // production. The backup sync is enough for Obsidian export and
        // avoids a persistent Realtime egress/DB-call source.
        if meetingDetectionEnabled {
            startMeetingWatch()
        }
        refreshUserPreferencesFromBackend()
        scheduleReadinessRefresh(checkBackend: true)
        autoRetryUnrescuedOrphans()
    }

    /// Signing in again IS the fix for an upload that failed on auth, so
    /// don't make the user find Settings → Recovery → Retry afterwards —
    /// push pending Recovery items up as soon as a session is available.
    private func autoRetryUnrescuedOrphans() {
        guard let backendClient else { return }
        let pending = OrphanedRecordingStore.shared.orphans.filter { $0.rescuedAt == nil }
        guard !pending.isEmpty, orphanRetryInProgress == nil else { return }
        recorderLog.notice("auto-retrying \(pending.count, privacy: .public) orphaned recording(s) after sign-in")
        statusMessage = "Uploading \(pending.count) recording\(pending.count == 1 ? "" : "s") saved in Recovery..."
        Task { @MainActor in
            let coordinator = OrphanRetryCoordinator(backend: backendClient)
            var rescued = 0
            for orphan in pending {
                orphanRetryInProgress = orphan.id
                do {
                    let outcome = try await coordinator.retry(orphan)
                    try? OrphanedRecordingStore.shared.markRescued(orphan, rescuedSlug: outcome.slug)
                    rescued += 1
                } catch {
                    try? OrphanedRecordingStore.shared.updateError(orphan, error: error.localizedDescription)
                    recorderLog.error("auto-retry failed: \(error.localizedDescription, privacy: .public)")
                }
                orphanRetryInProgress = nil
            }
            if rescued == pending.count {
                statusMessage = "Recovered \(rescued) recording\(rescued == 1 ? "" : "s") from Recovery."
            } else {
                statusMessage = "Recovered \(rescued) of \(pending.count) — check Settings → Recovery for the rest."
            }
            if rescued > 0 {
                _recentService?.refresh()
            }
        }
    }

    func openActiveAudioNote() {
        let url = activeAudioRecordingSlug
            .map { webURL(pathComponents: ["notes", $0]) }
            ?? webURL()
        NSWorkspace.shared.open(url)
    }

    func openLibrary() {
        NSWorkspace.shared.open(webURL())
    }

    func openWebSharePage(slug: String) {
        NSWorkspace.shared.open(webURL(pathComponents: ["v", slug]))
    }

    func openWebNote(slug: String, timestampSec: Double? = nil) {
        var url = webURL(pathComponents: ["notes", slug])
        if let timestampSec {
            let safeTimestamp = timestampSec.isFinite ? max(0, Int(timestampSec)) : 0
            var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
            components?.fragment = "t=\(safeTimestamp)"
            url = components?.url ?? url
        }
        NSWorkspace.shared.open(url)
    }

    private func webURL(pathComponents: [String] = []) -> URL {
        var url = configuration?.apiBaseURL ?? URL(string: "https://loom.dissonance.cloud")!
        for component in pathComponents {
            url = url.appending(path: component)
        }
        return url
    }

    private func recordAudioLevel(_ level: Double) {
        let now = Date()
        guard now.timeIntervalSince(lastAudioLevelUpdate) >= 0.08 else { return }
        lastAudioLevelUpdate = now
        let clampedLevel = min(1, max(0, level))
        audioLevel = clampedLevel
        recordAudioActivityIfNeeded(level: clampedLevel, at: now)
    }

    private func recordAudioBuffer(source _: LiveTranscriptAudioSource) {
        guard activeRecordingKind == .audio,
              !isAudioNotePaused
        else { return }
        lastAudioBufferAt = Date()
        audioBufferActivityHasStarted = true
    }

    private func recordAudioActivityIfNeeded(level: Double, at now: Date) {
        guard activeRecordingKind == .audio,
              !isAudioNotePaused,
              level >= AudioInactivityAutoStop.meaningfulLevelThreshold
        else { return }
        lastMeaningfulAudioAt = now
        audioInactivityHasSeenMeaningfulAudio = true
    }

    private func startAudioInactivityMonitor() {
        cancelAudioInactivityMonitor()
        lastMeaningfulAudioAt = nil
        audioInactivityHasSeenMeaningfulAudio = false
        warnedFailingAudioTracks = []
        lastAudioBufferAt = Date()
        audioBufferActivityHasStarted = true
        audioInactivityMonitorTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await Task.sleep(nanoseconds: AudioInactivityAutoStop.pollIntervalNanoseconds)
                } catch {
                    return
                }
                self?.handleAudioInactivityTick()
            }
        }
    }

    private func cancelAudioInactivityMonitor() {
        audioInactivityMonitorTask?.cancel()
        audioInactivityMonitorTask = nil
        lastMeaningfulAudioAt = nil
        audioInactivityHasSeenMeaningfulAudio = false
        lastAudioBufferAt = nil
        audioBufferActivityHasStarted = false
    }

    private func handleAudioInactivityTick(now: Date = Date()) {
        guard activeRecordingKind == .audio,
              state == .recording,
              !isAudioNotePaused
        else { return }

        checkAudioTrackWriteHealth()

        if audioBufferActivityHasStarted,
           let lastAudioBufferAt
        {
            let stalledSeconds = now.timeIntervalSince(lastAudioBufferAt)
            if stalledSeconds >= AudioInactivityAutoStop.silenceInterval {
                recorderLog.notice("audio capture stall auto-stop — no capture buffers for \(stalledSeconds, privacy: .public)s")
                statusMessage = "Audio capture stalled for 15 minutes. Finalizing audio note..."
                stopAudioNoteRecordingAndUpload()
                return
            }
        }

        guard audioInactivityHasSeenMeaningfulAudio,
              let lastMeaningfulAudioAt
        else { return }

        let quietSeconds = now.timeIntervalSince(lastMeaningfulAudioAt)
        guard quietSeconds >= AudioInactivityAutoStop.silenceInterval else { return }

        recorderLog.notice("audio inactivity auto-stop — no meaningful audio for \(quietSeconds, privacy: .public)s")
        statusMessage = "No audio detected for 15 minutes. Finalizing audio note..."
        stopAudioNoteRecordingAndUpload()
    }

    /// Buffers arriving is not the same as audio being saved: on
    /// 2026-09-22 the mic tap delivered a whole meeting while every
    /// file write failed, and the level meter looked normal throughout.
    /// Alert as soon as a track's writes are failing so the user can
    /// switch devices while the meeting is still going.
    private func checkAudioTrackWriteHealth() {
        guard let audioNoteRecorder else { return }
        for (track, health) in audioNoteRecorder.failingTracks()
        where !warnedFailingAudioTracks.contains(track) {
            warnedFailingAudioTracks.insert(track)
            let trackName = track == .mic ? "Microphone" : "System audio"
            recorderLog.error(
                "audio track write failing: \(track.rawValue, privacy: .public) failed=\(health.failedAppends, privacy: .public) written=\(health.framesWritten, privacy: .public) error=\(health.lastError ?? "-", privacy: .public)"
            )
            statusMessage = "\(trackName) audio is not being saved. Switch input device or restart the note."
            postAudioTrackFailureNotification(trackName: trackName)
        }
    }

    private func postAudioTrackFailureNotification(trackName: String) {
        let content = UNMutableNotificationContent()
        content.title = "\(trackName) audio is not being saved"
        content.body = "Loomola can't write this track. Switch input device, or stop and restart the note."
        content.sound = .default
        content.interruptionLevel = .timeSensitive
        let request = UNNotificationRequest(
            identifier: "loomola-track-write-failure-\(UUID().uuidString)",
            content: content,
            trigger: nil
        )
        UNUserNotificationCenter.current().add(request) { error in
            if let error {
                recorderLog.error("track failure notification failed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    private func syncPendingObsidianNotesFromRealtime() {
        syncPendingObsidianNotes(showStatus: false)
    }

    private func markObsidianRealtimeUnavailable() {
        obsidianRealtimeTask = nil
        statusMessage = "Realtime Obsidian sync is unavailable; 30-second backup sync is still running."
    }

    private func startObsidianAutoSync() {
        guard obsidianSyncTask == nil else { return }
        syncPendingObsidianNotes(showStatus: false)
        obsidianSyncTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await Task.sleep(nanoseconds: self?.obsidianSyncIntervalNanoseconds ?? 30_000_000_000)
                } catch {
                    return
                }
                self?.syncPendingObsidianNotes(showStatus: false)
            }
        }
    }

    private func startObsidianRealtimeSync(userId: UUID) {
        guard obsidianRealtimeTask == nil, let obsidianRealtimeSubscriber else { return }
        obsidianRealtimeTask = Task { [weak self] in
            do {
                try await obsidianRealtimeSubscriber.start(userId: userId) { [weak self] in
                    await self?.syncPendingObsidianNotesFromRealtime()
                }
            } catch is CancellationError {
                return
            } catch {
                self?.markObsidianRealtimeUnavailable()
            }
        }
    }

    private func startMeetingWatch() {
        guard meetingDetectionEnabled else { return }
        guard meetingWatchTask == nil else { return }
        refreshIdleMeetingContext()
        // The idle loop stays lightweight: a tiny Chrome signal file plus
        // Core Graphics' existing on-screen window list. It deliberately
        // does not call SCShareableContent.current, which rebuilds the full
        // capture-source graph and was too expensive at polling cadence.
        meetingWatchTask = Task { [weak self] in
            while !Task.isCancelled {
                do {
                    try await Task.sleep(nanoseconds: self?.meetingWatchIntervalNanoseconds ?? 15_000_000_000)
                } catch {
                    return
                }
                self?.refreshIdleMeetingContext()
            }
        }
    }

    private func refreshIdleMeetingContext() {
        let detectedContext = ChromeMeetingSignalStore.readLatest()
            ?? NativeMeetingWindowScanner.currentContext()
        let context = detectedContext.map(enrichWithCurrentCalendarEvent)
        let previousContext = meetingContext
        applyMeetingContext(context)
        if let context, context != previousContext {
            statusMessage = "Detected \(context.detectedApp): \(context.sourceContextHint)"
        }
    }

    private func enrichWithCurrentCalendarEvent(_ context: MeetingContext) -> MeetingContext {
        guard let event = CalendarAttendeeService.shared.matchedMeeting()?.event else {
            return context
        }
        let title = event.title.trimmingCharacters(in: .whitespacesAndNewlines)
        return MeetingContext(
            detectedApp: context.detectedApp,
            sourceContextHint: context.sourceContextHint,
            suggestedTitle: title.isEmpty ? context.suggestedTitle : title,
            joinURL: context.joinURL ?? event.joinURL,
            bundleIdentifier: context.bundleIdentifier,
            calendarEventOccurrenceIdentifier: event.occurrenceIdentifier,
            calendarEventEnd: event.end
        )
    }

    @discardableResult
    private func refreshChromeMeetingContext(showStatus: Bool) -> Bool {
        guard let context = ChromeMeetingSignalStore.readLatest() else { return false }
        let previousContext = meetingContext
        applyMeetingContext(context)
        if showStatus || context != previousContext {
            statusMessage = "Detected \(context.detectedApp): \(context.sourceContextHint)"
        }
        return true
    }

    private func applyMeetingContext(
        _ context: MeetingContext?,
        clearSuppressionImmediately: Bool = false
    ) {
        meetingContext = context
        guard let context else {
            meetingPromptContext = nil
            if clearSuppressionImmediately {
                meetingPromptSuppression = nil
            }
            if audioTitle == autoSuggestedAudioTitle {
                audioTitle = ""
            }
            audioTitleManuallyEdited = isUserOwnedAudioTitle(audioTitle)
            autoSuggestedAudioTitle = nil
            return
        }
        if audioTitle == autoSuggestedAudioTitle {
            audioTitle = ""
        }
        audioTitleManuallyEdited = isUserOwnedAudioTitle(audioTitle)
        autoSuggestedAudioTitle = context.suggestedTitle

        if MeetingPromptPolicy.shouldPresent(
            context: context,
            suppression: meetingPromptSuppression,
            activeRecordingKind: activeRecordingKind
        ) {
            // Avoid rebuilding and re-ordering the same top-right panel every
            // time Zoom changes a source title during the call.
            if meetingPromptContext?.meetingPromptIdentity != context.meetingPromptIdentity {
                meetingPromptContext = context
            }
        } else {
            meetingPromptContext = nil
        }
    }

    private func suppressMeetingPrompt(for context: MeetingContext?) {
        guard let context else { return }
        meetingPromptSuppression = MeetingPromptPolicy.suppression(for: context)
    }

    private func currentAccessToken() async throws -> String? {
        if let accessToken,
           !DesktopAuthService.decodeAccessTokenClaims(accessToken).isExpired() {
            return accessToken
        }
        let snapshot: StoredDesktopSession?
        do {
            snapshot = try await authService?.loadStoredSessionSnapshot()
        } catch {
            handleAuthRefreshFailure(error)
            throw error
        }
        guard let snapshot else {
            handleAuthRefreshFailure(RecorderViewModelError.missingAccessToken)
            return nil
        }
        self.accessToken = snapshot.accessToken
        if self.email.isEmpty {
            self.email = snapshot.email ?? ""
        }
        recorderLog.notice("currentAccessToken — loaded stored Supabase access token")
        return snapshot.accessToken
    }

    /// Best-effort calendar → attendees: find the event the user is in,
    /// resolve its attendees to People on the backend (created on first
    /// sight, self excluded), and set them on the recording so
    /// suggest_speakers fires without manual filing. Never blocks or fails
    /// the recording — every failure is a log line, not a user error.
    private func attachCalendarAttendees(recordingId: String?, selected: CalendarEventCandidate? = nil) {
        guard calendarAttendeesEnabled,
              let recordingId,
              let backendClient
        else { return }
        let service = CalendarAttendeeService.shared
        let status = service.authorizationStatus
        // First audio note is the natural moment to ask for Calendar access;
        // once denied we stay quiet (Settings has the re-enable path).
        guard status == .fullAccess || status == .notDetermined else { return }
        Task {
            if status == .notDetermined {
                guard await service.requestAccess() else { return }
            }
            guard let matched = selected.map({ (event: $0, attendees: CalendarAttendeePicker.dedupedAttendees(of: $0)) })
                ?? service.matchedMeeting() else { return }
            recorderLog.notice("calendar event — attaching provenance and \(matched.attendees.count, privacy: .public) attendee(s) to \(recordingId, privacy: .public)")
            do {
                let personIds = try await backendClient.resolveAttendeePersonIds(
                    matched.attendees.map {
                        ResolveAttendeeRequest.Attendee(
                            displayName: $0.displayName,
                            email: $0.email
                        )
                    }
                )
                try await backendClient.setRecordingAttendees(
                    recordingId: recordingId,
                    personIds: personIds,
                    calendarEventTitle: matched.event.title,
                    calendarEventStartedAt: matched.event.start
                )
                recorderLog.notice("calendar event — linked \(recordingId, privacy: .public) to \(matched.event.title, privacy: .public) with \(personIds.count, privacy: .public) attendee(s)")
            } catch {
                recorderLog.error("calendar attendees — failed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    /// Long recordings outlive the 1-hour Supabase access token, and
    /// discovering that at upload time means the audio strands in Recovery.
    /// While a recording is active, keep the stored token comfortably fresh
    /// (10-minute cadence, refresh when < 25 minutes remain) and warn the
    /// user IMMEDIATELY if refresh fails hard, so they can sign in again
    /// during the call instead of after it.
    private var sessionKeepAliveTask: Task<Void, Never>?

    private func startSessionKeepAlive() {
        sessionKeepAliveTask?.cancel()
        sessionKeepAliveTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 600 * 1_000_000_000)
                guard !Task.isCancelled, let self else { return }
                await self.keepSessionFreshDuringRecording()
            }
        }
    }

    private func stopSessionKeepAlive() {
        sessionKeepAliveTask?.cancel()
        sessionKeepAliveTask = nil
    }

    private func keepSessionFreshDuringRecording() async {
        guard let authService else { return }
        do {
            if let snapshot = try await authService.freshenStoredSessionSnapshot(minimumRemaining: 1_500) {
                accessToken = snapshot.accessToken
            }
        } catch let error as DesktopAuthRefreshError {
            recorderLog.error("mid-recording session refresh failed hard: \(error.localizedDescription, privacy: .public)")
            statusMessage = "Sign-in needs attention — sign in again now. The recording continues and is safe locally."
        } catch {
            // Transient network blips are retried on the next cycle; the
            // recording itself never depends on this succeeding.
            recorderLog.notice("mid-recording session refresh skipped: \(error.localizedDescription, privacy: .public)")
        }
    }

    private func refreshStoredSessionBeforeRecordingStart() async throws {
        let snapshot: StoredDesktopSession?
        do {
            snapshot = try await authService?.freshenStoredSessionSnapshot()
        } catch {
            handleAuthRefreshFailure(error)
            throw error
        }
        guard let snapshot else {
            let error = RecorderViewModelError.missingAccessToken
            handleAuthRefreshFailure(error)
            throw error
        }
        accessToken = snapshot.accessToken
        if email.isEmpty {
            email = snapshot.email ?? ""
        }
        recorderLog.notice("recording start preflight — session token fresh enough or refreshed")
    }

    private func handleAuthRefreshFailure(_ error: Error) {
        accessToken = nil
        // Auth failure is not a server outage. Leave backend status
        // unknown and let isSignedIn drive the "Sign in needed" blocker —
        // reporting "Loomola is offline" here sent debugging down a
        // network rabbit hole during the 2026-07-07 incident.
        lastBackendReadinessStatus = .unknown
        recorderLog.error("auth refresh failed: \(error.localizedDescription, privacy: .public)")

        let isUploadingState: Bool
        if case .uploading = state {
            isUploadingState = true
        } else {
            isUploadingState = false
        }
        let isCapturingOrUploading = activeRecordingKind != nil ||
            finalizingRecordingKind != nil ||
            orphanRetryInProgress != nil ||
            state == .finalizing ||
            isUploadingState

        if isCapturingOrUploading {
            statusMessage = "Session expired. Recording is still local; sign in again, then retry from Recovery."
        } else {
            state = .signedOut
            statusMessage = "Session expired. Sign in again, then retry any saved Recovery upload."
        }
        scheduleReadinessRefresh(checkBackend: false)
    }

    private func canListCaptureSourcesWithoutPrompt() -> Bool {
        CGPreflightScreenCaptureAccess()
    }

    private static func fileSize(_ url: URL) -> Int64 {
        let attributes = try? FileManager.default.attributesOfItem(atPath: url.path)
        return (attributes?[.size] as? NSNumber)?.int64Value ?? 0
    }

    private static func isTransientStartError(_ error: Error) -> Bool {
        if let backendError = error as? BackendClientError {
            return backendError.isTransient
        }
        let nsError = error as NSError
        guard nsError.domain == NSURLErrorDomain else { return false }
        return [
            NSURLErrorTimedOut,
            NSURLErrorCannotFindHost,
            NSURLErrorCannotConnectToHost,
            NSURLErrorNetworkConnectionLost,
            NSURLErrorNotConnectedToInternet
        ].contains(nsError.code)
    }

    static func isAuthRefreshFailure(_ error: Error) -> Bool {
        if error is DesktopAuthRefreshError { return true }
        if let viewModelError = error as? RecorderViewModelError,
           viewModelError == .missingAccessToken {
            return true
        }
        return false
    }
}

enum RecorderState: Equatable {
    case signedOut
    case signedInIdle
    case preparingPermissions
    case readyToRecord
    case recording
    case paused
    case finalizing
    case uploading(progress: Double)
    case complete(slug: String)
    case failed(message: String)

    var label: String {
        switch self {
        case .signedOut: return "Signed out"
        case .signedInIdle: return "Ready"
        case .preparingPermissions: return "Permissions"
        case .readyToRecord: return "Ready"
        case .recording: return "Recording"
        case .paused: return "Paused"
        case .finalizing: return "Finalizing"
        case .uploading: return "Uploading"
        case .complete: return "Complete"
        case .failed: return "Failed"
        }
    }

    var isRecordingLike: Bool {
        self == .recording || self == .paused
    }
}

enum DesktopRecordingKind: Equatable {
    case video
    case audio
}

enum RecorderViewModelError: LocalizedError, Equatable {
    case missingAccessToken

    var errorDescription: String? {
        "Saved sign-in is unavailable. Sign in again, then retry Recovery."
    }
}

enum ObsidianDesktopSaveError: LocalizedError {
    case unavailable

    var errorDescription: String? {
        "Obsidian sync is unavailable. Sign in again and try once more."
    }
}

private enum AudioNoteStartRetryError: LocalizedError {
    case exhaustedWithoutError

    var errorDescription: String? {
        "Audio note could not start after retrying."
    }
}
