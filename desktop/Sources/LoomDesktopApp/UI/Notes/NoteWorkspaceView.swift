import AppKit
import SwiftUI
import UniformTypeIdentifiers
import os

private let workspaceLog = Logger(subsystem: "cloud.dissonance.loom.desktop", category: "workspace")

/// AI-enhance state machine for the Generate-notes pill in the
/// workspace's review mode. Mirrors the server's
/// `ai_outputs.generation_status` plus an idle default.
enum EnhanceStatus: Equatable {
    case idle
    case running
    case complete
    case failed
}

private enum WorkspaceToastTone {
    case success
    case warning
    case error

    var icon: String {
        switch self {
        case .success: return "checkmark.circle.fill"
        case .warning: return "exclamationmark.triangle.fill"
        case .error: return "exclamationmark.circle.fill"
        }
    }

    var tint: Color {
        switch self {
        case .success: return DSColor.State.success
        case .warning: return DSColor.State.warning
        case .error: return DSColor.State.danger
        }
    }
}

/// What the workspace is showing. Drives the bottom-bar render and
/// whether the body fetches a saved body on appear.
enum NoteWorkspaceTarget: Equatable {
    /// Active live recording bound to the view-model's recording
    /// state. Title and body pull from `audioTitle` / `liveNotesBody`;
    /// timer + level pull from the recorder. Bottom bar shows
    /// audio-level meter + timer + Pause/Resume + Stop & upload.
    case recording

    /// Reviewing a past recording (clicked from Recent). Body is
    /// fetched from `/api/notes/<id>` on appear; saves go through
    /// the existing PUT autosave pipeline (debounced).
    case reviewing(recording: RecentRecording)
}

private struct TranscriptSearchMatch: Identifiable, Equatable {
    let bubbleId: String
    let occurrenceIndex: Int

    var id: String {
        "\(bubbleId)-\(occurrenceIndex)"
    }
}

private enum NoteWorkspaceMenuAction: Equatable {
    case download(NoteExportDownloadKind)
    case dictionary
    case obsidian
}

enum NoteWorkspaceLayout {
    /// Wide enough for dense generated notes without pushing line lengths
    /// into the hard-to-scan full-window range.
    static let readableContentMaxWidth: CGFloat = 760
    static let editableBodyMinimumHeight: CGFloat = 320
    static let enhancedBodyMinimumHeight: CGFloat = 120
    static let scrollCoordinateSpace = "noteWorkspaceScroll"
    /// A new live segment adds a line or two; anything closer than this
    /// still counts as "at the end" so auto-follow keeps up, while a
    /// reader who scrolled further up keeps their place.
    static let followLiveSlackPoints: CGFloat = 160

    /// `distance` is how far the transcript's end sits below the
    /// viewport's bottom edge (negative when it is on screen).
    static func isAwayFromBottom(distance: CGFloat) -> Bool {
        distance > followLiveSlackPoints
    }
}

/// Granola-shape note workspace, embedded directly in the main
/// window when `MainRecorderView.noteTarget != nil`.
///
/// Layout (top to bottom):
///   - Custom title strip: Home/Back button (left) + ⋯ menu (right)
///   - Big serif title (editable in recording mode, display-only in
///     review mode)
///   - Three meta pills: Today (calendar event), Me (attendees),
///     Add to folder
///   - Markdown body (TextEditor, large)
///   - Bottom controls (recording mode only): mini level-meter +
///     timer + Pause/Resume + Stop & upload
///
/// Review mode includes a saved-transcript drawer. Recording mode
/// uses Deepgram's live stream so the user can visually verify words
/// during the call and press Generate notes only when ready.
struct NoteWorkspaceView: View {
    @ObservedObject var viewModel: RecorderViewModel
    let target: NoteWorkspaceTarget
    let pinChromeToTitlebar: Bool
    let onClose: () -> Void

    /// Local body editor state for review mode (we fetch from
    /// `/api/notes/<id>` on appear; debounced autosave persists).
    @State private var reviewBody: String = ""
    @State private var reviewTitle: String = ""
    @State private var reviewFolderId: String? = nil
    @State private var reviewFolderName: String? = nil
    @State private var recordingFolderId: String? = nil
    @State private var recordingFolderName: String? = nil
    @State private var noteTemplates: [NoteTemplateDTO] = []
    @State private var selectedTemplateId: String = "general-meeting"
    @State private var showTemplatePicker = false
    @State private var reviewAutosaveTask: Task<Void, Never>? = nil
    @State private var reviewLastSaved: String = ""
    @State private var showFolderPicker = false
    @State private var showAttendeePicker = false
    @State private var showRowMenu = false
    @State private var showDiscardAudioConfirmation = false
    @State private var menuActionInFlight: NoteWorkspaceMenuAction? = nil
    @State private var loadingBody = false
    @State private var bodyEditorMeasuredHeight: CGFloat = 320
    @FocusState private var bodyFocused: Bool

    @State private var people: [PersonDTO] = []
    @State private var attendeeIds: [String] = []
    @State private var attendeeNameFallbacks: [String: String] = [:]
    @State private var savingAttendees = false

    /// Image attachments associated with the note. Populated from
    /// `/api/notes/<id>/attachments` on appear (review mode) and
    /// extended by drag-and-drop uploads.
    @State private var attachments: [NoteAttachmentDTO] = []
    /// True while the user is dragging file(s) over the body —
    /// drives the centered "Attach images" overlay.
    @State private var isDropTargeted = false
    /// Number of in-flight uploads. Drives the "still processing"
    /// state on attachment thumbnails.
    @State private var uploadingCount = 0
    /// Bottom-anchored toast that fades in/out after transient
    /// workspace feedback.
    @State private var toastMessage: String? = nil
    @State private var toastTone: WorkspaceToastTone = .success

    /// True while the cursor is anywhere over the workspace body
    /// — drives the appearance of the top-right `⋯` menu button.
    /// Granola pattern: keep the chrome out of the way until the
    /// user moves the mouse to do something.
    @State private var workspaceHovering = false

    /// When non-nil, shows a fullscreen preview overlay for the
    /// supplied attachment. Click outside / Escape dismisses.
    @State private var previewedAttachment: NoteAttachmentDTO? = nil

    /// AI-enhance state: idle | running | complete | failed.
    /// Drives the Generate-notes pill in review mode.
    @State private var enhanceStatus: EnhanceStatus = .idle
    @State private var enhanceFailureMessage: String? = nil
    @State private var enhanceFailureIsRetryable = true
    @State private var transcriptRetryAvailable = false
    @State private var transcriptRetrying = false
    /// Only the live-streaming snapshot exists (the batch pass never
    /// replaced it). Notes still generate from it, but a Retry sits
    /// beside the Generate pill so the note isn't stuck with it.
    @State private var transcriptLiveOnly = false
    /// Latest media status the server reported for a reviewed note; the
    /// Recent row's copy goes stale once transcription finishes.
    @State private var reviewMediaStatus: String? = nil
    @State private var pollEnhanceTask: Task<Void, Never>? = nil
    @State private var suppressReviewAutosave = false

    /// Persisted transcript from the server. v1 small win: this is
    /// post-upload/batch transcript, not live streaming yet.
    @State private var transcript: NoteTranscriptResponse? = nil
    @State private var reviewActionItems: [EnhanceActionItemDTO] = []
    @State private var transcriptDrawerOpen = false
    @StateObject private var partner = PartnerFeedModel()
    @AppStorage(PartnerName.defaultsKey) private var partnerNameSetting = ""
    @State private var savedAgenda: MeetingAgenda?
    @StateObject private var actionReview = ActionReviewModel()
    @State private var showPartnerPanel = false
    /// Whether the transcript's end is more than a screen's slack below
    /// the viewport, so a reader who scrolled up isn't yanked back by
    /// every new segment and gets a "Jump to latest" pill instead. The
    /// raw geometry lives in `scrollMetrics` (a reference, so a scroll
    /// tick doesn't re-render the workspace); only this Bool is state.
    @State private var transcriptAwayFromBottom = false
    @State private var scrollMetrics = NoteScrollMetrics()

    /// AI-enhanced notes (ai_outputs.summary), kept SEPARATE from the
    /// user's raw notes — Granola's "My notes / Enhanced" split. The
    /// enhanced pane is read-only on desktop; web remains the editor
    /// of record for generated content.
    @State private var enhancedBody = ""
    @State private var showEnhanced = false
    @State private var enhancedEditorMeasuredHeight: CGFloat = 320

    /// G-M12 folder suggestion banner state (review mode).
    @State private var folderSuggestionHandled = false
    @State private var acceptingFolderSuggestion = false

    /// G-M13 speaker suggestions for the transcript drawer.
    @State private var speakerAssignments: [SpeakerAssignmentDTO] = []
    @State private var applyingSpeakerSuggestions = false
    /// The voice whose "Who is this?" popover is open (speaker index).
    @State private var renamingSpeakerIdx: Int? = nil

    /// Stage 16 Today pill: matched/linked calendar event.
    @State private var linkedCalendarEventTitle: String?
    @State private var showCalendarPopover = false
    @State private var todayEvents: [CalendarEventCandidate] = []
    @State private var linkingCalendarEvent = false

    @State private var loadingTranscript = false
    @State private var transcriptError: String? = nil
    @State private var notesGeneratedForCurrentTranscript = false
    @State private var transcriptUpdatedAfterGeneration = false
    @State private var lastGeneratedTranscriptFingerprint: String? = nil
    @State private var transcriptSearchVisible = false
    @State private var showTranscriptSettings = false
    @State private var showFeedbackBar = false
    @State private var showSharePopover = false
    /// A note that just stopped recording: its live transcript lands a
    /// beat after the workspace appears, so generation waits for the
    /// upload to finish instead of showing a dead "Waiting" pill.
    @State private var awaitingStopTranscript = false
    @State private var transcriptSearchQuery = ""
    @State private var activeTranscriptSearchIndex = 0
    @FocusState private var transcriptSearchFocused: Bool

    private var isRecording: Bool {
        if case .recording = target { return true }
        return false
    }


    private var shouldShowGenerateNotesBar: Bool {
        !isRecording || shouldShowGenerateNotesPill
    }

    private var shouldShowGenerateNotesPill: Bool {
        switch enhanceStatus {
        case .idle:
            return true
        case .running, .complete, .failed:
            return true
        }
    }

    private var reviewHasTranscript: Bool {
        if let transcript,
           !transcript.fullText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return true
        }
        if case .reviewing(let recording) = target {
            return recording.transcriptReady == true
        }
        return false
    }

    /// Title bound to the right state container depending on mode.
    private var titleBinding: Binding<String> {
        switch target {
        case .recording:
            return Binding(
                get: { viewModel.audioTitle },
                set: { viewModel.setAudioTitle($0) }
            )
        case .reviewing:
            return $reviewTitle
        }
    }

    /// Body bound to the right state container depending on mode.
    private var bodyBinding: Binding<String> {
        switch target {
        case .recording:
            return $viewModel.liveNotesBody
        case .reviewing:
            return $reviewBody
        }
    }

    /// Folder fields are kept local so the pill updates immediately,
    /// then the selection is persisted to the backend.
    private var folderId: String? {
        switch target {
        case .recording: return recordingFolderId
        case .reviewing: return reviewFolderId
        }
    }

    private var folderName: String? {
        switch target {
        case .recording: return recordingFolderName
        case .reviewing: return reviewFolderName
        }
    }

    private var externalPeople: [PersonDTO] {
        people.filter { !$0.isSelf }
    }

    private var attendeeNames: [String] {
        attendeeIds.compactMap { id in
            people.first(where: { $0.id == id })?.displayName ?? attendeeNameFallbacks[id]
        }
    }

    private var attendeeLabel: String {
        if attendeeNames.isEmpty { return "Me" }
        if attendeeNames.count == 1 { return "Me, \(attendeeNames[0])" }
        return "Me, \(attendeeNames[0]) +\(attendeeNames.count - 1)"
    }

    private var selectedTemplate: NoteTemplateDTO? {
        noteTemplates.first(where: { $0.id == selectedTemplateId }) ?? noteTemplates.first
    }

    /// Backing media-object id (also the noteId) for whichever
    /// note this workspace is showing. Used by attachment uploads.
    private var noteId: String? {
        switch target {
        case .recording: return viewModel.activeAudioRecordingId
        case .reviewing(let recording): return recording.id
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { scrollProxy in
            ScrollView {
                VStack(alignment: .leading, spacing: DSSpacing.xl) {
                    titleEditor
                    if let suggestion = activeFolderSuggestion {
                        folderSuggestionBanner(suggestion)
                    }
                    // Speaker suggestions used to render only inside the
                    // transcript drawer — closed by default, so pending
                    // names sat invisible. Surface them at the workspace
                    // level like the folder banner; the drawer keeps its
                    // own copy for when it's open.
                    if !isRecording, !transcriptDrawerOpen, !pendingSpeakerSuggestions.isEmpty {
                        speakerSuggestionBar
                    } else if let nudgeText = speakerIdentifyNudgeText {
                        speakerIdentifyNudge(nudgeText)
                    }
                    pillRow
                    if transcriptDrawerOpen {
                        // Granola: the transcript is a tab in place of
                        // the notes, not a drawer over them.
                        transcriptTab(proxy: scrollProxy)
                    } else {
                        if let agenda = isRecording ? (viewModel.activeAgenda ?? savedAgenda) : savedAgenda {
                            AgendaSnapshot(agenda: agenda, live: isRecording).id(isRecording)
                        }
                        if enhanceStatus == .running || awaitingStopTranscript {
                            analyzingCard
                                .transition(.opacity)
                        }
                        bodyEditor
                        if !isRecording && actionReview.isActive {
                            ActionReviewPanel(model: actionReview) { openReviewNoteAt(timestampSec: $0) }
                        } else if !isRecording && !reviewActionItems.isEmpty {
                            actionItemsPanel
                        }
                        // Attachments belong to the note's document flow. Keeping
                        // them outside this ScrollView pinned them near the bottom
                        // controls and created a large false blank page after short
                        // Enhanced notes.
                        if !handAttachedImages.isEmpty || uploadingCount > 0 {
                            attachmentsStrip
                        }
                        if !meetingScreenshots.isEmpty {
                            meetingScreenshotsStrip
                        }
                    }
                }
                // Preserve a readable centered column while using more of the
                // window than the old 600pt cap. This lands around 85–95
                // characters per line for typical note text.
                .frame(maxWidth: NoteWorkspaceLayout.readableContentMaxWidth, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.horizontal, DSSpacing.xl)
                .padding(.top, WindowChromeLayout.noteContentTopPadding)
                .padding(.bottom, DSSpacing.xxl)
            }
            // Drag images anywhere over the editor area. Whole-body
            // drop target — no precise hit zone needed (Granola
            // accepts drops over the entire note workspace).
            .onDrop(of: [.fileURL, .image], isTargeted: $isDropTargeted) { providers in
                handleDrop(providers: providers)
            }
            .overlay {
                if isDropTargeted {
                    dropTargetOverlay
                        .transition(.opacity)
                }
            }
            .coordinateSpace(name: NoteWorkspaceLayout.scrollCoordinateSpace)
            .background(
                GeometryReader { geometry in
                    Color.clear.preference(key: NoteScrollViewportHeightKey.self, value: geometry.size.height)
                }
            )
            .onPreferenceChange(NoteScrollViewportHeightKey.self) {
                scrollMetrics.viewportHeight = $0
                refreshTranscriptAwayFromBottom()
            }
            .onPreferenceChange(TranscriptBottomMaxYKey.self) {
                scrollMetrics.bottomMaxY = $0
                refreshTranscriptAwayFromBottom()
            }
            .overlay(alignment: .bottom) {
                if transcriptIsAwayFromBottom {
                    jumpToLatestPill(proxy: scrollProxy)
                        .padding(.bottom, DSSpacing.md)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
            }
            .animation(LoomolaMotion.quick, value: transcriptIsAwayFromBottom)
            }

            if isRecording {
                if viewModel.isAudioNotePaused && shouldShowGenerateNotesBar {
                    generateNotesBar
                        .padding(.horizontal, DSSpacing.lg)
                        .padding(.bottom, DSSpacing.sm)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
                // Stop / Resume live in the header row (parity rank 3);
                // nothing is pinned to the bottom while recording.
            } else {
                if showFeedbackBar {
                    feedbackBar
                        .padding(.horizontal, DSSpacing.lg)
                        .padding(.bottom, DSSpacing.sm)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }
                // Reviewing mode: lime ✦ Generate-notes pill above the
                // bottom bar, as in Granola. POSTs /api/notes/<id>/enhance
                // and polls until status flips to complete.
                generateNotesBar
                    .padding(.horizontal, DSSpacing.lg)
                    .padding(.bottom, DSSpacing.sm)
                if case .reviewing(let recording) = target {
                    NoteBottomBar(
                        obsidianInFlight: menuActionInFlight != nil,
                        onCopyText: {
                            let pasteboard = NSPasteboard.general
                            pasteboard.clearContents()
                            pasteboard.setString(currentBody, forType: .string)
                            showToast(message: "Copied")
                        },
                        onOpenOnWeb: { viewModel.openWebNote(slug: recording.slug) },
                        onSaveToObsidian: { saveNoteToObsidian(recording: recording) }
                    )
                    .padding(.horizontal, DSSpacing.lg)
                    .padding(.bottom, DSSpacing.md)
                }
            }
        }
        .background(DSColor.Bg.canvas)
        .overlay {
            if let preview = previewedAttachment {
                attachmentPreviewOverlay(preview)
                    .transition(.opacity)
            }
        }
        .overlay(alignment: .bottom) {
            if let toastMessage {
                attachmentToast(message: toastMessage, tone: toastTone)
                    // Clear the bottom action bar in review mode
                    // (parity rank 8) so a toast never sits on its chips.
                    .padding(.bottom, isRecording ? 80 : 56 + DSSpacing.md + DSSpacing.lg)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .overlay(alignment: .topLeading) {
            noteChromeBar
                .loomolaTitlebarPinned(pinChromeToTitlebar)
        }
        .onContinuousHover { phase in
            switch phase {
            case .active:
                workspaceHovering = true
            case .ended:
                workspaceHovering = false
            }
        }
        .animation(LoomolaMotion.quick, value: isDropTargeted)
        .animation(LoomolaMotion.medium, value: toastMessage)
        .animation(LoomolaMotion.quick, value: previewedAttachment)
        .animation(LoomolaMotion.quick, value: workspaceHovering)
        .animation(LoomolaMotion.medium, value: transcriptDrawerOpen)
        .background(
            Button("") {
                openTranscriptSearch()
            }
            .keyboardShortcut("f", modifiers: .command)
            .opacity(0)
        )
        .onAppear { handleAppear() }
        .task(id: "\(partnerMediaId ?? "")-\(isRecording)") {
            savedAgenda = nil
            guard let id = partnerMediaId, let backend = viewModel.backendClient else { return }
            let result = try? await backend.agendas(mediaId: id)
            if !Task.isCancelled { savedAgenda = result?.first }
        }
        .task(id: partnerMediaId) {
            partner.follow(
                mediaId: partnerMediaId,
                live: isRecording,
                captionsOn: viewModel.liveCaptionFeedEnabled && viewModel.liveTranscriptionEnabled,
                backend: viewModel.backendClient
            )
        }
        // Reloads when the notes pipeline delivers a new list.
        .task(id: "\(partnerMediaId ?? "")-\(isRecording)-\(reviewActionItems.count)") {
            await actionReview.load(mediaId: isRecording ? nil : partnerMediaId, backend: viewModel.backendClient)
        }
        .onChange(of: actionReview.changeCount) { _, _ in viewModel.recentRecordings.refresh() }
        .onDisappear { partner.stop() }
        .onDisappear {
            reviewAutosaveTask?.cancel()
            pollEnhanceTask?.cancel()
        }
        .onChange(of: reviewBody) { _, newValue in
            scheduleReviewAutosave(newValue)
        }
        .onChange(of: viewModel.state) { _, newState in
            // The stop path persists the live transcript before the
            // upload; once the upload completes the transcript is there.
            if case .complete = newState { kickOffEnhancementAfterStopIfNeeded() }
        }
        .animation(LoomolaMotion.medium, value: showFeedbackBar)
        .animation(LoomolaMotion.quick, value: awaitingStopTranscript)
        .onChange(of: viewModel.liveTranscription.segments) { _, _ in
            markTranscriptUpdatedAfterGenerationIfNeeded()
        }
        .onChange(of: viewModel.liveTranscription.interimBySource) { _, _ in
            markTranscriptUpdatedAfterGenerationIfNeeded()
        }
        .onChange(of: transcript?.fullText ?? "") { _, _ in
            markTranscriptUpdatedAfterGenerationIfNeeded()
        }
        .alert("Discard this audio note?", isPresented: $showDiscardAudioConfirmation) {
            Button("Cancel", role: .cancel) {}
            Button("Discard", role: .destructive) {
                viewModel.cancelAudioNoteRecording()
                onClose()
            }
        } message: {
            Text(
                "The captured audio will be deleted, and the draft note will be moved to Trash. " +
                    "The audio can’t be recovered."
            )
        }
    }

    // MARK: - ⋯ menu content

    private var noteChromeBar: some View {
        HStack(alignment: .center) {
            HomeBackButton(action: onClose)
                .help(isRecording ? "Hide" : "Close")

            Spacer()

            HStack(spacing: DSSpacing.xs) {
                // Keep the hit target mounted even when the dots are
                // visually quiet so the menu does not vanish under the
                // pointer before SwiftUI can enter the button hover state.
                GhostEllipsisButton(isVisible: true) {
                    showRowMenu.toggle()
                }
                .popover(isPresented: $showRowMenu, arrowEdge: .top) {
                    rowMenu
                }
                ChromeIconButton(
                    icon: folderId == nil ? "folder.badge.plus" : "folder",
                    help: folderName.map { "In \($0)" } ?? "Add to folder",
                    isActive: folderId != nil
                ) {
                    showFolderPicker.toggle()
                }
                .popover(isPresented: $showFolderPicker, arrowEdge: .top) {
                    folderPickerPopover
                }
                // Share + Copy link exist once the note has a slug
                // (parity rank 9); Granola hides them mid-recording too.
                if let share = sharePopoverModel {
                    ShareChromeButton { showSharePopover.toggle() }
                        .popover(isPresented: $showSharePopover, arrowEdge: .top) {
                            SharePopover(model: share) {
                                showSharePopover = false
                                copyShareLink(share)
                            }
                        }
                    ChromeIconButton(icon: "link", help: "Copy link", isActive: false) {
                        copyShareLink(share)
                    }
                }
            }
        }
        .padding(.leading, WindowChromeLayout.noteLeadingPadding)
        .padding(.trailing, WindowChromeLayout.trailingPadding)
        .padding(.top, WindowChromeLayout.topPadding)
        .frame(height: WindowChromeLayout.barHeight + WindowChromeLayout.topPadding, alignment: .top)
        .frame(maxWidth: .infinity, alignment: .top)
    }

    private var sharePopoverModel: SharePopoverModel? {
        guard case .reviewing(let recording) = target else { return nil }
        return SharePopoverModel(
            apiBase: viewModel.configuration?.apiBaseURL ?? URL(string: "https://loom.dissonance.cloud")!,
            slug: recording.slug,
            ownerEmail: viewModel.email
        )
    }

    private func copyShareLink(_ share: SharePopoverModel) {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(share.link.absoluteString, forType: .string)
        showToast(message: "Link copied")
    }

    private var rowMenu: some View {
        VStack(alignment: .leading, spacing: 0) {
            menuItem(
                label: "Copy transcript",
                icon: "text.bubble",
                tint: DSColor.Text.primary,
                isDisabled: transcriptTextForCopy.isEmpty
            ) {
                showRowMenu = false
                copyTranscript()
            }
            menuItem(label: "Copy text", icon: "doc.on.doc", tint: DSColor.Text.primary) {
                showRowMenu = false
                let pasteboard = NSPasteboard.general
                pasteboard.clearContents()
                pasteboard.setString(currentBody, forType: .string)
            }
            if case .reviewing = target {
                menuItem(label: "Open on web", icon: "arrow.up.right.square", tint: DSColor.Text.primary) {
                    showRowMenu = false
                    if case .reviewing(let recording) = target {
                        viewModel.openWebNote(slug: recording.slug)
                    }
                }
                Divider().overlay(DSColor.Border.subtle)
                menuItem(
                    label: "Download full meeting .md",
                    icon: "doc.badge.arrow.down",
                    tint: DSColor.Text.primary,
                    isDisabled: menuActionInFlight != nil
                ) {
                    if case .reviewing(let recording) = target {
                        downloadNoteExport(.fullMarkdown, recording: recording)
                    }
                }
                menuItem(
                    label: "Download transcript .md",
                    icon: "doc.text",
                    tint: DSColor.Text.primary,
                    isDisabled: menuActionInFlight != nil || !reviewHasTranscript
                ) {
                    if case .reviewing(let recording) = target {
                        downloadNoteExport(.transcriptMarkdown, recording: recording)
                    }
                }
                menuItem(
                    label: "Download meeting data .json",
                    icon: "curlybraces.square",
                    tint: DSColor.Text.primary,
                    isDisabled: menuActionInFlight != nil
                ) {
                    if case .reviewing(let recording) = target {
                        downloadNoteExport(.json, recording: recording)
                    }
                }
                Divider().overlay(DSColor.Border.subtle)
                menuItem(
                    label: "Apply dictionary & regenerate",
                    icon: "arrow.triangle.2.circlepath",
                    tint: DSColor.Text.primary,
                    isDisabled: menuActionInFlight != nil || !reviewHasTranscript || enhanceStatus == .running
                ) {
                    if case .reviewing(let recording) = target {
                        applyDictionaryAndRegenerate(recording: recording)
                    }
                }
                menuItem(
                    label: "Save to Obsidian",
                    icon: "externaldrive.badge.arrow.down",
                    tint: DSColor.Text.primary,
                    isDisabled: menuActionInFlight != nil
                ) {
                    if case .reviewing(let recording) = target {
                        saveNoteToObsidian(recording: recording)
                    }
                }
            }
            if isRecording {
                Divider().overlay(DSColor.Border.subtle)
                menuItem(
                    label: viewModel.isAudioNotePaused ? "Resume recording" : "Pause recording",
                    icon: viewModel.isAudioNotePaused ? "play.fill" : "pause.fill",
                    tint: DSColor.Text.primary
                ) {
                    showRowMenu = false
                    if viewModel.isAudioNotePaused {
                        viewModel.resumeAudioNoteRecording()
                    } else {
                        viewModel.pauseAudioNoteRecording()
                    }
                }
                menuItem(label: "Discard audio note", icon: "trash", tint: DSColor.State.danger) {
                    showRowMenu = false
                    showDiscardAudioConfirmation = true
                }
            }
            if case .reviewing = target {
                Divider().overlay(DSColor.Border.subtle)
                menuItem(label: "Move to trash", icon: "trash", tint: DSColor.State.danger) {
                    showRowMenu = false
                    if case .reviewing(let recording) = target {
                        let recent = viewModel.recentRecordings
                        Task {
                            await recent.bulkDelete(ids: [recording.id])
                            onClose()
                            ToastCenter.shared.show("Note moved to trash") {
                                await recent.restore(id: recording.id)
                            }
                        }
                    }
                }
            }
        }
        .frame(width: 300)
        .background(DSColor.Bg.surfaceRaised)
    }

    private func menuItem(
        label: String,
        icon: String,
        tint: Color,
        isDisabled: Bool = false,
        action: @escaping () -> Void
    ) -> some View {
        WorkspaceMenuItem(
            label: label,
            icon: icon,
            tint: tint,
            isDisabled: isDisabled,
            action: action
        )
    }

    private var currentBody: String {
        switch target {
        case .recording: return viewModel.liveNotesBody
        case .reviewing: return reviewBody
        }
    }

    private func downloadNoteExport(
        _ kind: NoteExportDownloadKind,
        recording: RecentRecording
    ) {
        guard let backend = viewModel.backendClient else { return }
        showRowMenu = false
        menuActionInFlight = .download(kind)
        showToast(message: "Preparing \(kind.successLabel) download")

        Task { @MainActor in
            defer { menuActionInFlight = nil }
            do {
                let download = try await backend.downloadNoteExport(
                    mediaId: recording.id,
                    kind: kind
                )
                guard let destination = chooseExportDestination(
                    suggestedFilename: download.filename,
                    fileExtension: kind.fileExtension
                ) else {
                    return
                }
                try download.data.write(to: destination, options: [.atomic])
                showToast(message: "Saved \(kind.successLabel) export")
            } catch {
                showToast(message: "Couldn't save \(kind.successLabel)", tone: .error)
            }
        }
    }

    private func chooseExportDestination(
        suggestedFilename: String,
        fileExtension: String
    ) -> URL? {
        let panel = NSSavePanel()
        panel.canCreateDirectories = true
        panel.isExtensionHidden = false
        panel.nameFieldStringValue = suggestedFilename
        if let type = UTType(filenameExtension: fileExtension) {
            panel.allowedContentTypes = [type]
        }
        return panel.runModal() == .OK ? panel.url : nil
    }

    private func applyDictionaryAndRegenerate(recording: RecentRecording) {
        guard let backend = viewModel.backendClient else { return }
        showRowMenu = false
        menuActionInFlight = .dictionary
        showToast(message: "Applying dictionary")

        Task { @MainActor in
            do {
                let response = try await backend.reapplyDictionary(mediaId: recording.id)
                menuActionInFlight = nil
                guard response.changed else {
                    showToast(message: "No dictionary changes found", tone: .warning)
                    return
                }
                transcript = nil
                transcriptError = nil
                loadTranscript()
                showToast(message: "Dictionary applied; regenerating notes")
                beginPollingEnhancement(mediaId: recording.id, isActiveRecording: false)
            } catch {
                menuActionInFlight = nil
                showToast(message: dictionaryApplyFailureMessage(error), tone: .error)
            }
        }
    }

    private func saveNoteToObsidian(recording: RecentRecording) {
        showRowMenu = false
        menuActionInFlight = .obsidian
        showToast(message: "Saving to Obsidian")

        Task { @MainActor in
            defer { menuActionInFlight = nil }
            do {
                _ = try await viewModel.saveNoteToObsidianNow(mediaId: recording.id)
                showToast(message: "Saved to Obsidian")
            } catch {
                showToast(message: "Couldn't save to Obsidian", tone: .error)
            }
        }
    }

    private func dictionaryApplyFailureMessage(_ error: Error) -> String {
        guard let backendError = error as? BackendClientError else {
            return "Couldn't apply dictionary"
        }
        switch backendError.apiErrorCode {
        case .some("transcript_not_ready"):
            return "Transcript isn't ready yet"
        case .some("enqueue_failed"):
            return "Couldn't restart AI run"
        default:
            return backendError.isTransient ? "Loomola is temporarily unavailable" : "Couldn't apply dictionary"
        }
    }

    // MARK: - Title

    private var titleEditor: some View {
        TextField(titlePlaceholder, text: titleBinding, axis: .vertical)
            .textFieldStyle(.plain)
            // Newsreader 30 regular — Granola's title register (parity rank 5).
            .font(DSFont.Serif.title())
            .foregroundStyle(DSColor.Text.primary)
            .tint(DSColor.Accent.primary)
            .lineSpacing(3)
            .lineLimit(1...4)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .allowsHitTesting(isTitleEditable)
            .focusable(isTitleEditable)
    }

    private var titlePlaceholder: String {
        switch target {
        case .recording: return "New note"
        case .reviewing: return reviewTitle.isEmpty ? "Untitled" : ""
        }
    }

    private var isTitleEditable: Bool {
        // Title edits during recording are debounced to the backend.
        // Review-mode renaming is a separate polish pass.
        switch target {
        case .recording: return true
        case .reviewing: return false
        }
    }

    // MARK: - Folder suggestion banner (G-M12, Granola pattern)

    /// The suggestion is actionable when the note is unfiled, the AI
    /// suggested a folder that still exists in the user's folder list
    /// (hallucination defense parity with web), and the user hasn't
    /// acted on it in this session.
    private var activeFolderSuggestion: (folderId: String, name: String)? {
        guard case .reviewing(let recording) = target,
              !folderSuggestionHandled,
              folderId == nil,
              let suggestedId = recording.suggestedFolderId,
              let folder = viewModel.recentRecordings.folders.first(where: { $0.id == suggestedId })
        else { return nil }
        return (suggestedId, folder.name)
    }

    private func folderSuggestionBanner(_ suggestion: (folderId: String, name: String)) -> some View {
        HStack(spacing: DSSpacing.sm) {
            Image(systemName: "sparkles")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(DSColor.Accent.primary)
            Text("Suggested folder")
                .font(DSFont.Body.sm())
                .foregroundStyle(DSColor.Text.secondary)
            HStack(spacing: 4) {
                Image(systemName: "folder")
                    .font(.system(size: 11))
                Text(suggestion.name)
                    .font(DSFont.Body.sm().weight(.medium))
            }
            .foregroundStyle(DSColor.Text.primary)
            .padding(.horizontal, DSSpacing.sm)
            .padding(.vertical, 4)
            .background(RoundedRectangle(cornerRadius: DSRadius.sm).fill(DSColor.Bg.subtle))
            Spacer()
            Button {
                acceptFolderSuggestion(suggestion)
            } label: {
                HStack(spacing: 4) {
                    Text("Add")
                    Text("⌘↩")
                        .foregroundStyle(DSColor.Text.tertiary)
                }
                .font(DSFont.Body.sm().weight(.medium))
            }
            .buttonStyle(.plain)
            .foregroundStyle(DSColor.Accent.primary)
            .keyboardShortcut(.return, modifiers: .command)
            .disabled(acceptingFolderSuggestion)
            IconButton(icon: "xmark", size: 22) {
                dismissFolderSuggestion()
            }
            .help("Dismiss suggestion")
        }
        .padding(.horizontal, DSSpacing.md)
        .padding(.vertical, DSSpacing.sm)
        .background(
            RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                .fill(DSColor.Accent.primary.opacity(0.08))
        )
        .overlay(
            RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                .strokeBorder(DSColor.Accent.primary.opacity(0.25), lineWidth: 1)
        )
    }

    private func acceptFolderSuggestion(_ suggestion: (folderId: String, name: String)) {
        guard case .reviewing(let recording) = target,
              let backend = viewModel.backendClient,
              !acceptingFolderSuggestion
        else { return }
        acceptingFolderSuggestion = true
        Task { @MainActor in
            defer { acceptingFolderSuggestion = false }
            do {
                try await backend.acceptSuggestedFolder(recordingId: recording.id)
                reviewFolderId = suggestion.folderId
                reviewFolderName = suggestion.name
                folderSuggestionHandled = true
                viewModel.recentRecordings.refresh()
                showToast(message: "Filed in \(suggestion.name)")
            } catch {
                showToast(message: "Couldn't file note", tone: .error)
            }
        }
    }

    private func dismissFolderSuggestion() {
        guard case .reviewing(let recording) = target,
              let backend = viewModel.backendClient
        else { return }
        folderSuggestionHandled = true
        Task {
            try? await backend.dismissSuggestedFolder(recordingId: recording.id)
            await MainActor.run { viewModel.recentRecordings.refresh() }
        }
    }

    // MARK: - Pill row

    /// Granola's header row: `[My notes │ Transcript]` segmented pill,
    /// `■ Stop` / `▶ Resume`, and the date pill on the trailing edge.
    /// Folder and template moved to the top-right chrome; attendees
    /// live inside the date popover.
    private var pillRow: some View {
        HStack(spacing: DSSpacing.sm) {
            NoteSegmentedPill(
                notesLabel: showingEnhancedPane ? "Enhanced" : "My notes",
                notesIcon: showingEnhancedPane ? "sparkles" : "doc.text",
                notesHasMenu: !enhancedBody.isEmpty,
                transcriptActive: transcriptDrawerOpen,
                isLive: isRecording && viewModel.liveTranscriptionEnabled && !viewModel.isAudioNotePaused,
                onNotes: {
                    if transcriptDrawerOpen {
                        transcriptDrawerOpen = false
                    } else if !enhancedBody.isEmpty {
                        withAnimation(LoomolaMotion.quick) { showEnhanced.toggle() }
                    }
                },
                onNotesMenu: { showTemplatePicker.toggle() },
                onTranscript: toggleTranscript
            )
            .popover(isPresented: $showTemplatePicker, arrowEdge: .bottom) {
                templatePickerPopover
            }
            stopResumePill
            partnerPill
            Spacer(minLength: DSSpacing.md)
            if transcriptDrawerOpen {
                transcriptHeaderControls
            } else {
                todayPill
            }
        }
    }

    private var showingEnhancedPane: Bool {
        showEnhanced && !enhancedBody.isEmpty
    }

    private func toggleTranscript() {
        transcriptDrawerOpen.toggle()
        if transcriptDrawerOpen, !isRecording, transcript == nil, !loadingTranscript {
            loadTranscript()
        }
    }

    private var partnerMediaId: String? {
        switch target {
        case .recording: return viewModel.activeAudioRecordingId
        case .reviewing(let recording): return recording.id
        }
    }

    /// Shown only once a call partner has checked in on this note.
    @ViewBuilder
    private var partnerPill: some View {
        let status = PartnerStatus.evaluate(feed: partner.feed, isRecording: isRecording, waiting: partner.waiting)
        if status != .absent {
            let name = PartnerName.resolve(partnerNameSetting)
            PartnerPill(name: name, status: status, count: partner.openCount) { showPartnerPanel.toggle() }
                .popover(isPresented: $showPartnerPanel, arrowEdge: .bottom) {
                    PartnerPanel(name: name, status: status, events: partner.feed?.events ?? [])
                }
        }
    }

    @ViewBuilder
    private var stopResumePill: some View {
        switch target {
        case .recording:
            NoteStopResumePill(mode: viewModel.isAudioNotePaused ? .resumePaused : .stop) {
                if viewModel.isAudioNotePaused {
                    viewModel.resumeAudioNoteRecording()
                } else {
                    viewModel.stopAudioNoteRecordingAndUpload()
                }
            }
            .contextMenu {
                Button(viewModel.isAudioNotePaused ? "Resume" : "Pause") {
                    if viewModel.isAudioNotePaused {
                        viewModel.resumeAudioNoteRecording()
                    } else {
                        viewModel.pauseAudioNoteRecording()
                    }
                }
                Divider()
                Button("Discard audio note…", role: .destructive) {
                    showDiscardAudioConfirmation = true
                }
            }
        case .reviewing(let recording):
            switch NoteResumePolicy.availability(
                kind: recording.kind,
                mediaStatus: reviewMediaStatus ?? recording.status,
                activeRecordingKind: viewModel.activeRecordingKind,
                isStartingRecording: viewModel.isStartingRecording
            ) {
            case .available:
                NoteStopResumePill(mode: .resumeSaved) {
                    resumeSavedNote(recording)
                }
            case .unavailable(let reason):
                NoteStopResumePill(mode: .resumeUnavailable(reason: reason)) {}
            }
        }
    }

    /// Resume after Stop. Flush the body the user may still be typing,
    /// then hand the note to the view model; MainRecorderView swaps this
    /// workspace into recording mode when the recorder starts, and back
    /// to review when it stops.
    private func resumeSavedNote(_ recording: RecentRecording) {
        reviewAutosaveTask?.cancel()
        pollEnhanceTask?.cancel()
        let title = reviewTitle
        let body = reviewBody
        Task { @MainActor in
            if body != reviewLastSaved, let backend = viewModel.backendClient {
                try? await backend.putNoteBody(mediaId: recording.id, body: body)
                reviewLastSaved = body
            }
            viewModel.resumeSavedAudioNote(recording, title: title, body: body)
        }
    }

    private var todayPill: some View {
        WorkspacePill(
            icon: "calendar",
            label: DatePillModel.label(for: eventPickerReferenceDate),
            isActive: false,
            action: {
                todayEvents = CalendarAttendeeService.shared.eventsToday(now: eventPickerReferenceDate)
                showCalendarPopover.toggle()
            }
        )
        .help(linkedCalendarEventTitle ?? "Calendar event and attendees")
        .popover(isPresented: $showCalendarPopover, arrowEdge: .bottom) {
            calendarEventPopover
        }
        .popover(isPresented: $showAttendeePicker, arrowEdge: .bottom) {
            AttendeePickerPopover(
                people: externalPeople,
                selectedIds: attendeeIds,
                isSaving: savingAttendees,
                onSave: { personIds in
                    showAttendeePicker = false
                    handleAttendeesSelect(personIds: personIds)
                },
                onCreate: { displayName, email in
                    await createAttendeePerson(displayName: displayName, email: email)
                }
            )
        }
    }

    /// The day whose events the link-event picker offers: the note's own
    /// day, not the viewer's — reviewing Tuesday's call on Friday must
    /// list Tuesday's events.
    private var eventPickerReferenceDate: Date {
        if case .reviewing(let recording) = target { return recording.createdAt }
        return Date()
    }

    private var eventPickerDayLabel: String {
        let reference = eventPickerReferenceDate
        if Calendar.current.isDateInToday(reference) { return "today" }
        return reference.formatted(.dateTime.weekday(.abbreviated).month(.abbreviated).day())
    }

    private var calendarPillLabel: String {
        guard let title = linkedCalendarEventTitle, !title.isEmpty else { return "Today" }
        return title.count <= 24 ? title : String(title.prefix(23)) + "…"
    }

    /// Granola's event popover: which event this note belongs to, with
    /// the ability to fix a wrong match or link one after the fact —
    /// linking re-resolves attendees and re-runs speaker suggestions.
    private var calendarEventPopover: some View {
        VStack(alignment: .leading, spacing: DSSpacing.sm) {
            HStack(spacing: DSSpacing.sm) {
                Image(systemName: "person.2")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(DSColor.Text.tertiary)
                Text(attendeeLabel)
                    .font(DSFont.Body.sm())
                    .foregroundStyle(DSColor.Text.secondary)
                    .lineLimit(1)
                Spacer()
                Button(attendeeIds.isEmpty ? "Add attendees…" : "Edit") {
                    showCalendarPopover = false
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                        showAttendeePicker = true
                    }
                }
                .buttonStyle(.plain)
                .font(DSFont.Body.sm().weight(.medium))
                .foregroundStyle(DSColor.Accent.ai)
            }
            Divider()
            if let title = linkedCalendarEventTitle {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(DSFont.Body.md().weight(.medium))
                        .foregroundStyle(DSColor.Text.primary)
                    Text(attendeeIds.isEmpty ? "This note is linked to the calendar event" : "Attendees were added from this event")
                        .font(DSFont.Body.sm())
                        .foregroundStyle(DSColor.Text.tertiary)
                }
            } else {
                Text("No calendar event")
                    .font(DSFont.Body.md().weight(.medium))
                    .foregroundStyle(DSColor.Text.secondary)
            }

            if !CalendarAttendeeService.shared.hasAccess {
                Button("Allow calendar access…") {
                    Task { await CalendarAttendeeService.shared.requestAccess() }
                }
                .buttonStyle(.plain)
                .font(DSFont.Body.sm().weight(.medium))
                .foregroundStyle(DSColor.Accent.primary)
            } else if case .reviewing = target {
                Divider()
                Text(linkedCalendarEventTitle == nil ? "Link an event from \(eventPickerDayLabel)" : "Wrong event? Pick another from \(eventPickerDayLabel)")
                    .font(DSFont.Body.sm())
                    .foregroundStyle(DSColor.Text.tertiary)
                if todayEvents.isEmpty {
                    Text("No calendar events \(eventPickerDayLabel == "today" ? "today" : "on \(eventPickerDayLabel)")")
                        .font(DSFont.Body.sm())
                        .foregroundStyle(DSColor.Text.tertiary)
                } else {
                    ForEach(Array(todayEvents.enumerated()), id: \.offset) { _, event in
                        Button {
                            linkCalendarEvent(event)
                        } label: {
                            HStack(spacing: DSSpacing.sm) {
                                Text(event.start.formatted(date: .omitted, time: .shortened))
                                    .font(DSFont.Mono.body())
                                    .foregroundStyle(DSColor.Text.tertiary)
                                Text(event.title)
                                    .font(DSFont.Body.sm())
                                    .foregroundStyle(DSColor.Text.primary)
                                    .lineLimit(1)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(linkingCalendarEvent)
                    }
                }
            }
        }
        .padding(DSSpacing.md)
        .frame(width: 300, alignment: .leading)
    }

    private func linkCalendarEvent(_ event: CalendarEventCandidate) {
        guard case .reviewing(let recording) = target,
              let backend = viewModel.backendClient,
              !linkingCalendarEvent
        else { return }
        linkingCalendarEvent = true
        Task { @MainActor in
            defer { linkingCalendarEvent = false }
            do {
                let attendees = CalendarAttendeePicker.dedupedAttendees(of: event)
                let personIds = try await backend.resolveAttendeePersonIds(
                    attendees.map {
                        ResolveAttendeeRequest.Attendee(
                            displayName: $0.displayName,
                            email: $0.email
                        )
                    }
                )
                try await backend.setRecordingAttendees(
                    recordingId: recording.id,
                    personIds: personIds,
                    calendarEventTitle: event.title,
                    calendarEventStartedAt: event.start
                )
                linkedCalendarEventTitle = event.title
                attendeeIds = personIds
                if let list = try? await backend.listPeople() {
                    people = list
                }
                // The server re-enqueued suggest_speakers, but that job
                // takes seconds-to-a-minute (LLM attribution) — a single
                // immediate refresh always missed it. Re-poll a few times
                // so the suggestion bar appears without reopening the note.
                loadSpeakerAssignments()
                for delaySeconds in [5, 15, 35] {
                    Task { @MainActor in
                        try? await Task.sleep(nanoseconds: UInt64(delaySeconds) * 1_000_000_000)
                        loadSpeakerAssignments()
                    }
                }
                viewModel.recentRecordings.refresh()
                showCalendarPopover = false
                let attendeeSummary = personIds.isEmpty
                    ? "no invitees found"
                    : "\(personIds.count) attendee\(personIds.count == 1 ? "" : "s")"
                showToast(message: "Linked \(event.title) — \(attendeeSummary)")
            } catch {
                showToast(message: "Couldn't link event", tone: .error)
            }
        }
    }

    private var folderPickerPopover: some View {
            FolderPickerPopover(
                folders: viewModel.recentRecordings.folders,
                selectedFolderId: folderId,
                onSelect: { newFolderId in
                    showFolderPicker = false
                    handleFolderSelect(folderId: newFolderId)
                },
                onCreate: { name in
                    do {
                        return try await viewModel.recentRecordings.createFolder(name: name)
                    } catch {
                        return nil
                    }
                }
            )
    }

    private func handleFolderSelect(folderId newFolderId: String?) {
        switch target {
        case .recording:
            let previousFolderId = recordingFolderId
            let previousFolderName = recordingFolderName
            let selectedFolderName = newFolderId.flatMap { id in
                viewModel.recentRecordings.folders.first(where: { $0.id == id })?.name
            }
            recordingFolderId = newFolderId
            recordingFolderName = selectedFolderName

            guard let recordingId = viewModel.activeAudioRecordingId,
                  let backend = viewModel.backendClient
            else {
                recordingFolderId = previousFolderId
                recordingFolderName = previousFolderName
                showToast(message: "Folder will be available after recording starts", tone: .warning)
                return
            }

            Task {
                do {
                    try await backend.assignRecordingToFolder(
                        recordingId: recordingId,
                        folderId: newFolderId
                    )
                    showToast(message: selectedFolderName.map { "Added to \($0)" } ?? "Removed from folder")
                } catch {
                    recordingFolderId = previousFolderId
                    recordingFolderName = previousFolderName
                    showToast(message: "Couldn't save folder", tone: .error)
                }
            }
        case .reviewing(let recording):
            // Optimistic local update + service-level update so
            // the Recent strip's pill reflects the change.
            reviewFolderId = newFolderId
            reviewFolderName = newFolderId.flatMap { id in
                viewModel.recentRecordings.folders.first(where: { $0.id == id })?.name
            }
            Task {
                await viewModel.recentRecordings.assignFolder(
                    recordingId: recording.id,
                    folderId: newFolderId
                )
            }
        }
    }

    private func handleAttendeesSelect(personIds newPersonIds: [String]) {
        var seen = Set<String>()
        let uniqueIds = newPersonIds.filter { seen.insert($0).inserted }
        let previousIds = attendeeIds
        attendeeIds = uniqueIds
        savingAttendees = true

        guard let recordingId = noteId,
              let backend = viewModel.backendClient
        else {
            attendeeIds = previousIds
            savingAttendees = false
            showToast(message: "Attendees will be available after recording starts", tone: .warning)
            return
        }

        Task {
            do {
                let savedIds = try await backend.assignRecordingAttendees(
                    recordingId: recordingId,
                    personIds: uniqueIds
                )
                await MainActor.run {
                    attendeeIds = savedIds
                    savingAttendees = false
                    showToast(message: attendeeIds.isEmpty ? "Attendees cleared" : "Attendees saved")
                }
            } catch {
                await MainActor.run {
                    attendeeIds = previousIds
                    savingAttendees = false
                    showToast(message: "Couldn't save attendees", tone: .error)
                }
            }
        }
    }

    private func createAttendeePerson(displayName: String, email: String?) async -> PersonDTO? {
        guard let backend = viewModel.backendClient else { return nil }
        do {
            let person = try await backend.createPerson(displayName: displayName, email: email)
            await MainActor.run {
                people = [person] + people.filter { $0.id != person.id }
            }
            return person
        } catch {
            return nil
        }
    }

    private var templatePickerPopover: some View {
        NoteTemplatePickerPopover(
            templates: noteTemplates,
            selectedTemplateId: selectedTemplateId,
            onSelect: { template in
                showTemplatePicker = false
                handleTemplateSelect(template)
            }
        )
    }

    private func handleTemplateSelect(_ template: NoteTemplateDTO) {
        guard selectedTemplateId != template.id else { return }
        guard let backend = viewModel.backendClient, let noteId else {
            selectedTemplateId = template.id
            return
        }
        let previous = selectedTemplateId
        selectedTemplateId = template.id
        Task {
            do {
                try await backend.setNoteTemplate(mediaId: noteId, templateId: template.id)
                showToast(message: "Template set to \(template.name)")
            } catch {
                selectedTemplateId = previous
                showToast(message: "Couldn't save template", tone: .error)
            }
        }
    }

    // MARK: - Body

    private var bodyEditor: some View {
        ZStack(alignment: .topLeading) {
            if showEnhanced && !enhancedBody.isEmpty {
                MarkdownTextEditor(
                    text: $enhancedBody,
                    measuredHeight: $enhancedEditorMeasuredHeight,
                    placeholder: "",
                    isFocused: $bodyFocused,
                    minimumHeight: NoteWorkspaceLayout.enhancedBodyMinimumHeight,
                    isEditable: false
                )
                .frame(height: max(NoteWorkspaceLayout.enhancedBodyMinimumHeight, enhancedEditorMeasuredHeight))
                .padding(.leading, -(5 + MarkdownTextView.gutterWidth))
            } else {
                MarkdownTextEditor(
                    text: bodyBinding,
                    measuredHeight: $bodyEditorMeasuredHeight,
                    placeholder: loadingBody ? "Loading…" : "Write notes",
                    isFocused: $bodyFocused,
                    minimumHeight: NoteWorkspaceLayout.editableBodyMinimumHeight
                )
                .frame(height: max(NoteWorkspaceLayout.editableBodyMinimumHeight, bodyEditorMeasuredHeight))
                // Pull 5pt back to compensate for NSTextView's internal
                // text container inset so the heading text origin lines
                // up with the title row above.
                .padding(.leading, -(5 + MarkdownTextView.gutterWidth))
            }
        }
    }

    private var actionItemsPanel: some View {
        VStack(alignment: .leading, spacing: DSSpacing.sm) {
            HStack(spacing: 6) {
                Image(systemName: "checklist")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(DSColor.Accent.primary)
                Text("Action items")
                    .font(DSFont.Body.sm().weight(.semibold))
                    .foregroundStyle(DSColor.Text.secondary)
                Text("(\(reviewActionItems.count))")
                    .font(DSFont.Body.sm())
                    .foregroundStyle(DSColor.Text.tertiary)
            }

            VStack(alignment: .leading, spacing: 4) {
                ForEach(reviewActionItems) { item in
                    actionItemRow(item)
                }
            }
        }
        .padding(.top, DSSpacing.sm)
    }

    private func actionItemRow(_ item: EnhanceActionItemDTO) -> some View {
        Button {
            openReviewNoteAt(timestampSec: item.timestampSec)
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: DSSpacing.sm) {
                Image(systemName: "checkmark.circle")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(DSColor.Accent.primary)
                    .frame(width: 16)
                Text(item.text)
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.primary.opacity(0.86))
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: DSSpacing.sm)
                Text(timestampLabel(item.timestampSec))
                    .font(DSFont.Mono.body())
                    .foregroundStyle(DSColor.Text.tertiary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(
                        RoundedRectangle(cornerRadius: DSRadius.sm, style: .continuous)
                            .fill(DSColor.Bg.subtle.opacity(0.72))
                    )
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                    .fill(DSColor.Bg.surface.opacity(0.52))
            )
            .overlay {
                RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                    .strokeBorder(DSColor.Border.subtle.opacity(0.64), lineWidth: 1)
            }
        }
        .buttonStyle(.plain)
        .help("Open web note at \(timestampLabel(item.timestampSec))")
    }

    // MARK: - Generate-notes bar

    /// Bottom-anchored AI-enhance pill. ✦ Generate notes (idle) →
    /// "Writing notes" with spinner (running) → line-by-line reveal
    /// of the generated body → "Notes updated" check (complete,
    /// ~2.5s) → back to idle. Reads + writes title and body via the
    /// same bindings as the editors so updates reflect immediately
    /// without re-fetching from the server.
    private var generateNotesBar: some View {
        HStack {
            Spacer()
            if enhanceStatus != .running, !awaitingStopTranscript {
                if transcriptLiveOnly {
                    liveTranscriptPill
                        .padding(.trailing, DSSpacing.sm)
                }
                generateNotesPill
            }
            Spacer()
        }
    }

    @ViewBuilder
    private var generateNotesPill: some View {
        switch enhanceStatus {
        case .idle:
            if transcriptUpdatedAfterGeneration {
                transcriptUpdatedPill
            } else if !notesGeneratedForCurrentTranscript {
                generateActionPill(
                    label: "Generate notes",
                    icon: "sparkles",
                    emphasized: true
                )
            } else {
                generateActionPill(
                    label: "Regenerate notes",
                    icon: "arrow.clockwise",
                    emphasized: false
                )
            }
        case .running:
            EmptyView()
        case .complete:
            HStack(spacing: 8) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(DSColor.Accent.ai)
                Text("Notes updated")
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.primary)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Capsule().fill(DSColor.Bg.surface))
            .overlay { Capsule().strokeBorder(DSColor.Border.subtle, lineWidth: 1) }
        case .failed:
            if transcriptRetryAvailable {
                Button(action: retryTranscript) {
                    failedGenerateNotesPill
                }
                .buttonStyle(.plain)
                .disabled(transcriptRetrying)
            } else if enhanceFailureIsRetryable {
                Button(action: startEnhance) {
                    failedGenerateNotesPill
                }
                .buttonStyle(.plain)
            } else {
                failedGenerateNotesPill
            }
        }
    }

    private func generateActionPill(
        label: String,
        icon: String,
        emphasized: Bool
    ) -> some View {
        Button(action: startEnhance) {
            HStack(spacing: 8) {
                Image(systemName: icon)
                    .font(.system(size: 12, weight: .semibold))
                Text(label)
                    .font(DSFont.Body.md())
            }
            // Granola's Generate pill shape; Loomola blue fill, white text.
            .foregroundStyle(emphasized ? DSColor.Accent.onAccent : DSColor.Text.primary)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(
                Capsule().fill(emphasized ? DSColor.Accent.ai : DSColor.Bg.surface)
            )
            .overlay {
                if !emphasized {
                    Capsule().strokeBorder(DSColor.Border.subtle, lineWidth: 1)
                }
            }
        }
        .buttonStyle(.plain)
        .help("\(label) from transcript and your notes")
    }

    private var transcriptUpdatedPill: some View {
        HStack(spacing: DSSpacing.sm) {
            HStack(spacing: 7) {
                Circle()
                    .fill(DSColor.Accent.primary)
                    .frame(width: 5, height: 5)
                Text("Transcript updated")
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.primary)
            }
            Button(action: startEnhance) {
                Text("Regenerate notes")
                    .font(DSFont.Body.md().weight(.medium))
                    .foregroundStyle(DSColor.Text.primary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(
                        RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                            .fill(DSColor.Bg.subtle)
                    )
            }
            .buttonStyle(.plain)
        }
        .padding(.leading, 14)
        .padding(.trailing, 8)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                .fill(DSColor.Bg.surfaceRaised)
        )
        .overlay {
            RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                .strokeBorder(DSColor.Border.subtle, lineWidth: 1)
        }
        .help("Transcript changed since the last AI note generation")
    }

    /// Shown while the note's only transcript is the live snapshot.
    /// Mirrors `transcriptUpdatedPill`: a status dot, a label, and the
    /// one action that fixes it.
    private var liveTranscriptPill: some View {
        HStack(spacing: DSSpacing.sm) {
            HStack(spacing: 7) {
                Circle()
                    .fill(DSColor.State.warning)
                    .frame(width: 5, height: 5)
                Text("Live transcript only")
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.primary)
            }
            Button(action: retryTranscript) {
                Text(transcriptRetrying ? "Retrying…" : "Retry transcript")
                    .font(DSFont.Body.md().weight(.medium))
                    .foregroundStyle(DSColor.Text.primary)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .background(
                        RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                            .fill(DSColor.Bg.subtle)
                    )
            }
            .buttonStyle(.plain)
            .disabled(transcriptRetrying)
        }
        .padding(.leading, 14)
        .padding(.trailing, 8)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                .fill(DSColor.Bg.surfaceRaised)
        )
        .overlay {
            RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                .strokeBorder(DSColor.Border.subtle, lineWidth: 1)
        }
        .help("The full transcript never replaced the live one. Retry re-runs transcription on the saved audio.")
    }

    private var failedGenerateNotesPill: some View {
        HStack(spacing: 8) {
            Image(systemName: transcriptRetryAvailable ? "arrow.clockwise" : (enhanceFailureIsRetryable ? "exclamationmark.triangle.fill" : "clock"))
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle((enhanceFailureIsRetryable || transcriptRetryAvailable) ? DSColor.State.warning : DSColor.Text.secondary)
            Text(enhanceFailureMessage ?? "Try again")
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.primary)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(Capsule().fill(DSColor.Bg.surface))
        .overlay { Capsule().strokeBorder(DSColor.Border.subtle, lineWidth: 1) }
        .help(enhanceFailureMessage ?? "Try again")
    }

    private func transcriptSearchBar(proxy: ScrollViewProxy) -> some View {
        let matchCount = transcriptSearchMatches.count
        let hasQuery = !normalizedTranscriptSearchQuery.isEmpty
        let hasMatches = matchCount > 0

        return HStack(spacing: DSSpacing.sm) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(DSColor.Text.tertiary)
            TextField("Find in transcript", text: $transcriptSearchQuery)
                .textFieldStyle(.plain)
                .font(DSFont.Body.sm())
                .foregroundStyle(DSColor.Text.primary)
                .focused($transcriptSearchFocused)
                .onSubmit {
                    moveTranscriptSearchSelection(delta: 1, proxy: proxy)
                }
            if hasQuery {
                Text(hasMatches ? "\(activeTranscriptSearchOrdinal)/\(matchCount)" : "0/0")
                    .font(DSFont.Body.sm())
                    .foregroundStyle(DSColor.Text.tertiary)
                Button {
                    moveTranscriptSearchSelection(delta: -1, proxy: proxy)
                } label: {
                    Image(systemName: "chevron.up")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(hasMatches ? DSColor.Text.secondary : DSColor.Text.tertiary.opacity(0.55))
                        .frame(width: 18, height: 18)
                }
                .buttonStyle(.plain)
                .disabled(!hasMatches)
                .help("Previous match")
                Button {
                    moveTranscriptSearchSelection(delta: 1, proxy: proxy)
                } label: {
                    Image(systemName: "chevron.down")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(hasMatches ? DSColor.Text.secondary : DSColor.Text.tertiary.opacity(0.55))
                        .frame(width: 18, height: 18)
                }
                .buttonStyle(.plain)
                .disabled(!hasMatches)
                .help("Next match")
                Button {
                    transcriptSearchQuery = ""
                    activeTranscriptSearchIndex = 0
                    transcriptSearchFocused = true
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(DSColor.Text.tertiary)
                }
                .buttonStyle(.plain)
                .help("Clear search")
            }
        }
        .padding(.horizontal, DSSpacing.md)
        .padding(.vertical, 8)
        .background(
            RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                .fill(DSColor.Bg.subtle.opacity(0.72))
        )
        .overlay {
            RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                .strokeBorder(DSColor.Border.subtle.opacity(0.65), lineWidth: 1)
        }
    }

    @ViewBuilder
    private var transcriptContent: some View {
        if loadingTranscript {
            HStack(spacing: DSSpacing.sm) {
                ProgressView().controlSize(.small)
                Text("Loading transcript…")
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else if let transcriptError {
            Text(transcriptError)
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else if !savedTranscriptBubbles.isEmpty {
            transcriptRunsView(savedTranscriptBubbles)
        } else if transcript != nil {
            Text("No speech was saved in this transcript. Use Retry transcript if the recording should contain speech.")
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            Text("Transcript will appear here after Deepgram finishes processing.")
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    @ViewBuilder
    private var liveTranscriptContent: some View {
        let segments = viewModel.liveTranscription.segments
        let hasInterim = viewModel.liveTranscription.interimBySource.values.contains {
            !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }

        if !viewModel.liveTranscriptionEnabled {
            Text("Live transcription is off. Turn it on in Settings.")
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else if segments.isEmpty && !hasInterim {
            liveTranscriptEmptyState
        } else {
            transcriptRunsView(liveTranscriptBubbles)
        }
    }

    @ViewBuilder
    private var liveTranscriptEmptyState: some View {
        switch viewModel.liveTranscription.status {
        case .disabled:
            Text("Live transcription is off. Turn it on in Settings.")
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .unavailable(let message):
            Text(message.isEmpty ? "Live transcription could not start. Batch transcript will still run after upload." : message)
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .connecting:
            HStack(spacing: DSSpacing.sm) {
                ProgressView().controlSize(.small)
                Text("Connecting live transcript…")
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        case .idle, .streaming:
            Text("Listening…")
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var liveTranscriptBubbles: [TranscriptDisplayBubble] {
        TranscriptRunGrouper.liveBubbles(
            segments: viewModel.liveTranscription.segments,
            interimBySource: viewModel.liveTranscription.interimBySource
        )
    }

    private var savedTranscriptBubbles: [TranscriptDisplayBubble] {
        guard let transcript else { return [] }
        if !transcript.paragraphs.isEmpty {
            return TranscriptRunGrouper.expandingInlineSpeakerLines(transcript.paragraphs.map { paragraph in
                let source = transcriptSource(forSpeaker: paragraph.speaker)
                return TranscriptDisplayBubble(
                    id: paragraph.id,
                    source: source,
                    speaker: speakerDisplayName(forLabel: paragraph.speaker),
                    text: paragraph.text,
                    isInterim: false,
                    startSec: paragraph.startSec,
                    endSec: paragraph.endSec,
                    speakerIdx: Self.speakerIdx(fromLabel: paragraph.speaker)
                )
            })
        }

        let fullText = transcript.fullText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !fullText.isEmpty else { return [] }
        return TranscriptRunGrouper.bubbles(fromFullText: fullText)
    }

    // MARK: - Transcript tab (Granola: a tab in the header, not a drawer)

    @ViewBuilder
    private func transcriptTab(proxy: ScrollViewProxy) -> some View {
        VStack(alignment: .leading, spacing: DSSpacing.md) {
            if transcriptSearchVisible {
                transcriptSearchBar(proxy: proxy)
                    .transition(.opacity.combined(with: .move(edge: .top)))
            }
            if !isRecording, !pendingSpeakerSuggestions.isEmpty {
                speakerSuggestionBar
            }
            if isRecording {
                liveTranscriptContent
            } else {
                transcriptContent
            }
            Color.clear
                .frame(height: 1)
                .id("transcript-bottom")
                .background(
                    GeometryReader { geometry in
                        Color.clear.preference(
                            key: TranscriptBottomMaxYKey.self,
                            value: geometry.frame(in: .named(NoteWorkspaceLayout.scrollCoordinateSpace)).maxY
                        )
                    }
                )
        }
        .onChange(of: normalizedTranscriptSearchQuery) { _, _ in
            activeTranscriptSearchIndex = 0
            scrollToActiveTranscriptSearchMatch(proxy: proxy)
        }
        .onChange(of: transcriptSearchMatches.count) { _, count in
            normalizeActiveTranscriptSearchIndex(matchCount: count)
            scrollToActiveTranscriptSearchMatch(proxy: proxy)
        }
        .onChange(of: activeTranscriptSearchIndex) { _, _ in
            scrollToActiveTranscriptSearchMatch(proxy: proxy)
        }
        .onChange(of: viewModel.liveTranscription.segments.count) { _, _ in
            // Follow the live transcript only while the reader is at
            // (or near) the end; scrolled up, they keep their place and
            // the pill brings them back.
            guard isRecording, !transcriptIsAwayFromBottom else { return }
            withAnimation(LoomolaMotion.medium) {
                proxy.scrollTo("transcript-bottom", anchor: .bottom)
            }
        }
        .animation(LoomolaMotion.quick, value: transcriptSearchVisible)
    }

    /// Runs on every scroll tick; writes state only when the answer flips.
    private func refreshTranscriptAwayFromBottom() {
        let away = NoteWorkspaceLayout.isAwayFromBottom(
            distance: scrollMetrics.bottomMaxY - scrollMetrics.viewportHeight
        )
        if away != transcriptAwayFromBottom {
            transcriptAwayFromBottom = away
        }
    }

    /// The pill (and the auto-follow hold-off) only matter while new
    /// text is arriving; a saved transcript reads uncluttered, as in
    /// Granola.
    private var transcriptIsAwayFromBottom: Bool {
        isRecording && transcriptDrawerOpen && transcriptAwayFromBottom
    }

    private func jumpToLatestPill(proxy: ScrollViewProxy) -> some View {
        Button {
            withAnimation(LoomolaMotion.medium) {
                proxy.scrollTo("transcript-bottom", anchor: .bottom)
            }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "arrow.down")
                    .font(.system(size: 11, weight: .semibold))
                Text("Jump to latest")
                    .font(DSFont.Body.sm().weight(.medium))
            }
            .foregroundStyle(DSColor.Text.primary)
            .padding(.horizontal, DSSpacing.md)
            .padding(.vertical, 8)
            .background(Capsule().fill(DSColor.Bg.surfaceRaised))
            .overlay { Capsule().strokeBorder(DSColor.Border.subtle, lineWidth: 1) }
            .dsShadow(.raised)
        }
        .buttonStyle(.plain)
        // ⌘↓ belongs to the text fields (move to end of document); ⌘J is
        // the usual "jump to" chord and no AppKit text view owns it.
        .keyboardShortcut("j", modifiers: .command)
        .help("Scroll to the latest transcript text (⌘J)")
    }

    private var transcriptHeaderControls: some View {
        HStack(spacing: DSSpacing.sm) {
            TranscriptToolbarIconButton(
                icon: "magnifyingglass",
                help: "Find in transcript (⌘F)",
                isActive: transcriptSearchVisible,
                action: toggleTranscriptSearch
            )
            TranscriptToolbarIconButton(
                icon: "slider.horizontal.3",
                help: "Transcription settings",
                isActive: showTranscriptSettings,
                action: { showTranscriptSettings.toggle() }
            )
            .popover(isPresented: $showTranscriptSettings, arrowEdge: .bottom) {
                transcriptSettingsPopover
            }
        }
    }

    /// Granola's transcription-settings popover: microphone + live
    /// transcription. Language lives in Settings → Preferences.
    private var transcriptSettingsPopover: some View {
        VStack(alignment: .leading, spacing: DSSpacing.md) {
            FieldPicker(
                label: "Microphone",
                placeholder: "System default",
                icon: "mic",
                options: viewModel.captureSources.microphones.map {
                    .init(id: $0.id, title: $0.name)
                },
                selection: Binding(
                    get: { viewModel.selectedMicDeviceID },
                    set: { viewModel.setSelectedMicDevice(id: $0) }
                )
            )
            Toggle(
                "Live transcription",
                isOn: Binding(
                    get: { viewModel.liveTranscriptionEnabled },
                    set: { viewModel.setLiveTranscriptionEnabled($0) }
                )
            )
            .toggleStyle(.switch)
            .font(DSFont.Body.md())
            .foregroundStyle(DSColor.Text.primary)
        }
        .padding(DSSpacing.lg)
        .frame(width: 300)
    }

    private var transcriptRecordingStart: Date {
        switch target {
        case .recording: return viewModel.activeAudioRecordingStartedAt ?? Date()
        case .reviewing(let recording): return recording.createdAt
        }
    }

    private func transcriptRunsView(_ bubbles: [TranscriptDisplayBubble]) -> some View {
        LazyVStack(alignment: .leading, spacing: DSSpacing.lg) {
            ForEach(TranscriptRunGrouper.runs(from: bubbles)) { run in
                transcriptRunRow(run)
            }
        }
    }

    /// One speaker run: timestamp in the gutter, speaker label, then
    /// the run's paragraphs as left-aligned bubbles (Granola layout —
    /// no right-aligned "me" side).
    private func transcriptRunRow(_ run: TranscriptRun) -> some View {
        let speaker = run.speaker?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return HStack(alignment: .top, spacing: DSSpacing.sm) {
            Text(run.hasTiming ? TranscriptRunGrouper.gutterLabel(startSec: run.startSec, recordingStart: transcriptRecordingStart) : "")
                .font(DSFont.Body.sm().weight(.regular))
                .foregroundStyle(DSColor.Text.tertiary)
                .monospacedDigit()
                .frame(width: 40, alignment: .trailing)
                .padding(.top, speaker.isEmpty ? 9 : 31)
            VStack(alignment: .leading, spacing: 6) {
                if !speaker.isEmpty {
                    speakerLabel(speaker, idx: run.speakerIdx, slot: TranscriptRunGrouper.colorSlot(for: run))
                }
                ForEach(run.paragraphs) { bubble in
                    transcriptParagraph(bubble)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private static let speakerPalette: [Color] = [
        DSColor.Accent.ai,
        Color(hex: 0x6EA8FE),
        Color(hex: 0xF2A65A),
        Color(hex: 0xE57BB2),
        Color(hex: 0x7DD3C0),
        Color(hex: 0xC4B5FD),
    ]

    @ViewBuilder
    private func speakerLabel(_ speaker: String, idx: Int?, slot: Int) -> some View {
        // Saved transcripts grey out voices nobody has identified yet;
        // live "Speaker N" labels are the only identity there is, so
        // they keep their colour to stay tellable apart. Un-diarized
        // live call text ("Call audio") is nobody in particular, so it
        // must not borrow Speaker 1's colour.
        let isUnknown = speaker == "Unknown speaker"
            || speaker == LiveTranscriptAudioSource.systemAudio.displayName
            || (!isRecording && speaker.hasPrefix("Speaker "))
        let color = isUnknown ? DSColor.Text.tertiary : Self.speakerPalette[slot % Self.speakerPalette.count]
        if !isRecording, let idx {
            // Never-misattribute fallback: any voice the pipeline
            // couldn't identify with evidence stays "Speaker N" — click
            // to say who it is (also works to fix an accepted name).
            // Works with an empty People library: the popover takes a
            // typed name as a one-off label or a new person.
            let presentation = SpeakerLabelPresentation.make(
                name: speaker,
                assignment: activeAssignment(idx: idx)
            )
            Button {
                renamingSpeakerIdx = idx
            } label: {
                HStack(spacing: 3) {
                    if presentation.isUncertain {
                        Image(systemName: "questionmark.circle")
                            .font(.system(size: 9, weight: .semibold))
                    }
                    Text(presentation.text)
                        .font(DSFont.Body.md().weight(.medium))
                    Image(systemName: "chevron.down")
                        .font(.system(size: 7, weight: .semibold))
                        .foregroundStyle(DSColor.Text.tertiary)
                }
                .foregroundStyle(presentation.isUncertain ? DSColor.State.warning : color)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .fixedSize()
            .help(speakerProvenanceHelp(idx: idx))
            .popover(
                isPresented: Binding(
                    get: { renamingSpeakerIdx == idx },
                    set: { if !$0, renamingSpeakerIdx == idx { renamingSpeakerIdx = nil } }
                ),
                arrowEdge: .bottom
            ) {
                SpeakerRenamePopover(
                    currentName: speaker,
                    people: people,
                    attendeeIds: Set(attendeeIds),
                    clearTitle: speakerClearTitle(idx: idx, speaker: speaker),
                    onPick: { row in
                        renamingSpeakerIdx = nil
                        handleSpeakerRename(idx: idx, row: row)
                    },
                    onClear: {
                        renamingSpeakerIdx = nil
                        if isClearableName(idx: idx) {
                            clearSpeakerName(idx: idx)
                        } else {
                            removeSpeakerName(idx: idx)
                        }
                    }
                )
            }
        } else {
            Text(speaker == "Me" ? "You" : speaker)
                .font(DSFont.Body.md().weight(.medium))
                .foregroundStyle(color)
        }
    }

    private func transcriptParagraph(_ bubble: TranscriptDisplayBubble) -> some View {
        let isSearchMatch = transcriptBubbleMatchesSearch(bubble)
        let activeSearchMatch = activeTranscriptSearchMatch
        let isActiveSearchMatch = activeSearchMatch?.bubbleId == bubble.id
        return Text(attributedTranscriptText(for: bubble, activeMatch: activeSearchMatch))
            .font(DSFont.Body.md())
            .lineSpacing(4)
            .textSelection(.enabled)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(DSColor.Bg.surface.opacity(bubble.isInterim ? 0.6 : 1))
            )
            .overlay {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(
                        isActiveSearchMatch ? Color.orange.opacity(0.86) : DSColor.Accent.primary.opacity(0.55),
                        lineWidth: isActiveSearchMatch ? 1.6 : 1.3
                    )
                    .opacity(isSearchMatch ? 1 : 0)
            }
            .frame(maxWidth: 640, alignment: .leading)
            .id(transcriptBubbleScrollId(for: bubble.id))
    }

    private func attributedTranscriptText(
        for bubble: TranscriptDisplayBubble,
        activeMatch: TranscriptSearchMatch?
    ) -> AttributedString {
        var attributed = AttributedString(bubble.text)
        attributed.foregroundColor = bubble.isInterim
            ? DSColor.Text.secondary.opacity(0.85)
            : DSColor.Text.primary.opacity(0.82)

        let query = normalizedTranscriptSearchQuery
        guard !query.isEmpty else { return attributed }

        let ranges = bubble.text.localizedCaseInsensitiveRanges(of: query)
        for (occurrenceIndex, range) in ranges.enumerated() {
            guard let lower = AttributedString.Index(range.lowerBound, within: attributed),
                  let upper = AttributedString.Index(range.upperBound, within: attributed) else {
                continue
            }
            let isActive = activeMatch?.bubbleId == bubble.id &&
                activeMatch?.occurrenceIndex == occurrenceIndex
            attributed[lower..<upper].backgroundColor = isActive
                ? Color.orange.opacity(0.95)
                : DSColor.Accent.primary.opacity(0.26)
            attributed[lower..<upper].foregroundColor = isActive
                ? Color.black.opacity(0.92)
                : DSColor.Text.primary
        }

        return attributed
    }

    private func transcriptBubbleScrollId(for bubbleId: String) -> String {
        "transcript-bubble-\(bubbleId)"
    }

    private var liveTranscriptWordCount: Int {
        let finalWords = viewModel.liveTranscription.segments.reduce(0) { total, segment in
            total + countWords(in: segment.text)
        }
        let interimWords = viewModel.liveTranscription.interimBySource.values.reduce(0) { total, text in
            total + countWords(in: text)
        }
        return finalWords + interimWords
    }

    private func countWords(in text: String) -> Int {
        text.split { $0.isWhitespace || $0.isNewline }.count
    }

    private var normalizedTranscriptSearchQuery: String {
        transcriptSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var transcriptSearchMatches: [TranscriptSearchMatch] {
        let query = normalizedTranscriptSearchQuery
        guard !query.isEmpty else { return [] }

        var matches: [TranscriptSearchMatch] = []
        for bubble in transcriptSearchBubbles {
            let occurrenceCount = bubble.text.localizedCaseInsensitiveRanges(of: query).count
            guard occurrenceCount > 0 else { continue }
            for occurrenceIndex in 0..<occurrenceCount {
                matches.append(
                    TranscriptSearchMatch(
                        bubbleId: bubble.id,
                        occurrenceIndex: occurrenceIndex
                    )
                )
            }
        }
        return matches
    }

    private var transcriptSearchBubbles: [TranscriptDisplayBubble] {
        if isRecording {
            return liveTranscriptBubbles
        }
        return savedTranscriptBubbles
    }

    private var activeTranscriptSearchMatch: TranscriptSearchMatch? {
        let matches = transcriptSearchMatches
        guard !matches.isEmpty else { return nil }
        return matches[min(activeTranscriptSearchIndex, matches.count - 1)]
    }

    private var activeTranscriptSearchOrdinal: Int {
        let count = transcriptSearchMatches.count
        guard count > 0 else { return 0 }
        return min(activeTranscriptSearchIndex, count - 1) + 1
    }

    private func transcriptBubbleMatchesSearch(_ bubble: TranscriptDisplayBubble) -> Bool {
        let query = normalizedTranscriptSearchQuery
        guard !query.isEmpty else { return false }
        return bubble.text.localizedCaseInsensitiveContains(query)
    }

    private func normalizeActiveTranscriptSearchIndex(matchCount: Int? = nil) {
        let count = matchCount ?? transcriptSearchMatches.count
        if count == 0 {
            activeTranscriptSearchIndex = 0
        } else if activeTranscriptSearchIndex >= count {
            activeTranscriptSearchIndex = count - 1
        } else if activeTranscriptSearchIndex < 0 {
            activeTranscriptSearchIndex = 0
        }
    }

    private func moveTranscriptSearchSelection(delta: Int, proxy: ScrollViewProxy) {
        let count = transcriptSearchMatches.count
        guard count > 0 else { return }
        activeTranscriptSearchIndex = (activeTranscriptSearchIndex + delta + count) % count
        scrollToActiveTranscriptSearchMatch(proxy: proxy)
        transcriptSearchFocused = true
    }

    private func scrollToActiveTranscriptSearchMatch(proxy: ScrollViewProxy) {
        guard let match = activeTranscriptSearchMatch else { return }
        DispatchQueue.main.async {
            withAnimation(LoomolaMotion.medium) {
                proxy.scrollTo(transcriptBubbleScrollId(for: match.bubbleId), anchor: .center)
            }
        }
    }

    private func openTranscriptSearch() {
        if !transcriptDrawerOpen {
            transcriptDrawerOpen = true
            if !isRecording, transcript == nil, !loadingTranscript {
                loadTranscript()
            }
        }
        transcriptSearchVisible = true
        normalizeActiveTranscriptSearchIndex()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
            transcriptSearchFocused = true
        }
    }

    private func toggleTranscriptSearch() {
        if transcriptSearchVisible {
            transcriptSearchVisible = false
            transcriptSearchQuery = ""
            activeTranscriptSearchIndex = 0
            transcriptSearchFocused = false
        } else {
            openTranscriptSearch()
        }
    }

    private func transcriptSource(forSpeaker speaker: String?) -> LiveTranscriptAudioSource? {
        guard transcript?.provider == "deepgram-live" else { return nil }
        switch speaker {
        case "Speaker 1": return .microphone
        case "Speaker 2": return .systemAudio
        default: return nil
        }
    }

    // MARK: - Attachment preview overlay

    /// Quick-Look-style fullscreen overlay anchored to the workspace
    /// panel. Click outside the image (or the close button) dismisses.
    private func attachmentPreviewOverlay(_ attachment: NoteAttachmentDTO) -> some View {
        ZStack {
            Color.black.opacity(0.78)
                .ignoresSafeArea()
                .contentShape(Rectangle())
                .onTapGesture { previewedAttachment = nil }

            if let url = URL(string: attachment.url) {
                AsyncImage(url: url) { phase in
                    switch phase {
                    case .success(let image):
                        image
                            .resizable()
                            .aspectRatio(contentMode: .fit)
                            .padding(DSSpacing.xl)
                    case .failure:
                        Text("Couldn't load image")
                            .foregroundStyle(.white)
                    default:
                        ProgressView().tint(.white)
                    }
                }
            }

            // Top-right close button. White-on-translucent so it's
            // visible against any image.
            VStack {
                HStack {
                    Spacer()
                    Button(action: { previewedAttachment = nil }) {
                        Image(systemName: "xmark")
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(.white)
                            .frame(width: 28, height: 28)
                            .background(Circle().fill(.black.opacity(0.5)))
                    }
                    .buttonStyle(.plain)
                    .padding(.top, DSSpacing.md)
                    .padding(.trailing, DSSpacing.md)
                }
                Spacer()
            }
        }
    }

    // MARK: - Lifecycle

    // MARK: - Drop target overlay

    /// Granola-shape "Attach images" overlay that appears while the
    /// user is dragging a file over the body. Centered camera-stack
    /// glyph with a headline + subhead beneath.
    private var dropTargetOverlay: some View {
        ZStack {
            DSColor.Bg.canvas.opacity(0.92)
                .ignoresSafeArea()
            VStack(spacing: DSSpacing.sm) {
                Image(systemName: "photo.on.rectangle.angled")
                    .font(.system(size: 56, weight: .light))
                    .foregroundStyle(DSColor.Text.tertiary)
                    .padding(.bottom, 4)
                Text("Attach images")
                    .font(DSFont.Display.lg())
                    .foregroundStyle(DSColor.Text.primary)
                Text("Enhance your notes with visual context")
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.secondary)
            }
        }
    }

    // MARK: - Attachments strip

    /// Bottom-of-body row showing attached image thumbnails plus a
    /// "Attached images" header. Granola pattern: a small paperclip
    /// glyph + label, then a row of 64×48 rounded thumbs that
    /// expand to a preview on click (preview is a future polish).
    private var attachmentsStrip: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 4) {
                Image(systemName: "paperclip")
                    .font(.system(size: 11, weight: .medium))
                Text("Attached images")
                    .font(DSFont.Body.sm())
            }
            .foregroundStyle(DSColor.Text.secondary)

            HStack(spacing: 8) {
                ForEach(handAttachedImages) { attachment in
                    AttachmentThumbnail(
                        attachment: attachment,
                        onOpen: { previewedAttachment = attachment },
                        onRemove: {
                            Task { await removeAttachment(attachment) }
                        }
                    )
                }
                if uploadingCount > 0 {
                    UploadingThumbnailPlaceholder()
                }
                Spacer()
            }
        }
        .padding(.top, DSSpacing.md)
    }

    private var handAttachedImages: [NoteAttachmentDTO] {
        attachments.filter { !$0.isMeetingScreenshot }
    }

    /// Frames saved from the meeting window during the recording, oldest first.
    private var meetingScreenshots: [NoteAttachmentDTO] {
        attachments
            .filter(\.isMeetingScreenshot)
            .sorted { ($0.offsetMs ?? 0) < ($1.offsetMs ?? 0) }
    }

    /// A recording can leave dozens of these, so the row scrolls sideways
    /// instead of wrapping. Each thumb carries its time into the recording;
    /// hovering shows what was on screen.
    private var meetingScreenshotsStrip: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 4) {
                Image(systemName: "rectangle.on.rectangle")
                    .font(.system(size: 11, weight: .medium))
                Text("Meeting screenshots")
                    .font(DSFont.Body.sm())
            }
            .foregroundStyle(DSColor.Text.secondary)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 8) {
                    ForEach(meetingScreenshots) { screenshot in
                        VStack(spacing: 3) {
                            AttachmentThumbnail(
                                attachment: screenshot,
                                onOpen: { previewedAttachment = screenshot },
                                onRemove: {
                                    Task { await removeAttachment(screenshot) }
                                }
                            )
                            if let label = screenshot.offsetLabel {
                                Text(label)
                                    .font(DSFont.Body.sm())
                                    .monospacedDigit()
                                    .foregroundStyle(DSColor.Text.secondary)
                            }
                        }
                    }
                }
                .padding(.vertical, 2)
            }
        }
        .padding(.top, DSSpacing.md)
    }

    // MARK: - Toast

    /// Bottom-anchored feedback pill. Auto-dismisses after ~2.5s.
    private func attachmentToast(message: String, tone: WorkspaceToastTone) -> some View {
        HStack(spacing: 8) {
            Image(systemName: tone.icon)
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(tone.tint)
            Text(message)
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.primary)
        }
        .padding(.horizontal, DSSpacing.lg)
        .padding(.vertical, 10)
        .background(
            Capsule().fill(DSColor.Bg.surfaceRaised)
        )
        .overlay {
            Capsule().strokeBorder(DSColor.Border.subtle, lineWidth: 1)
        }
        .dsShadow(.raised)
    }

    // MARK: - Drop handling

    /// Validates and uploads each dropped image. Returns true to
    /// signal SwiftUI we accepted the drop (drives the green "+"
    /// indicator on the macOS drag cursor).
    private func handleDrop(providers: [NSItemProvider]) -> Bool {
        guard let noteId else { return false }
        var accepted = 0
        for provider in providers {
            let typeIdentifier: String
            if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                typeIdentifier = UTType.fileURL.identifier
            } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                typeIdentifier = UTType.image.identifier
            } else {
                continue
            }
            accepted += 1
            uploadingCount += 1
            provider.loadItem(forTypeIdentifier: typeIdentifier, options: nil) { item, _ in
                let resolvedURL: URL? = {
                    if let url = item as? URL { return url }
                    if let data = item as? Data {
                        return URL(dataRepresentation: data, relativeTo: nil)
                    }
                    return nil
                }()
                Task { @MainActor in
                    defer { uploadingCount = max(0, uploadingCount - 1) }
                    guard let url = resolvedURL else {
                        showToast(message: "Couldn't read dropped file", tone: .error)
                        return
                    }
                    await uploadAttachment(noteId: noteId, fileURL: url)
                }
            }
        }
        return accepted > 0
    }

    /// Optimistic remove: drops from local list immediately so the
    /// thumbnail disappears, then DELETEs server-side. On failure,
    /// restores from snapshot and surfaces a toast.
    private func removeAttachment(_ attachment: NoteAttachmentDTO) async {
        guard let backend = viewModel.backendClient, let noteId else { return }
        let snapshot = attachments
        attachments.removeAll(where: { $0.id == attachment.id })
        if previewedAttachment?.id == attachment.id { previewedAttachment = nil }
        do {
            try await backend.deleteNoteAttachment(
                mediaId: noteId,
                attachmentId: attachment.id
            )
            showToast(message: "Attachment removed")
        } catch {
            attachments = snapshot
            showToast(message: "Couldn't remove attachment", tone: .error)
        }
    }

    private func uploadAttachment(noteId: String, fileURL: URL) async {
        guard let backend = viewModel.backendClient else { return }
        do {
            let attachment = try await backend.uploadNoteAttachment(
                mediaId: noteId,
                fileURL: fileURL
            )
            attachments.append(attachment)
            showToast(message: "File attached to note")
        } catch {
            let message = BackendClient.attachmentUploadFailureMessage(
                error,
                filename: fileURL.lastPathComponent
            )
            showToast(message: message, tone: .error)
        }
    }

    private func showToast(message: String, tone: WorkspaceToastTone = .success) {
        toastMessage = message
        toastTone = tone
        let token = message
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            // Only clear if no newer toast replaced it.
            if toastMessage == token {
                toastMessage = nil
            }
        }
    }

    private var transcriptTextForCopy: String {
        if isRecording {
            return viewModel.liveTranscription
                .snapshot(includeInterim: true)
                .fullText
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard let transcript else { return "" }
        if !transcript.paragraphs.isEmpty {
            return transcript.paragraphs
                .map { paragraph in
                    let speakerPrefix = paragraph.speaker.map { "\($0): " } ?? ""
                    return "\(speakerPrefix)\(paragraph.text)"
                }
                .joined(separator: "\n\n")
        }
        return transcript.fullText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var currentTranscriptFingerprint: String {
        if isRecording {
            return viewModel.liveTranscription
                .snapshot(includeInterim: true)
                .fullText
                .trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard let transcript else { return "" }
        return transcriptFingerprint(from: transcript)
    }

    private func transcriptFingerprint(from response: NoteTranscriptResponse) -> String {
        let paragraphText = response.paragraphs
            .map { paragraph in
                [
                    paragraph.speaker ?? "",
                    String(format: "%.2f", paragraph.startSec),
                    paragraph.text.trimmingCharacters(in: .whitespacesAndNewlines),
                ].joined(separator: "|")
            }
            .joined(separator: "\n")
        let normalized = paragraphText.isEmpty ? response.fullText : paragraphText
        return normalized.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func rememberGeneratedTranscript(fingerprint: String? = nil) {
        notesGeneratedForCurrentTranscript = true
        transcriptUpdatedAfterGeneration = false
        lastGeneratedTranscriptFingerprint = fingerprint ?? currentTranscriptFingerprint
    }

    private func markTranscriptUpdatedAfterGenerationIfNeeded() {
        guard notesGeneratedForCurrentTranscript else { return }
        guard enhanceStatus != .running else { return }
        guard let lastGeneratedTranscriptFingerprint else { return }

        let current = currentTranscriptFingerprint
        guard !current.isEmpty else { return }
        transcriptUpdatedAfterGeneration = current != lastGeneratedTranscriptFingerprint
    }

    private func loadTranscript() {
        guard case .reviewing(let recording) = target else { return }
        guard let backend = viewModel.backendClient else { return }
        guard !loadingTranscript else { return }

        loadingTranscript = true
        transcriptError = nil

        Task { @MainActor in
            do {
                let response = try await backend.getNoteTranscript(mediaId: recording.id)
                let versionChanged = response.transcriptVersion != transcript?.transcriptVersion
                transcript = response
                if versionChanged {
                    // New voice numbering: the names on screen belong to the
                    // old transcript. Drop them and fetch names for this one.
                    speakerAssignments = []
                    await reloadSpeakerAssignments(recordingId: recording.id, backend: backend)
                }
                clearTranscriptWaitingStateIfReady(response)
                if notesGeneratedForCurrentTranscript {
                    rememberGeneratedTranscript(fingerprint: transcriptFingerprint(from: response))
                }
                loadingTranscript = false
            } catch {
                transcriptError = "Transcript isn't ready yet."
                loadingTranscript = false
            }
        }
    }

    /// Granola-style speaker identification bar: names came from the
    /// calendar-attendee match (G-M13 + Stage 11), the transcript below
    /// already previews them, and one click makes them stick.
    private var speakerSuggestionBar: some View {
        HStack(spacing: DSSpacing.sm) {
            Image(systemName: "sparkles")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(DSColor.Accent.primary)
            Text(speakerSuggestionSummary)
                .font(DSFont.Body.sm())
                .foregroundStyle(DSColor.Text.secondary)
                .lineLimit(1)
                .help(speakerSuggestionEvidenceHelp)
            Spacer()
            if applyingSpeakerSuggestions {
                ProgressView()
                    .controlSize(.small)
            } else {
                Button("Apply names") {
                    applyAllSpeakerSuggestions()
                }
                .buttonStyle(.plain)
                .font(DSFont.Body.sm().weight(.medium))
                .foregroundStyle(DSColor.Accent.primary)
                IconButton(icon: "xmark", size: 20) {
                    dismissAllSpeakerSuggestions()
                }
                .help("Dismiss suggested names")
            }
        }
        .padding(.horizontal, DSSpacing.md)
        .padding(.vertical, DSSpacing.xs)
        .background(
            RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                .fill(DSColor.Accent.primary.opacity(0.08))
        )
    }

    private var speakerSuggestionSummary: String {
        let names = pendingSpeakerSuggestions.compactMap(personName(for:))
        guard !names.isEmpty else { return "Speaker names suggested" }
        return "Suggested speakers: \(names.joined(separator: ", "))"
    }

    /// Hover detail: the verbatim transcript quotes behind LLM
    /// attributions — the user can judge the evidence before applying.
    private var speakerSuggestionEvidenceHelp: String {
        let lines = pendingSpeakerSuggestions.compactMap { suggestion -> String? in
            guard let name = personName(for: suggestion),
                  let evidence = suggestion.suggestionEvidence,
                  !evidence.isEmpty
            else { return nil }
            return "\(name): “\(evidence)”"
        }
        return lines.isEmpty
            ? "Matched from the calendar attendee list"
            : lines.joined(separator: "\n")
    }

    private var distinctSavedSpeakerCount: Int {
        guard let transcript else { return 0 }
        return Set(transcript.paragraphs.compactMap(\.speaker)).count
    }

    /// A multi-voice note with no attendees can never get speaker
    /// suggestions — the worker skips without an attendee list. Point at
    /// the link-event path that feeds it instead of failing silently.
    private var speakerIdentifyNudgeText: String? {
        guard !isRecording,
              case .reviewing = target,
              attendeeIds.isEmpty,
              pendingSpeakerSuggestions.isEmpty,
              distinctSavedSpeakerCount > 1
        else { return nil }
        return "\(distinctSavedSpeakerCount) voices in this call — link its calendar event to identify speakers"
    }

    private func speakerIdentifyNudge(_ text: String) -> some View {
        HStack(spacing: DSSpacing.sm) {
            Image(systemName: "person.crop.circle.badge.questionmark")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(DSColor.Text.secondary)
            Text(text)
                .font(DSFont.Body.sm())
                .foregroundStyle(DSColor.Text.secondary)
                .lineLimit(1)
            Spacer()
            Button("Link event") {
                showCalendarPopover = true
            }
            .buttonStyle(.plain)
            .font(DSFont.Body.sm().weight(.medium))
            .foregroundStyle(DSColor.Accent.primary)
        }
        .padding(.horizontal, DSSpacing.md)
        .padding(.vertical, DSSpacing.xs)
        .background(
            RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                .fill(DSColor.Bg.surface)
        )
        .overlay(
            RoundedRectangle(cornerRadius: DSRadius.md, style: .continuous)
                .strokeBorder(DSColor.Border.subtle, lineWidth: 1)
        )
    }

    private func loadSpeakerAssignments() {
        guard case .reviewing(let recording) = target else { return }
        guard let backend = viewModel.backendClient else { return }
        Task { @MainActor in
            await reloadSpeakerAssignments(recordingId: recording.id, backend: backend)
        }
    }

    /// Names are always requested FOR the transcript on screen, and a
    /// response that arrives after the transcript changed is discarded —
    /// otherwise names computed for one transcript's voice numbering could
    /// land on another's (the live → batch swap).
    private func reloadSpeakerAssignments(recordingId: String, backend: BackendClient) async {
        let requested = transcript?.transcriptVersion
        guard let list = try? await backend.speakerAssignments(mediaId: recordingId, transcriptVersion: requested) else { return }
        guard transcript?.transcriptVersion == requested else { return }
        speakerAssignments = list
    }

    /// Notes opened from search arrive with a slim DTO (no attendees,
    /// folder, or calendar event) and Recent rows can be stale — the pills
    /// were rendering that missing data as truth ("Me" with attendees on
    /// the server). Always re-hydrate from the server on open.
    private func hydrateWorkspaceContext(recordingId: String) {
        guard let backend = viewModel.backendClient else { return }
        Task { @MainActor in
            guard let context = try? await backend.recordingWorkspaceContext(recordingId: recordingId) else { return }
            attendeeIds = context.attendees.map(\.id)
            attendeeNameFallbacks = Dictionary(
                uniqueKeysWithValues: context.attendees.map { ($0.id, $0.name) }
            )
            if let eventTitle = context.calendarEventTitle {
                linkedCalendarEventTitle = eventTitle
            }
            if let folder = context.folder, reviewFolderId == nil {
                reviewFolderId = folder.id
                reviewFolderName = folder.name
            }
        }
    }

    /// Pending G-M13 suggestions that can be applied in one click
    /// (have a resolved person; not dismissed).
    private var pendingSpeakerSuggestions: [SpeakerAssignmentDTO] {
        speakerAssignments
            .filter { $0.isSuggestion && $0.dismissedAt == nil && $0.personId != nil }
            .sorted { $0.speakerIdx < $1.speakerIdx }
    }

    private func personName(for assignment: SpeakerAssignmentDTO) -> String? {
        if let override = assignment.displayLabelOverride, !override.isEmpty {
            return override
        }
        guard let personId = assignment.personId else { return nil }
        return people.first(where: { $0.id == personId })?.displayName
    }

    static func speakerIdx(fromLabel label: String?) -> Int? {
        guard let label,
              label.hasPrefix("Speaker "),
              let number = Int(label.dropFirst("Speaker ".count))
        else { return nil }
        return number - 1
    }

    /// Maps a batch transcript's "Speaker N" label to an assigned or
    /// suggested person name. Live-provider transcripts keep their
    /// mic/system source mapping.
    private func speakerDisplayName(forLabel label: String?) -> String? {
        if let source = transcriptSource(forSpeaker: label) {
            return source.displayName
        }
        guard let idx = Self.speakerIdx(fromLabel: label) else { return label }
        guard let assignment = speakerAssignments.first(where: {
            $0.speakerIdx == idx && $0.dismissedAt == nil
        }), let name = personName(for: assignment) else {
            return label
        }
        return name
    }

    private func assignSpeaker(idx: Int, personId: String) {
        guard case .reviewing(let recording) = target,
              let backend = viewModel.backendClient
        else { return }
        // The transcript the user clicked on — captured now, before any
        // refresh can swap it under this task.
        let shownVersion = transcript?.transcriptVersion
        Task { @MainActor in
            do {
                try await backend.assignSpeaker(
                    mediaId: recording.id,
                    speakerIdx: idx,
                    personId: personId,
                    transcriptVersion: shownVersion
                )
                await reloadSpeakerAssignments(recordingId: recording.id, backend: backend)
                showToast(message: "Speaker assigned")
            } catch BackendClientError.badStatus(let statusCode, _, _) where statusCode == 409 {
                // The final transcript replaced the one on screen and the
                // voices were re-numbered: reload instead of mislabeling.
                loadTranscript()
                loadSpeakerAssignments()
                showToast(message: "Transcript updated — pick the speaker again", tone: .warning)
            } catch {
                showToast(message: "Couldn't assign speaker", tone: .error)
            }
        }
    }

    /// A hand-made name (picked person or one-off label) that is neither
    /// a suggestion nor an auto-applied one — removable, not "dismissed".
    private func isManualName(idx: Int) -> Bool {
        guard let assignment = activeAssignment(idx: idx), !assignment.isSuggestion else { return false }
        return assignment.autoApplied != true && assignment.needsReview != true
    }

    private func speakerClearTitle(idx: Int, speaker: String) -> String? {
        if isClearableName(idx: idx) { return "Not \(speaker)" }
        if isManualName(idx: idx) { return "Remove name" }
        return nil
    }

    private func handleSpeakerRename(idx: Int, row: SpeakerRenameRow) {
        switch row {
        case .person(let person):
            assignSpeaker(idx: idx, personId: person.id)
        case .labelOnly(let label):
            labelSpeaker(idx: idx, label: label)
        case .createPerson(let name):
            createPersonAndAssign(idx: idx, name: name)
        }
    }

    private func labelSpeaker(idx: Int, label: String) {
        guard case .reviewing(let recording) = target,
              let backend = viewModel.backendClient
        else { return }
        let shownVersion = transcript?.transcriptVersion
        Task { @MainActor in
            do {
                try await backend.labelSpeaker(
                    mediaId: recording.id,
                    speakerIdx: idx,
                    label: label,
                    transcriptVersion: shownVersion
                )
                await reloadSpeakerAssignments(recordingId: recording.id, backend: backend)
                showToast(message: "Labeled as \(label)")
            } catch BackendClientError.badStatus(let statusCode, _, _) where statusCode == 409 {
                loadTranscript()
                loadSpeakerAssignments()
                showToast(message: "Transcript updated — pick the speaker again", tone: .warning)
            } catch {
                showToast(message: "Couldn't label speaker", tone: .error)
            }
        }
    }

    /// Adds the typed name to People (so later calls can suggest them),
    /// then names this voice as them.
    private func createPersonAndAssign(idx: Int, name: String) {
        guard let backend = viewModel.backendClient else { return }
        Task { @MainActor in
            do {
                let person = try await backend.createPerson(displayName: name, email: nil)
                if !people.contains(where: { $0.id == person.id }) {
                    people.append(person)
                }
                assignSpeaker(idx: idx, personId: person.id)
            } catch {
                showToast(message: "Couldn't add \(name) to People", tone: .error)
            }
        }
    }

    private func removeSpeakerName(idx: Int) {
        guard case .reviewing(let recording) = target,
              let backend = viewModel.backendClient
        else { return }
        let previous = speakerAssignments
        let shownVersion = transcript?.transcriptVersion ?? activeAssignment(idx: idx)?.transcriptVersion
        speakerAssignments = speakerAssignments.filter { $0.speakerIdx != idx }
        Task { @MainActor in
            do {
                try await backend.removeSpeakerAssignment(
                    mediaId: recording.id,
                    speakerIdx: idx,
                    transcriptVersion: shownVersion
                )
                await reloadSpeakerAssignments(recordingId: recording.id, backend: backend)
            } catch BackendClientError.badStatus(let statusCode, _, _) where statusCode == 409 {
                speakerAssignments = previous
                loadTranscript()
                loadSpeakerAssignments()
                showToast(message: "Transcript updated — try again", tone: .warning)
            } catch {
                speakerAssignments = previous
                showToast(message: "Couldn't remove the name", tone: .error)
            }
        }
    }

    private func applyAllSpeakerSuggestions() {
        guard case .reviewing(let recording) = target,
              let backend = viewModel.backendClient,
              !applyingSpeakerSuggestions
        else { return }
        let pending = pendingSpeakerSuggestions
        guard !pending.isEmpty else { return }
        applyingSpeakerSuggestions = true
        Task { @MainActor in
            defer { applyingSpeakerSuggestions = false }
            var applied = 0
            var refused = 0
            var failed = 0
            for suggestion in pending {
                guard let personId = suggestion.personId else { continue }
                do {
                    try await backend.acceptSpeakerSuggestion(
                        recordingId: recording.id,
                        speakerIdx: suggestion.speakerIdx,
                        personId: personId,
                        // Bound to the suggestion as shown: if the server
                        // has replaced its transcript, it refuses.
                        transcriptVersion: suggestion.transcriptVersion ?? transcript?.transcriptVersion
                    )
                    applied += 1
                } catch BackendClientError.badStatus(let statusCode, _, _) where statusCode == 409 {
                    // The suggestion changed (accepted elsewhere, recomputed,
                    // or its transcript was replaced) — not applied.
                    refused += 1
                } catch {
                    failed += 1
                }
            }
            if refused > 0 { loadTranscript() }
            await reloadSpeakerAssignments(recordingId: recording.id, backend: backend)
            if failed > 0 {
                showToast(message: "Couldn't apply \(failed) name\(failed == 1 ? "" : "s") — try again", tone: .error)
            } else if refused > 0 {
                showToast(message: "Some names changed since — check the updated suggestions", tone: .warning)
            } else {
                showToast(message: applied > 0 ? "Speaker names applied" : "Names were already applied")
            }
        }
    }

    private func activeAssignment(idx: Int) -> SpeakerAssignmentDTO? {
        speakerAssignments.first { $0.speakerIdx == idx && $0.dismissedAt == nil }
    }

    /// Auto-applied names (capture evidence) and names flagged for review
    /// can be cleared in one click — the undo for applying without a
    /// confirmation step.
    private func isClearableName(idx: Int) -> Bool {
        guard let assignment = activeAssignment(idx: idx), !assignment.isSuggestion else { return false }
        return assignment.autoApplied == true || assignment.needsReview == true
    }

    private func speakerProvenanceHelp(idx: Int) -> String {
        guard let assignment = activeAssignment(idx: idx) else { return "Say who this is" }
        if assignment.needsReview == true {
            return "Check this name — the final transcript re-numbered the voices"
        }
        guard assignment.autoApplied == true else { return "Change who this is" }
        switch assignment.suggestionConfidence {
        case "self_via_mic_capture", "self_via_source_channel":
            return "Named from your microphone — click to change"
        case "remote_via_single_voice":
            return "Named from the calendar invite (the only other voice) — click to change"
        default:
            return "Named automatically — click to change"
        }
    }

    private func clearSpeakerName(idx: Int) {
        guard case .reviewing(let recording) = target,
              let backend = viewModel.backendClient
        else { return }
        let previous = speakerAssignments
        // "Not <name>" is said about the transcript on screen (a stale row is
        // shown over it as needs-review), so that is the version to name.
        let shownVersion = transcript?.transcriptVersion ?? activeAssignment(idx: idx)?.transcriptVersion
        let shownPersonId = activeAssignment(idx: idx)?.personId
        speakerAssignments = speakerAssignments.filter { $0.speakerIdx != idx }
        Task { @MainActor in
            do {
                try await backend.dismissSpeakerSuggestion(
                    recordingId: recording.id,
                    speakerIdx: idx,
                    personId: shownPersonId,
                    transcriptVersion: shownVersion
                )
            } catch {
                speakerAssignments = previous
                showToast(message: "Couldn't clear the name", tone: .error)
            }
        }
    }

    private func dismissAllSpeakerSuggestions() {
        guard case .reviewing(let recording) = target,
              let backend = viewModel.backendClient
        else { return }
        let pending = pendingSpeakerSuggestions
        // Optimistic: hide the bar immediately.
        speakerAssignments = speakerAssignments.filter { !$0.isSuggestion }
        Task { @MainActor in
            var notDismissed = 0
            for suggestion in pending {
                do {
                    try await backend.dismissSpeakerSuggestion(
                        recordingId: recording.id,
                        speakerIdx: suggestion.speakerIdx,
                        personId: suggestion.personId,
                        transcriptVersion: suggestion.transcriptVersion
                    )
                } catch {
                    notDismissed += 1
                }
            }
            if notDismissed > 0 {
                // A refusal (the suggestion changed) or a network failure:
                // show what's really there instead of a false "dismissed".
                await reloadSpeakerAssignments(recordingId: recording.id, backend: backend)
                showToast(message: "Some suggestions couldn't be dismissed — showing the latest", tone: .warning)
            }
        }
    }

    private func copyTranscript() {
        let text = transcriptTextForCopy
        guard !text.isEmpty else { return }
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
        showToast(message: isRecording ? "Live transcript copied" : "Transcript copied")
    }

    private func handleAppear() {
        notesGeneratedForCurrentTranscript = false
        transcriptUpdatedAfterGeneration = false
        lastGeneratedTranscriptFingerprint = nil
        reviewActionItems = []
        showFeedbackBar = false
        // A note that just stopped shows the progress card at once;
        // the status fetch below decides whether to generate.
        if case .reviewing(let recording) = target, recording.status == "uploading" {
            awaitingStopTranscript = true
        } else {
            awaitingStopTranscript = false
        }

        // Auto-focus the body editor so the user can start typing
        // immediately — Granola does this. Slight delay so the
        // SwiftUI focus system has time to wire up after appear.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) {
            bodyFocused = true
        }
        // Fetch attachments for whichever note is loaded. For
        // recording mode the active recording's id; for reviewing
        // the clicked recording's id. Both populate the bottom
        // attachments strip on first paint.
        if let noteId {
            Task {
                if let backend = viewModel.backendClient {
                    if let list = try? await backend.listPeople() {
                        await MainActor.run { people = list }
                    }
                    if let response = try? await backend.listNoteTemplates() {
                        await MainActor.run { noteTemplates = response.templates }
                    }
                    if case .recording = target,
                       let note = try? await backend.getNote(mediaId: noteId),
                       let templateId = note.templateId {
                        await MainActor.run { selectedTemplateId = templateId }
                    }
                    if let list = try? await backend.listNoteAttachments(mediaId: noteId) {
                        await MainActor.run { attachments = list }
                    }
                }
            }
        }
        switch target {
        case .recording:
            attendeeIds = []
            attendeeNameFallbacks = [:]
            // The backend calendar attachment is intentionally best-effort
            // and asynchronous. Hydrate the visible pill directly from
            // EventKit so an in-progress note shows its meeting immediately
            // instead of saying "No calendar event" until it is reopened.
            linkedCalendarEventTitle = CalendarAttendeeService.shared
                .matchedMeeting()?
                .event
                .title
        case .reviewing(let recording):
            reviewTitle = recording.title
            reviewMediaStatus = nil
            reviewFolderId = recording.folderId
            reviewFolderName = recording.folderName
            linkedCalendarEventTitle = recording.calendarEventTitle
            attendeeIds = recording.attendees.map(\.id)
            attendeeNameFallbacks = Dictionary(
                uniqueKeysWithValues: recording.attendees.map { ($0.id, $0.name) }
            )
            reviewBody = ""
            enhancedBody = ""
            showEnhanced = false
            folderSuggestionHandled = false
            speakerAssignments = []
            loadingBody = true
            loadTranscript()
            loadSpeakerAssignments()
            hydrateWorkspaceContext(recordingId: recording.id)
            Task {
                if let backend = viewModel.backendClient {
                    do {
                        let note = try await backend.getNote(mediaId: recording.id)
                        let enhancement = try? await backend.getEnhancementStatus(mediaId: recording.id)
                        await MainActor.run {
                            let savedBody = note.body ?? ""
                            let generatedRaw =
                                enhancement?.generationStatus == "complete"
                                ? enhancement?.summary?.trimmingCharacters(in: .whitespacesAndNewlines)
                                : nil
                            let generatedBody = generatedRaw
                                .map(MarkdownDisplayNormalizer.normalizeGeneratedNotes)?
                                .trimmingCharacters(in: .whitespacesAndNewlines)
                            // Raw notes stay in the editable pane; the
                            // enhanced version gets its own read-only pane
                            // (Granola's "My notes / Enhanced" split).
                            // Default to Enhanced when it exists — that's
                            // the note you usually came back to read.
                            reviewBody = savedBody
                            reviewLastSaved = savedBody
                            enhancedBody = generatedBody ?? ""
                            showEnhanced = !(generatedBody ?? "").isEmpty
                            if let templateId = note.templateId {
                                selectedTemplateId = templateId
                            }
                            if let enhancement {
                                reviewActionItems = enhancement.actionItems ?? []
                                if enhancement.generationStatus == "complete" {
                                    notesGeneratedForCurrentTranscript = true
                                    if let transcript {
                                        rememberGeneratedTranscript(fingerprint: transcriptFingerprint(from: transcript))
                                    }
                                }
                                applyEnhanceDecision(enhancement, recording: recording)
                            }
                            loadingBody = false
                        }
                    } catch {
                        await MainActor.run {
                            loadingBody = false
                        }
                    }
                }
            }
        }
        todayEvents = CalendarAttendeeService.shared.eventsToday(now: eventPickerReferenceDate)
    }

    // MARK: - AI enhance

    private func clearTranscriptWaitingStateIfReady(_ response: NoteTranscriptResponse) {
        guard !response.fullText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return
        }
        guard enhanceStatus == .failed, enhanceFailureIsRetryable == false else {
            transcriptRetryAvailable = false
            transcriptRetrying = false
            return
        }

        enhanceStatus = .idle
        enhanceFailureMessage = nil
        enhanceFailureIsRetryable = true
        transcriptRetryAvailable = false
        transcriptRetrying = false
    }

    private func applyEnhancementReadiness(_ status: EnhanceStatusResponse) {
        reviewMediaStatus = status.mediaStatus
        guard status.transcriptReady == false else {
            transcriptLiveOnly = EnhanceTrigger.offersLiveTranscriptRetry(
                transcriptState: status.transcriptState,
                canRetryTranscript: status.canRetryTranscript,
                mediaStatus: status.mediaStatus
            )
            if enhanceStatus == .failed, enhanceFailureIsRetryable == false {
                enhanceStatus = .idle
                enhanceFailureMessage = nil
                enhanceFailureIsRetryable = true
            }
            transcriptRetryAvailable = false
            transcriptRetrying = false
            return
        }

        enhanceStatus = .failed
        enhanceFailureIsRetryable = false
        transcriptRetryAvailable = false
        transcriptLiveOnly = false
        if status.canRetryTranscript == true {
            transcriptRetryAvailable = true
            enhanceFailureMessage = transcriptRecoveryMessage(
                failureReason: status.failureReason,
                transcriptState: status.transcriptState
            )
        } else if status.mediaStatus == "failed" {
            enhanceFailureMessage = "Recover upload first"
        } else if status.mediaStatus == "uploading" || status.mediaStatus == "transcribing" {
            enhanceFailureMessage = "Waiting for transcript"
        } else if (status.transcriptTextLength ?? 0) == 0 {
            enhanceFailureMessage = "No speech detected"
        } else {
            enhanceFailureMessage = "Waiting for transcript"
        }
    }

    private func handleEnhanceStartFailure(_ error: Error) {
        enhanceStatus = .failed
        enhanceFailureIsRetryable = true

        if RecorderViewModel.isAuthRefreshFailure(error) {
            enhanceFailureMessage = "Sign in again"
            enhanceFailureIsRetryable = false
            transcriptRetryAvailable = false
            showToast(message: "Session expired. Transcript is saved locally; sign in again.", tone: .error)
            return
        }

        if let backendError = error as? BackendClientError {
            switch backendError.apiErrorCode {
            case .some("transcript_not_ready"):
                if isRecording {
                    enhanceFailureMessage = "No transcript yet"
                    enhanceFailureIsRetryable = true
                    transcriptRetryAvailable = false
                    showToast(message: "Live transcript is still warming up", tone: .warning)
                    return
                }
                enhanceFailureMessage = "Waiting for transcript"
                enhanceFailureIsRetryable = false
                transcriptRetryAvailable = false
                showToast(message: "Transcript is still being prepared", tone: .warning)
                return
            case .some("transcript_empty"):
                if isRecording {
                    enhanceFailureMessage = "No speech yet"
                    enhanceFailureIsRetryable = true
                    transcriptRetryAvailable = false
                    showToast(message: "No speech captured yet", tone: .warning)
                    return
                }
                enhanceFailureMessage = "Retry transcript"
                enhanceFailureIsRetryable = false
                transcriptRetryAvailable = true
                showToast(message: "Transcript is empty. Try preparing it again.", tone: .warning)
                return
            case .some("transcript_failed"):
                let reason = backendError.apiErrorMessage
                enhanceFailureMessage = transcriptRecoveryMessage(
                    failureReason: reason,
                    transcriptState: nil
                )
                enhanceFailureIsRetryable = false
                transcriptRetryAvailable = backendError.apiCanRetryTranscript
                showToast(
                    message: transcriptRecoveryToastMessage(failureReason: reason),
                    tone: .error
                )
                return
            case .some("unknown_template"):
                enhanceFailureMessage = "Choose a template"
                showToast(message: "Template was not recognized", tone: .error)
                return
            default:
                break
            }

            if backendError.isTransient {
                enhanceFailureMessage = "Server unavailable"
                showToast(message: "Loomola is temporarily unavailable", tone: .warning)
                return
            }
        }

        enhanceFailureMessage = "Try again"
        showToast(message: "Couldn't start AI run", tone: .error)
    }

    private func transcriptRecoveryMessage(
        failureReason: String?,
        transcriptState: String?
    ) -> String {
        let reason = failureReason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let lower = reason.lowercased()
        if lower.contains("deepgram") &&
            (lower.contains("credit") || lower.contains("402") || lower.contains("payment required")) {
            return "Add Deepgram credits, then retry"
        }
        if lower.contains("openai") &&
            (lower.contains("credit") || lower.contains("quota") || lower.contains("insufficient_quota")) {
            return "Add OpenAI credits, then retry"
        }
        if !reason.isEmpty {
            return "Transcript failed - retry"
        }
        return transcriptState == "empty" ? "Retry transcript" : "Prepare transcript"
    }

    private func transcriptRecoveryToastMessage(failureReason: String?) -> String {
        let reason = failureReason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if reason.isEmpty {
            return "Transcript failed. Audio is safe - retry after fixing the issue."
        }
        return "\(reason) Audio is safe - retry after fixing the issue."
    }

    private func beginPollingEnhancement(
        mediaId: String,
        isActiveRecording: Bool
    ) {
        guard enhanceStatus != .running else { return }
        pollEnhanceTask?.cancel()
        enhanceFailureMessage = nil
        enhanceFailureIsRetryable = true
        transcriptRetryAvailable = false
        transcriptRetrying = false
        enhanceStatus = .running
        pollEnhanceTask = Task { @MainActor in
            await pollEnhancementUntilComplete(
                mediaId: mediaId,
                isActiveRecording: isActiveRecording
            )
        }
    }

    private func pollEnhancementUntilComplete(
        mediaId: String,
        isActiveRecording: Bool
    ) async {
        guard let backend = viewModel.backendClient else {
            enhanceStatus = .idle
            return
        }

        var attempt = 0
        var showedSlowRunToast = false
        while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: enhancementPollDelayNanoseconds(attempt: attempt))
            if Task.isCancelled { return }
            attempt += 1

            if !showedSlowRunToast && attempt == 40 {
                showedSlowRunToast = true
                showToast(message: "Still generating — I'll keep watching", tone: .warning)
            }

            guard let status = try? await backend.getEnhancementStatus(mediaId: mediaId) else {
                continue
            }

            switch status.generationStatus {
            case "complete":
                let hasSummary =
                    !(status.summary?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                guard hasSummary else { continue }
                let applied = await applyGeneratedNotesResult(
                    status,
                    mediaId: mediaId,
                    isActiveRecording: isActiveRecording
                )
                guard applied else { return }
                if !isActiveRecording {
                    reviewActionItems = status.actionItems ?? []
                }
                if let templateId = status.templateId {
                    selectedTemplateId = templateId
                }
                rememberGeneratedTranscript()
                enhanceStatus = .complete
                showFeedbackBar = true
                showToast(message: "Notes updated")
                try? await Task.sleep(nanoseconds: 2_500_000_000)
                if !Task.isCancelled { enhanceStatus = .idle }
                return
            case "failed":
                enhanceStatus = .failed
                enhanceFailureMessage = "AI run failed"
                enhanceFailureIsRetryable = true
                showToast(message: "AI run failed", tone: .error)
                return
            default:
                // Granola shows the title the moment it exists; apply it
                // as soon as a tick carries one.
                if !isActiveRecording,
                   let title = status.titleSuggested?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !title.isEmpty, EnhanceTrigger.titleIsPlaceholder(reviewTitle) {
                    reviewTitle = title
                }
                continue
            }
        }
    }

    /// Parity rank 6: decide what to do about AI notes from the server
    /// status. A just-stopped note with a live transcript generates at
    /// once (Granola); otherwise the pill waits for a click.
    private func applyEnhanceDecision(_ status: EnhanceStatusResponse, recording: RecentRecording) {
        reviewMediaStatus = status.mediaStatus
        let justStopped = recording.status == "uploading"
        let decision = EnhanceTrigger.decision(
            transcriptReady: status.transcriptReady ?? false,
            transcriptTextLength: status.transcriptTextLength,
            mediaStatus: status.mediaStatus,
            generationStatus: status.generationStatus,
            justStopped: justStopped
        )
        switch decision {
        case .generateNow:
            awaitingStopTranscript = false
            guard !notesGeneratedForCurrentTranscript else {
                applyEnhancementReadiness(status)
                return
            }
            startEnhance()
        case .inProgress:
            awaitingStopTranscript = false
            beginPollingEnhancement(mediaId: recording.id, isActiveRecording: false)
        case .showGenerate:
            awaitingStopTranscript = false
            applyEnhancementReadiness(status)
        case .waitForTranscript:
            if justStopped {
                awaitingStopTranscript = true
                scheduleStopTranscriptRetry(recordingId: recording.id)
            } else {
                applyEnhancementReadiness(status)
            }
        case .noTranscript:
            awaitingStopTranscript = false
            applyEnhancementReadiness(status)
        }
    }

    private func kickOffEnhancementAfterStopIfNeeded() {
        guard case .reviewing(let recording) = target,
              recording.status == "uploading",
              enhanceStatus != .running,
              !notesGeneratedForCurrentTranscript,
              let backend = viewModel.backendClient
        else { return }
        Task { @MainActor in
            guard let status = try? await backend.getEnhancementStatus(mediaId: recording.id) else { return }
            applyEnhanceDecision(status, recording: recording)
        }
    }

    /// Fallback for the upload-complete signal being missed: re-check
    /// a few times, then settle on the plain Generate pill.
    private func scheduleStopTranscriptRetry(recordingId: String, attempt: Int = 0) {
        guard attempt < 6 else {
            awaitingStopTranscript = false
            return
        }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            guard awaitingStopTranscript,
                  case .reviewing(let recording) = target,
                  recording.id == recordingId,
                  let backend = viewModel.backendClient
            else { return }
            guard let status = try? await backend.getEnhancementStatus(mediaId: recordingId) else {
                scheduleStopTranscriptRetry(recordingId: recordingId, attempt: attempt + 1)
                return
            }
            if status.transcriptReady == true {
                applyEnhanceDecision(status, recording: recording)
            } else {
                scheduleStopTranscriptRetry(recordingId: recordingId, attempt: attempt + 1)
            }
        }
    }

    /// Granola's progress card: sits where the notes will appear.
    private var analyzingCard: some View {
        HStack(spacing: 10) {
            ProgressView()
                .controlSize(.small)
            Text(awaitingStopTranscript && enhanceStatus != .running ? "Preparing notes" : "Analyzing transcript")
                .font(DSFont.Body.md().weight(.medium))
                .foregroundStyle(DSColor.Text.secondary)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .frame(height: 40)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(DSColor.Bg.surface)
        )
        .overlay {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(DSColor.Border.subtle, lineWidth: 1)
        }
    }

    /// "How do these notes feel?" — Granola asks right after generation.
    /// No backend yet: the answer is logged and the bar goes away.
    private var feedbackBar: some View {
        HStack(spacing: DSSpacing.sm) {
            Text("How do these notes feel?")
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.primary)
            Spacer()
            feedbackButton(icon: "hand.thumbsup", label: "Good", answer: "good")
            feedbackButton(icon: "hand.thumbsdown", label: "Not good", answer: "not_good")
            Image(systemName: "xmark")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(DSColor.Text.tertiary)
                .frame(width: 24, height: 24)
                .contentShape(Rectangle())
                .overlay { ActionHitArea { showFeedbackBar = false } }
        }
        .padding(.leading, DSSpacing.lg)
        .padding(.trailing, DSSpacing.sm)
        .padding(.vertical, DSSpacing.sm)
        .frame(maxWidth: NoteWorkspaceLayout.readableContentMaxWidth)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(DSColor.Bg.surfaceRaised)
        )
        .overlay {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(DSColor.Border.subtle, lineWidth: 1)
        }
        .frame(maxWidth: .infinity, alignment: .center)
    }

    private func feedbackButton(icon: String, label: String, answer: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: icon)
                .font(.system(size: 11, weight: .medium))
            Text(label)
                .font(DSFont.Body.sm().weight(.medium))
        }
        .foregroundStyle(DSColor.Text.primary)
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .background(Capsule().fill(DSColor.Bg.subtle))
        .contentShape(Capsule())
        .overlay {
            ActionHitArea {
                workspaceLog.notice("notes feedback: \(answer, privacy: .public) note=\(noteId ?? "-", privacy: .public)")
                showFeedbackBar = false
                showToast(message: "Thanks for the feedback")
            }
            .clipShape(Capsule())
        }
    }

    private func enhancementPollDelayNanoseconds(attempt: Int) -> UInt64 {
        if attempt < 80 {
            return 1_500_000_000
        }
        if attempt < 176 {
            return 5_000_000_000
        }
        return 15_000_000_000
    }

    private func retryTranscript() {
        guard case .reviewing(let recording) = target else { return }
        guard let backend = viewModel.backendClient else { return }
        guard !transcriptRetrying else { return }

        pollEnhanceTask?.cancel()
        transcriptRetrying = true
        transcriptRetryAvailable = false
        transcriptLiveOnly = false
        enhanceStatus = .failed
        enhanceFailureIsRetryable = false
        enhanceFailureMessage = "Preparing transcript"
        transcript = nil
        transcriptError = nil

        Task { @MainActor in
            do {
                try await backend.retryNoteTranscript(mediaId: recording.id)
                transcriptRetrying = false
                enhanceFailureMessage = "Waiting for transcript"
                showToast(message: "Transcript retry started")
            } catch {
                transcriptRetrying = false
                transcriptRetryAvailable = true
                enhanceFailureMessage = "Retry transcript"
                showToast(message: "Couldn't retry transcript", tone: .error)
            }
        }
    }

    /// Kicks off a re-run of the AI title + summary pipeline against
    /// the latest transcript + the user's typed notes. Polls with a
    /// short interval until the server reports `complete` (or
    /// `failed`). On completion the title and body bindings update
    /// in-place so the editor reflects the new copy without a
    /// re-fetch.
    private func startEnhance() {
        guard let backend = viewModel.backendClient else { return }
        guard enhanceStatus != .running else { return }

        let mediaId: String
        let bodyToFlush: String
        let isActiveRecording: Bool
        let shouldPersistStoppedLiveTranscript: Bool
        switch target {
        case .recording:
            guard let activeId = viewModel.activeAudioRecordingId else {
                showToast(message: "Recording is still starting", tone: .warning)
                return
            }
            mediaId = activeId
            bodyToFlush = viewModel.liveNotesBody
            isActiveRecording = true
            shouldPersistStoppedLiveTranscript = false
        case .reviewing(let recording):
            mediaId = recording.id
            bodyToFlush = reviewBody
            isActiveRecording = false
            shouldPersistStoppedLiveTranscript =
                recording.status == "uploading" &&
                viewModel.liveTranscription.hasTranscriptText
        }

        // Flush any pending autosave so the AI run sees the user's
        // latest typed notes (it reads `notes.body` server-side).
        reviewAutosaveTask?.cancel()

        pollEnhanceTask?.cancel()
        enhanceFailureMessage = nil
        enhanceFailureIsRetryable = true
        enhanceStatus = .running

        pollEnhanceTask = Task { @MainActor in
            do {
                if isActiveRecording {
                    _ = await viewModel.flushActiveAudioNoteDraft()
                    _ = await viewModel.persistActiveLiveTranscript()
                } else if bodyToFlush != reviewLastSaved {
                    try? await backend.putNoteBody(mediaId: mediaId, body: bodyToFlush)
                    reviewLastSaved = bodyToFlush
                }
                if shouldPersistStoppedLiveTranscript {
                    _ = await viewModel.persistLiveTranscript(mediaId: mediaId)
                }
                try await backend.enhanceNote(
                    mediaId: mediaId,
                    templateId: selectedTemplateId
                )
            } catch {
                handleEnhanceStartFailure(error)
                return
            }

            await pollEnhancementUntilComplete(
                mediaId: mediaId,
                isActiveRecording: isActiveRecording
            )
        }
    }

    private func applyGeneratedNotesResult(
        _ status: EnhanceStatusResponse,
        mediaId: String,
        isActiveRecording: Bool
    ) async -> Bool {
        guard workspaceMatches(mediaId: mediaId, isActiveRecording: isActiveRecording) else {
            return false
        }
        if isActiveRecording {
            viewModel.applyGeneratedAudioNote(
                mediaId: mediaId,
                title: status.titleSuggested,
                body: nil
            )
        } else if let suggested = status.titleSuggested,
                  !suggested.isEmpty,
                  EnhanceTrigger.titleIsPlaceholder(reviewTitle) {
            reviewTitle = suggested
        }

        guard let rawSummary = status.summary, !rawSummary.isEmpty else { return true }
        let summary = MarkdownDisplayNormalizer.normalizeGeneratedNotes(rawSummary)
        // Generated notes land in the ENHANCED pane; the user's raw notes
        // (reviewBody / liveNotesBody) are never overwritten — they used
        // to be, which silently destroyed the raw notes on the next
        // autosave.
        withAnimation(LoomolaMotion.quick) { showEnhanced = true }
        await revealGeneratedNotesBody(summary, isActiveRecording: isActiveRecording)
        return true
    }

    private func workspaceMatches(mediaId: String, isActiveRecording: Bool) -> Bool {
        if isActiveRecording {
            return target == .recording &&
                viewModel.activeRecordingKind == .audio &&
                viewModel.activeAudioRecordingId == mediaId
        }
        guard case .reviewing(let recording) = target else { return false }
        return recording.id == mediaId
    }

    private func revealGeneratedNotesBody(
        _ finalBody: String,
        isActiveRecording: Bool
    ) async {
        let lines = finalBody.components(separatedBy: "\n")
        let nonEmptyLineCount = max(
            1,
            lines.filter { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }.count
        )
        let secondsPerLine = min(0.09, max(0.025, 4.5 / Double(nonEmptyLineCount)))
        var nextBody = ""

        if !isActiveRecording {
            suppressReviewAutosave = true
        }
        defer {
            if !isActiveRecording {
                suppressReviewAutosave = false
            }
        }

        updateDisplayedBody("", isActiveRecording: isActiveRecording)

        for index in lines.indices {
            if Task.isCancelled { return }
            if index > 0 { nextBody += "\n" }
            nextBody += lines[index]
            withAnimation(.linear(duration: 0.05)) {
                updateDisplayedBody(nextBody, isActiveRecording: isActiveRecording)
            }
            let trimmed = lines[index].trimmingCharacters(in: .whitespacesAndNewlines)
            let delay = trimmed.isEmpty ? 25_000_000 : UInt64(secondsPerLine * 1_000_000_000)
            try? await Task.sleep(nanoseconds: delay)
        }

        updateDisplayedBody(finalBody, isActiveRecording: isActiveRecording)
    }

    private func updateDisplayedBody(_ body: String, isActiveRecording: Bool) {
        enhancedBody = body
    }

    private func scheduleReviewAutosave(_ next: String) {
        guard case .reviewing(let recording) = target else { return }
        guard !loadingBody else { return }
        guard !suppressReviewAutosave else { return }
        guard next != reviewLastSaved else { return }
        reviewAutosaveTask?.cancel()
        reviewAutosaveTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            guard !Task.isCancelled else { return }
            guard let backend = viewModel.backendClient else { return }
            do {
                try await backend.putNoteBody(mediaId: recording.id, body: next)
                reviewLastSaved = next
            } catch {
                // Surface failure silently for v1; real toast wiring
                // is a polish follow-up. The next typing event will
                // reschedule a save.
            }
        }
    }

    private func elapsedString(now: Date, startedAt: Date) -> String {
        elapsedString(seconds: max(0, now.timeIntervalSince(startedAt)))
    }

    private func elapsedString(seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds))
        let h = total / 3600
        let m = (total % 3600) / 60
        let s = total % 60
        if h > 0 {
            return String(format: "%d:%02d:%02d", h, m, s)
        }
        return String(format: "%02d:%02d", m, s)
    }

    private func timestampLabel(_ seconds: Double) -> String {
        elapsedString(seconds: max(0, seconds))
    }

    private func openReviewNoteAt(timestampSec: Double) {
        guard case .reviewing(let recording) = target else { return }
        viewModel.openWebNote(slug: recording.slug, timestampSec: timestampSec)
    }
}

// MARK: - Pill component

private struct WorkspacePill: View {
    let icon: String
    let label: String
    let isActive: Bool
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: icon)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(isActive ? DSColor.Text.primary : DSColor.Text.tertiary)
            Text(label)
                .font(DSFont.Body.sm())
                .foregroundStyle(isActive ? DSColor.Text.primary : DSColor.Text.secondary)
                .lineLimit(1)
        }
        .padding(.horizontal, DSSpacing.sm)
        .padding(.vertical, 6)
        .background(
            Capsule()
                .fill(hovering ? DSColor.Bg.subtle : Color.clear)
        )
        .overlay {
            Capsule()
                .strokeBorder(DSColor.Border.subtle, lineWidth: 1)
        }
        .contentShape(Capsule())
        .overlay { ActionHitArea(action: action) }
        .onHover { hovering = $0 }
        .animation(LoomolaMotion.quick, value: hovering)
    }
}

private struct AttendeePickerPopover: View {
    let people: [PersonDTO]
    let selectedIds: [String]
    let isSaving: Bool
    let onSave: ([String]) -> Void
    let onCreate: (String, String?) async -> PersonDTO?

    @State private var query = ""
    @State private var draftIds: [String]
    @State private var newName = ""
    @State private var newEmail = ""
    @State private var creating = false
    @State private var createFailed = false
    @FocusState private var searchFocused: Bool

    init(
        people: [PersonDTO],
        selectedIds: [String],
        isSaving: Bool,
        onSave: @escaping ([String]) -> Void,
        onCreate: @escaping (String, String?) async -> PersonDTO?
    ) {
        self.people = people
        self.selectedIds = selectedIds
        self.isSaving = isSaving
        self.onSave = onSave
        self.onCreate = onCreate
        _draftIds = State(initialValue: selectedIds)
    }

    private var filteredPeople: [PersonDTO] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let sorted = people.sorted { $0.displayName.localizedCompare($1.displayName) == .orderedAscending }
        if trimmed.isEmpty { return sorted }
        return sorted.filter {
            $0.displayName.localizedCaseInsensitiveContains(trimmed) ||
            ($0.email ?? "").localizedCaseInsensitiveContains(trimmed)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            lockedSelfRow
            Divider().overlay(DSColor.Border.subtle)
            searchField
            Divider().overlay(DSColor.Border.subtle)
            peopleList
            Divider().overlay(DSColor.Border.subtle)
            createPersonSection
            Divider().overlay(DSColor.Border.subtle)
            footer
        }
        .frame(width: 320)
        .background(DSColor.Bg.surfaceRaised)
        .onAppear { searchFocused = true }
    }

    private var lockedSelfRow: some View {
        HStack(spacing: DSSpacing.sm) {
            Image(systemName: "person.fill")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(DSColor.Text.tertiary)
                .frame(width: 16)
            Text("Me")
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.primary)
            Spacer()
            Image(systemName: "checkmark")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(DSColor.Accent.primary)
        }
        .padding(.horizontal, DSSpacing.md)
        .padding(.vertical, DSSpacing.sm)
    }

    private var searchField: some View {
        HStack(spacing: DSSpacing.sm) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(DSColor.Text.tertiary)
            TextField("Search people", text: $query)
                .textFieldStyle(.plain)
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.primary)
                .focused($searchFocused)
                .tint(DSColor.Accent.primary)
            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 12))
                        .foregroundStyle(DSColor.Text.tertiary)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, DSSpacing.md)
        .padding(.vertical, DSSpacing.sm)
    }

    private var peopleList: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                if filteredPeople.isEmpty {
                    Text("No people found")
                        .font(DSFont.Body.sm())
                        .foregroundStyle(DSColor.Text.tertiary)
                        .padding(.horizontal, DSSpacing.md)
                        .padding(.vertical, DSSpacing.sm)
                } else {
                    ForEach(filteredPeople) { person in
                        attendeeRow(person)
                    }
                }
            }
            .padding(.vertical, DSSpacing.xs)
        }
        .frame(maxHeight: 240)
    }

    private func attendeeRow(_ person: PersonDTO) -> some View {
        let selected = draftIds.contains(person.id)
        return HStack(spacing: DSSpacing.sm) {
            Image(systemName: selected ? "checkmark.square.fill" : "square")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(selected ? DSColor.Accent.primary : DSColor.Text.tertiary)
                .frame(width: 16)
            VStack(alignment: .leading, spacing: 2) {
                Text(person.displayName)
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.primary)
                    .lineLimit(1)
                if let email = person.email, !email.isEmpty {
                    Text(email)
                        .font(DSFont.Body.sm())
                        .foregroundStyle(DSColor.Text.tertiary)
                        .lineLimit(1)
                }
            }
            Spacer()
        }
        .padding(.horizontal, DSSpacing.md)
        .padding(.vertical, DSSpacing.sm)
        .contentShape(Rectangle())
        .onTapGesture {
            if selected {
                draftIds.removeAll { $0 == person.id }
            } else {
                draftIds.append(person.id)
            }
        }
    }

    private var createPersonSection: some View {
        VStack(alignment: .leading, spacing: DSSpacing.sm) {
            HStack(spacing: DSSpacing.sm) {
                TextField("Name", text: $newName)
                    .textFieldStyle(.plain)
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.primary)
                    .tint(DSColor.Accent.primary)
                TextField("Email", text: $newEmail)
                    .textFieldStyle(.plain)
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.primary)
                    .tint(DSColor.Accent.primary)
                Button {
                    createPerson()
                } label: {
                    Image(systemName: creating ? "hourglass" : "plus.circle.fill")
                        .font(.system(size: 14, weight: .semibold))
                }
                .buttonStyle(.plain)
                .foregroundStyle(DSColor.Accent.primary)
                .disabled(creating || newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            if createFailed {
                Text("Could not add person")
                    .font(DSFont.Body.sm())
                    .foregroundStyle(DSColor.State.danger)
            }
        }
        .padding(.horizontal, DSSpacing.md)
        .padding(.vertical, DSSpacing.sm)
    }

    private var footer: some View {
        HStack {
            Spacer()
            Button("Save") {
                onSave(draftIds)
            }
            .buttonStyle(.plain)
            .font(DSFont.Body.md())
            .foregroundStyle(isSaving ? DSColor.Text.tertiary : DSColor.Accent.primary)
            .disabled(isSaving || creating)
        }
        .padding(.horizontal, DSSpacing.md)
        .padding(.vertical, DSSpacing.sm)
    }

    private func createPerson() {
        let displayName = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        let email = newEmail.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !displayName.isEmpty else { return }
        creating = true
        createFailed = false
        Task {
            let person = await onCreate(displayName, email.isEmpty ? nil : email)
            await MainActor.run {
                creating = false
                guard let person else {
                    createFailed = true
                    return
                }
                if !draftIds.contains(person.id) {
                    draftIds.append(person.id)
                }
                newName = ""
                newEmail = ""
                query = ""
            }
        }
    }
}

private struct NoteTemplatePickerPopover: View {
    let templates: [NoteTemplateDTO]
    let selectedTemplateId: String
    let onSelect: (NoteTemplateDTO) -> Void

    @State private var previewId: String?

    private var categories: [String] {
        var result: [String] = []
        for template in templates where !result.contains(template.category) {
            result.append(template.category)
        }
        return result
    }

    private var preview: NoteTemplateDTO? {
        let id = previewId ?? selectedTemplateId
        return templates.first(where: { $0.id == id }) ?? templates.first
    }

    var body: some View {
        HStack(spacing: 0) {
            templateList
                .frame(width: 220)
                .background(DSColor.Bg.surface)

            Divider().overlay(DSColor.Border.subtle)

            if let preview {
                templateDetail(preview)
                    .frame(width: 340)
            } else {
                Text("No templates")
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Text.tertiary)
                    .frame(width: 340, height: 260)
            }
        }
        .frame(height: 420)
        .background(DSColor.Bg.surfaceRaised)
        .onAppear {
            previewId = selectedTemplateId
        }
    }

    private var templateList: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Note templates")
                .font(DSFont.Body.lg())
                .foregroundStyle(DSColor.Text.primary)
                .padding(.horizontal, DSSpacing.md)
                .padding(.vertical, DSSpacing.sm)

            Divider().overlay(DSColor.Border.subtle)

            ScrollView {
                VStack(alignment: .leading, spacing: DSSpacing.md) {
                    ForEach(categories, id: \.self) { category in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(category)
                                .font(DSFont.Body.sm())
                                .foregroundStyle(DSColor.Text.tertiary)
                                .padding(.horizontal, DSSpacing.md)
                            ForEach(templates.filter { $0.category == category }) { template in
                                templateRow(template)
                            }
                        }
                    }
                }
                .padding(.vertical, DSSpacing.sm)
            }
        }
    }

    private func templateRow(_ template: NoteTemplateDTO) -> some View {
        let isPreview = (previewId ?? selectedTemplateId) == template.id
        let isSelected = selectedTemplateId == template.id
        return HStack(spacing: DSSpacing.sm) {
            Image(systemName: "book.closed")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(DSColor.Accent.primary)
                .frame(width: 16)
            Text(template.name)
                .font(DSFont.Body.md())
                .foregroundStyle(isPreview ? DSColor.Text.primary : DSColor.Text.secondary)
                .lineLimit(1)
            Spacer(minLength: 0)
            if isSelected {
                Image(systemName: "checkmark")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(DSColor.Accent.primary)
            }
        }
        .padding(.horizontal, DSSpacing.md)
        .padding(.vertical, 7)
        .background(isPreview ? DSColor.Bg.subtle : Color.clear)
        .contentShape(Rectangle())
        .overlay {
            ActionHitArea {
                previewId = template.id
            }
        }
    }

    private func templateDetail(_ template: NoteTemplateDTO) -> some View {
        VStack(alignment: .leading, spacing: DSSpacing.md) {
            VStack(alignment: .leading, spacing: 4) {
                Text(template.category)
                    .font(DSFont.Body.sm())
                    .foregroundStyle(DSColor.Accent.primary)
                Text(template.name)
                    .font(DSFont.Display.lg())
                    .foregroundStyle(DSColor.Text.primary)
                Text(template.description)
                    .font(DSFont.Body.sm())
                    .foregroundStyle(DSColor.Text.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            ScrollView {
                VStack(alignment: .leading, spacing: DSSpacing.sm) {
                    detailBlock(title: "Meeting context", body: template.meetingContext)
                    ForEach(template.sections, id: \.title) { section in
                        detailBlock(title: section.title, body: section.prompt)
                    }
                }
            }

            Button {
                onSelect(template)
            } label: {
                Text(selectedTemplateId == template.id ? "Selected" : "Use template")
                    .font(DSFont.Body.md())
                    .foregroundStyle(DSColor.Accent.onAccent)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 9)
                    .background(Capsule().fill(DSColor.Accent.ai))
            }
            .buttonStyle(.plain)
            .disabled(selectedTemplateId == template.id)
            .opacity(selectedTemplateId == template.id ? 0.65 : 1)
        }
        .padding(DSSpacing.lg)
    }

    private func detailBlock(title: String, body: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(DSFont.Body.md())
                .foregroundStyle(DSColor.Text.primary)
            Text(body)
                .font(DSFont.Body.sm())
                .foregroundStyle(DSColor.Text.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(DSSpacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DSColor.Bg.subtle, in: RoundedRectangle(cornerRadius: DSRadius.md))
    }
}

// MARK: - Title-bar buttons

/// Granola-shape home/back button — bordered pill housing a
/// chevron-left + house icon. Subtle bg fill on hover.
private struct HomeBackButton: View {
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "chevron.left")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(DSColor.Text.secondary)
            Image(systemName: "house")
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(DSColor.Text.secondary)
        }
        .padding(.horizontal, DSSpacing.sm)
        .padding(.vertical, 4)
        .background(
            Capsule()
                .fill(hovering ? DSColor.Bg.subtle : Color.clear)
        )
        .overlay {
            Capsule()
                .strokeBorder(DSColor.Border.subtle, lineWidth: 1)
        }
        .contentShape(Capsule())
        .overlay { ActionHitArea(action: action) }
        .onHover { hovering = $0 }
        .animation(LoomolaMotion.quick, value: hovering)
    }
}

/// Top-right chrome icon (folder, share…): bare glyph in a 32pt
/// circle that fills on hover — same register as the ⋯.
private struct ChromeIconButton: View {
    let icon: String
    let help: String
    let isActive: Bool
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        ZStack {
            Circle()
                .fill(hovering ? DSColor.Bg.subtle.opacity(0.94) : Color.clear)
            Circle()
                .strokeBorder(DSColor.Border.subtle.opacity(hovering ? 0.9 : 0.55), lineWidth: 1)
            Image(systemName: icon)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(isActive || hovering ? DSColor.Text.primary.opacity(0.85) : DSColor.Text.tertiary)
        }
        .frame(width: 32, height: 32)
        .contentShape(Circle())
        .overlay { ActionHitArea(action: action).clipShape(Circle()) }
        .onHover { hovering = $0 }
        .animation(LoomolaMotion.quick, value: hovering)
        .help(help)
    }
}

/// Granola-shape ⋯ — bare three dots that gain a circle bg on
/// hover. Not a "button" until you hover it.
private struct GhostEllipsisButton: View {
    let isVisible: Bool
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        let showing = isVisible || hovering

        ZStack {
            Circle()
                .fill(hovering ? DSColor.Bg.subtle.opacity(0.94) : Color.clear)
            if hovering {
                Circle()
                    .strokeBorder(DSColor.Border.subtle.opacity(0.55), lineWidth: 1)
            }
            Image(systemName: "ellipsis")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(hovering ? DSColor.Text.primary.opacity(0.72) : DSColor.Text.tertiary)
                .opacity(showing ? 1 : 0)
        }
            .frame(width: 32, height: 32)
            .contentShape(Circle())
            .overlay {
                MouseDownHitArea(action: action)
                    .clipShape(Circle())
            }
            .onHover { hovering = $0 }
            .animation(LoomolaMotion.quick, value: hovering)
            .animation(LoomolaMotion.quick, value: isVisible)
    }
}

private struct TranscriptToolbarIconButton: View {
    let icon: String
    let help: String
    let isActive: Bool
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        Image(systemName: icon)
            .font(.system(size: 12, weight: .medium))
            .foregroundStyle(isActive ? DSColor.Text.secondary : DSColor.Text.tertiary)
            .frame(width: 28, height: 28)
            .background(
                Circle()
                    .fill((hovering || isActive) ? DSColor.Bg.subtle : Color.clear)
            )
            .contentShape(Circle())
            .overlay {
                ActionHitArea(action: action)
                    .clipShape(Circle())
            }
            .help(help)
            .onHover { hovering = $0 }
            .animation(LoomolaMotion.quick, value: hovering)
            .animation(LoomolaMotion.quick, value: isActive)
    }
}

private struct MouseDownHitArea: NSViewRepresentable {
    let action: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(action: action)
    }

    func makeNSView(context: Context) -> MouseDownActionView {
        let view = MouseDownActionView()
        view.action = context.coordinator.performAction
        return view
    }

    func updateNSView(_ view: MouseDownActionView, context: Context) {
        context.coordinator.action = action
        view.action = context.coordinator.performAction
    }

    final class Coordinator {
        var action: () -> Void

        init(action: @escaping () -> Void) {
            self.action = action
        }

        func performAction() {
            action()
        }
    }
}

private final class MouseDownActionView: NSView {
    var action: (() -> Void)?

    override var acceptsFirstResponder: Bool { false }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        true
    }

    override func mouseDown(with event: NSEvent) {
        action?()
    }
}

// MARK: - Recording controls

/// Granola-shape Stop — small filled red square inside an outlined
/// pill. No "Stop" text; the icon + recording context conveys it.
private struct StopRecordingButton: View {
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 0) {
            RoundedRectangle(cornerRadius: 2)
                .fill(DSColor.State.recording)
                .frame(width: 10, height: 10)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(
            Capsule()
                .fill(hovering ? DSColor.Bg.subtle : Color.clear)
        )
        .overlay {
            Capsule()
                .strokeBorder(DSColor.Border.strong, lineWidth: 1)
        }
        .contentShape(Capsule())
        .overlay { ActionHitArea(action: action) }
        .onHover { hovering = $0 }
        .help("Stop & upload")
        .animation(LoomolaMotion.quick, value: hovering)
    }
}

/// Five-bar live audio meter that scales heights smoothly with
/// `level` and uses a perceived-loudness curve (sqrt) so quiet
/// speech is still visible. Granola-style "subtle waveform"
/// approximation.
private struct AudioLevelMeter: View {
    let level: Double

    /// Per-bar shape multiplier so the meter has a visual peak in
    /// the middle (like an actual waveform), not flat across.
    private let multipliers: [Double] = [0.55, 0.85, 1.0, 0.85, 0.6]

    /// Linear input gets sqrt'd (perceived-loudness curve) and
    /// modestly amplified. Speech peak ~0.2-0.4 → effective 0.55-
    /// 0.78 → comfortably visible bars instead of nearly-static.
    private var amplified: Double {
        let l = max(0, min(1, level))
        return min(1.0, sqrt(l * 1.6))
    }

    var body: some View {
        HStack(alignment: .center, spacing: 2) {
            ForEach(0..<5, id: \.self) { i in
                RoundedRectangle(cornerRadius: 1)
                    .fill(DSColor.Accent.primary.opacity(0.85))
                    .frame(width: 2, height: barHeight(at: i))
            }
        }
        .frame(width: 22, height: 18, alignment: .center)
        .animation(.interpolatingSpring(stiffness: 180, damping: 15), value: amplified)
    }

    private func barHeight(at index: Int) -> CGFloat {
        let minH = 3.0
        let maxH = 18.0
        let scaled = amplified * multipliers[index]
        return CGFloat(minH + (maxH - minH) * scaled)
    }
}

// MARK: - Attachment thumbnails

private struct AttachmentThumbnail: View {
    let attachment: NoteAttachmentDTO
    let onOpen: () -> Void
    let onRemove: () -> Void
    @State private var hovering = false

    var body: some View {
        ZStack {
            if let url = URL(string: attachment.url) {
                AsyncImage(url: url) { phase in
                    switch phase {
                    case .success(let image):
                        image.resizable().scaledToFill()
                    default:
                        placeholder
                    }
                }
            } else {
                placeholder
            }
        }
        .frame(width: 72, height: 54)
        .clipShape(RoundedRectangle(cornerRadius: DSRadius.sm, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DSRadius.sm, style: .continuous)
                .strokeBorder(DSColor.Border.subtle, lineWidth: 1)
        }
        .scaleEffect(hovering ? 1.04 : 1.0)
        .onHover { hovering = $0 }
        .animation(LoomolaMotion.quick, value: hovering)
        .help(
            attachment.isMeetingScreenshot
                ? (attachment.description ?? "Meeting screenshot")
                : attachment.filename
        )
        .contentShape(Rectangle())
        .onTapGesture(perform: onOpen)
        .contextMenu {
            Button("Open preview") { onOpen() }
            Divider()
            Button(role: .destructive) {
                onRemove()
            } label: {
                Label("Remove", systemImage: "trash")
            }
        }
    }

    private var placeholder: some View {
        ZStack {
            Rectangle().fill(DSColor.Bg.subtle)
            Image(systemName: "photo")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(DSColor.Text.tertiary)
        }
    }
}

/// Granola-shape "still uploading" placeholder. Shown next to the
/// successfully-uploaded thumbnails while one or more uploads are
/// still in flight; replaced by the real thumbnail when the POST
/// returns. Mirrors the loading-circle spinner pattern Granola uses.
private struct UploadingThumbnailPlaceholder: View {
    var body: some View {
        ZStack {
            Rectangle().fill(DSColor.Bg.subtle)
            ProgressView()
                .controlSize(.small)
                .tint(DSColor.Text.secondary)
        }
        .frame(width: 72, height: 54)
        .clipShape(RoundedRectangle(cornerRadius: DSRadius.sm, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DSRadius.sm, style: .continuous)
                .strokeBorder(DSColor.Border.subtle, lineWidth: 1)
        }
    }
}

// MARK: - Menu item

private struct WorkspaceMenuItem: View {
    let label: String
    let icon: String
    let tint: Color
    let isDisabled: Bool
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        let effectiveTint = isDisabled ? DSColor.Text.tertiary : tint

        HStack(spacing: DSSpacing.sm) {
            Image(systemName: icon)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(effectiveTint)
                .frame(width: 16)
            Text(label)
                .font(DSFont.Body.md())
                .foregroundStyle(effectiveTint)
            Spacer()
        }
        .padding(.horizontal, DSSpacing.md)
        .padding(.vertical, DSSpacing.sm)
        .background(!isDisabled && hovering ? DSColor.Bg.subtle : Color.clear)
        .contentShape(Rectangle())
        .overlay {
            if !isDisabled {
                ActionHitArea(action: action)
            }
        }
        .onHover { hovering = !isDisabled && $0 }
    }
}

private extension String {
    func localizedCaseInsensitiveRanges(of needle: String) -> [Range<String.Index>] {
        guard !needle.isEmpty else { return [] }
        var ranges: [Range<String.Index>] = []
        var searchRange = startIndex..<endIndex
        while let range = range(
            of: needle,
            options: [.caseInsensitive, .diacriticInsensitive],
            range: searchRange
        ) {
            ranges.append(range)
            searchRange = range.upperBound..<endIndex
        }
        return ranges
    }
}

/// Scroll geometry that changes every frame. A class so updates don't
/// invalidate the view; `NoteWorkspaceView` derives one Bool from it.
final class NoteScrollMetrics {
    var viewportHeight: CGFloat = 0
    var bottomMaxY: CGFloat = 0
}

private struct NoteScrollViewportHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

private struct TranscriptBottomMaxYKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}
