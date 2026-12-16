"use client";

import { MeetingAgendas } from "@/components/notes/meeting-agenda";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import Link from "next/link";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  AudioLines,
  BookOpen,
  Calendar,
  Check,
  ChevronLeft,
  ChevronsUpDown,
  Copy,
  CircleAlert,
  FileDown,
  FileJson,
  FileText,
  Folder,
  FolderInput,
  HardDriveDownload,
  Home,
  ImagePlus,
  Link2,
  LoaderCircle,
  MoreHorizontal,
  Pause,
  Play,
  Plus,
  RefreshCcw,
  RotateCcw,
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { TranscriptPanel } from "@/components/viewer/transcript-panel";
import { ActionItemsBlock } from "@/components/viewer/action-items-block";
import {
  ActionItemReview,
  useActionReview,
} from "@/components/notes/action-item-review";
import { datePillLabel } from "@/lib/notes/date-pill";
import type {
  TranscriptPerson,
  TranscriptSpeakerAssignment,
} from "@/components/viewer/transcript-panel";
import type { Word } from "@/lib/viewer/paragraphs";
import { cn } from "@/lib/cn";
import {
  SCREENSHOT_KIND,
  formatScreenshotOffset,
} from "@/lib/notes/screenshots";
import { useStatusPoll } from "@/lib/hooks/use-status-poll";

type NotePageClientProps = {
  mediaId: string;
  initialTitle: string | null;
  createdAt: string;
  status: "uploading" | "transcribing" | "processing" | "ready" | "failed";
  durationSeconds: string | null;
  attendees: unknown;
  initialFolderId: string | null;
  folders: NoteFolder[];
  initialBody: string;
  audioUrl: string | null;
  waveformUrl: string | null;
  transcriptText: string;
  transcriptWords: Word[];
  transcriptVersion?: string | null;
  initialAttachments: NoteAttachment[];
  initialTemplateId: string;
  initialGeneratedTemplateId: string | null;
  templates: NoteTemplate[];
  initialEnhancedSummary: string | null;
  initialActionItems: NoteActionItem[];
  initialGenerationStatus: GenerationStatus;
  initialObsidianSaveState: ObsidianSaveState;
  initialObsidianPath: string;
  people: NotePerson[];
  speakerAssignments: TranscriptSpeakerAssignment[];
};

type SaveState = "idle" | "saving" | "saved" | "error";
type GenerationStatus = "idle" | "pending" | "streaming" | "complete" | "failed";
type NoteViewMode = "original" | "enhanced";
type ObsidianSaveState = "idle" | "saving" | "queued" | "synced" | "error";
type AttachmentSaveState = "idle" | "uploading" | "error";
type TemplateSaveState = "idle" | "saving" | "error";
type DictionaryApplyState = "idle" | "applying" | "applied" | "unchanged" | "error";

export type NoteActionItem = {
  timestamp_sec: number;
  text: string;
};

type NotePerson = TranscriptPerson & {
  email: string | null;
  isSelf: boolean;
};

type NoteFolder = {
  id: string;
  name: string;
  parentId: string | null;
};

type NoteTemplate = {
  id: string;
  name: string;
  category: string;
  description: string;
  meetingContext: string;
  sections: Array<{ title: string; prompt: string }>;
};

type NoteAttachment = {
  id: string;
  // "image" = attached by hand; "screenshot" = saved from the meeting window.
  kind: string;
  offsetMs: number | null;
  description: string | null;
  filename: string;
  contentType: string;
  byteSize: number;
  createdAt: string;
  url: string;
};

export function NotePageClient({
  mediaId,
  initialTitle,
  createdAt,
  status,
  durationSeconds,
  attendees,
  initialFolderId,
  folders,
  initialBody,
  initialTemplateId,
  initialGeneratedTemplateId,
  templates,
  audioUrl,
  waveformUrl,
  transcriptText,
  transcriptWords,
  transcriptVersion,
  initialAttachments,
  initialEnhancedSummary,
  initialActionItems,
  initialGenerationStatus,
  initialObsidianSaveState,
  initialObsidianPath,
  people,
  speakerAssignments,
}: NotePageClientProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const waveformRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const [body, setBody] = useState(initialBody);
  const [title, setTitle] = useState(initialTitle ?? "");
  const [templateId, setTemplateId] = useState(initialTemplateId);
  const [generatedTemplateId, setGeneratedTemplateId] = useState(
    initialGeneratedTemplateId
  );
  const [templatePickerOpen, setTemplatePickerOpen] = useState(false);
  const [templateState, setTemplateState] =
    useState<TemplateSaveState>("idle");
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [retryBusy, setRetryBusy] = useState(false);
  const [folderId, setFolderId] = useState<string | null>(initialFolderId);
  const [folderState, setFolderState] = useState<SaveState>("idle");
  const [lastSavedBody, setLastSavedBody] = useState(initialBody);
  const [lastSavedTitle, setLastSavedTitle] = useState(initialTitle ?? "");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [titleState, setTitleState] = useState<SaveState>("idle");
  // Desktop parity: notes and transcript are two tabs of one pane
  // ([My notes │ Transcript]), not a drawer over the notes.
  const [tab, setTab] = useState<"notes" | "transcript">("notes");
  const [datePopoverOpen, setDatePopoverOpen] = useState(false);
  const review = useActionReview(mediaId);
  const reloadReview = review.reload;
  const [peopleState, setPeopleState] = useState(people);
  const [attendeeIds, setAttendeeIds] = useState(() =>
    attendeeIdsFromRaw(attendees)
  );
  const [legacyAttendeeNames, setLegacyAttendeeNames] = useState(() =>
    attendeeNamesFromRaw(attendees)
  );
  const [attendeePickerOpen, setAttendeePickerOpen] = useState(false);
  const [attendeeState, setAttendeeState] = useState<SaveState>("idle");
  const [speakerAssignmentsState, setSpeakerAssignmentsState] =
    useState(speakerAssignments);
  const [enhancedSummary, setEnhancedSummary] = useState(initialEnhancedSummary);
  const [actionItems, setActionItems] = useState(initialActionItems);
  const [generationStatus, setGenerationStatus] = useState<GenerationStatus>(
    initialGenerationStatus
  );
  const [enhanceError, setEnhanceError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<NoteViewMode>(
    initialEnhancedSummary ? "enhanced" : "original"
  );
  const [actionsOpen, setActionsOpen] = useState(false);
  const [obsidianSaveState, setObsidianSaveState] =
    useState<ObsidianSaveState>(initialObsidianSaveState);
  const [obsidianPath, setObsidianPath] = useState<string | null>(
    initialObsidianPath
  );
  const [dictionaryApplyState, setDictionaryApplyState] =
    useState<DictionaryApplyState>("idle");
  const [attachments, setAttachments] = useState(initialAttachments);
  const [attachmentState, setAttachmentState] =
    useState<AttachmentSaveState>("idle");
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [draggingAttachment, setDraggingAttachment] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDurationFromMetadata, setAudioDurationFromMetadata] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [scrubbingWaveform, setScrubbingWaveform] = useState(false);
  const hashSeekAppliedRef = useRef(false);

  const meetingDate = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      }).format(new Date(createdAt)),
    [createdAt]
  );
  const audioDurationSec = useMemo(() => {
    const serverSeconds = Number(durationSeconds ?? 0);
    if (Number.isFinite(serverSeconds) && serverSeconds > 0) {
      return serverSeconds;
    }
    return Number.isFinite(audioDurationFromMetadata) && audioDurationFromMetadata > 0
      ? audioDurationFromMetadata
      : 0;
  }, [audioDurationFromMetadata, durationSeconds]);
  const durationLabel = useMemo(() => {
    const seconds = Math.round(audioDurationSec);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    return formatAudioTime(seconds);
  }, [audioDurationSec]);
  const progressPercent = useMemo(() => {
    if (!Number.isFinite(audioDurationSec) || audioDurationSec <= 0) return 0;
    return Math.min(100, Math.max(0, (currentTime / audioDurationSec) * 100));
  }, [audioDurationSec, currentTime]);
  const canSeekAudio = Boolean(audioUrl) && audioDurationSec > 0;
  const peopleById = useMemo(
    () => new Map(peopleState.map((person) => [person.id, person])),
    [peopleState]
  );
  const externalPeople = useMemo(
    () => peopleState.filter((person) => !person.isSelf),
    [peopleState]
  );
  const attendeeDisplayNames = useMemo(() => {
    const names = attendeeIds
      .map((id) => peopleById.get(id)?.displayName)
      .filter((name): name is string => Boolean(name));
    return names.length > 0 ? names : legacyAttendeeNames;
  }, [attendeeIds, legacyAttendeeNames, peopleById]);
  const attendeeLabel = useMemo(() => {
    return formatAttendeeLabel(attendeeDisplayNames);
  }, [attendeeDisplayNames]);
  const currentFolder = useMemo(
    () => folders.find((folder) => folder.id === folderId) ?? null,
    [folderId, folders]
  );
  const selectedTemplate = useMemo(
    () => templates.find((template) => template.id === templateId) ?? templates[0],
    [templateId, templates]
  );
  const generatedTemplate = useMemo(
    () =>
      generatedTemplateId
        ? templates.find((template) => template.id === generatedTemplateId)
        : null,
    [generatedTemplateId, templates]
  );
  const enhancedUsesSelectedTemplate =
    !!enhancedSummary && (!generatedTemplateId || generatedTemplateId === templateId);

  useEffect(() => {
    if (body === lastSavedBody) return;
    setSaveState("saving");
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/notes/${mediaId}`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ body }),
        });
        if (!response.ok) throw new Error("save_failed");
        setLastSavedBody(body);
        setSaveState("saved");
      } catch {
        setSaveState("error");
      }
    }, 600);
    return () => window.clearTimeout(timer);
  }, [body, lastSavedBody, mediaId]);

  useEffect(() => {
    const element = titleRef.current;
    if (!element) return;
    element.style.height = "0px";
    element.style.height = `${element.scrollHeight}px`;
  }, [title]);

  const refreshEnhancement = useCallback(async () => {
    const response = await fetch(`/api/notes/${mediaId}/enhance`);
    if (!response.ok) throw new Error("enhance_status_failed");
    const data = (await response.json()) as {
      titleSuggested: string | null;
      summary: string | null;
      actionItems: unknown;
      templateId: string | null;
      generationStatus: GenerationStatus;
    };

    setGenerationStatus(data.generationStatus);
    if (data.templateId) setGeneratedTemplateId(data.templateId);
    setActionItems(normalizeActionItems(data.actionItems));
    if (data.generationStatus === "complete") void reloadReview();
    if (data.summary) {
      setEnhancedSummary(data.summary);
      setViewMode("enhanced");
      setEnhanceError(null);
    }
    if (data.titleSuggested && !title.trim() && !lastSavedTitle.trim()) {
      setTitle(data.titleSuggested);
      setLastSavedTitle(data.titleSuggested);
    }
  }, [lastSavedTitle, mediaId, reloadReview, title]);

  // Poll the slim statusOnly variant while generating (backoff + hidden-tab
  // pause + 10-minute give-up via useStatusPoll); fetch the full payload
  // exactly once when the status flips. The old 3s setInterval fetched the
  // entire summary/chapters/actionItems jsonb every tick, forever, even in
  // backgrounded tabs — the note page's dominant egress.
  useStatusPoll(
    generationStatus === "pending" || generationStatus === "streaming",
    async () => {
      try {
        const response = await fetch(`/api/notes/${mediaId}/enhance?statusOnly=1`);
        if (!response.ok) throw new Error("enhance_status_failed");
        const data = (await response.json()) as {
          generationStatus: GenerationStatus;
        };
        if (data.generationStatus !== "pending" && data.generationStatus !== "streaming") {
          await refreshEnhancement();
        }
      } catch {
        setEnhanceError("Could not refresh generated notes.");
      }
    },
    {
      onGiveUp: () =>
        setEnhanceError(
          "Still generating after 10 minutes — reload the page to check again."
        ),
    }
  );

  const refreshObsidianStatus = useCallback(async () => {
    const response = await fetch(`/api/notes/${mediaId}/obsidian-status`);
    if (!response.ok) throw new Error("obsidian_status_failed");
    const data = (await response.json()) as {
      status: "idle" | "queued" | "synced";
      path: string;
    };
    setObsidianSaveState(data.status);
    setObsidianPath(data.path);
  }, [mediaId]);

  useEffect(() => {
    if (!actionsOpen) return;
    void refreshObsidianStatus().catch(() => undefined);
  }, [actionsOpen, refreshObsidianStatus]);

  useStatusPoll(
    obsidianSaveState === "queued",
    () => refreshObsidianStatus().catch(() => undefined),
    { initialMs: 5000 }
  );

  // Failed notes had no in-product recovery on web: the type-agnostic
  // retry endpoint existed, but only the video card menu called it.
  async function retryProcessing() {
    setRetryBusy(true);
    try {
      const res = await fetch(`/api/recordings/${mediaId}/retry`, {
        method: "POST",
      });
      const body = (await res.json().catch(() => null)) as {
        message?: string;
      } | null;
      if (!res.ok) {
        toast.error(body?.message ?? `Retry failed (${res.status}).`);
        return;
      }
      toast.success("Retry started.");
      window.setTimeout(() => window.location.reload(), 500);
    } finally {
      setRetryBusy(false);
    }
  }

  async function saveTitle() {
    const trimmed = title.trim();
    if (!trimmed || trimmed === lastSavedTitle) return;
    setTitleState("saving");
    try {
      const response = await fetch(`/api/recordings/${mediaId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: trimmed }),
      });
      if (!response.ok) throw new Error("title_failed");
      setLastSavedTitle(trimmed);
      setTitleState("saved");
    } catch {
      setTitleState("error");
    }
  }

  async function saveBodyNow() {
    if (body === lastSavedBody) return;
    setSaveState("saving");
    const response = await fetch(`/api/notes/${mediaId}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ body }),
    });
    if (!response.ok) throw new Error("save_failed");
    setLastSavedBody(body);
    setSaveState("saved");
  }

  async function generateNotes() {
    if (!transcriptText.trim()) return;
    setGenerationStatus("pending");
    setEnhanceError(null);
    setEnhancedSummary(null);
    setActionItems([]);
    setViewMode("original");
    try {
      await saveBodyNow();
      const response = await fetch(`/api/notes/${mediaId}/enhance`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ templateId }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(
          typeof data.error === "string" ? data.error : "enhance_failed"
        );
      }
      await refreshEnhancement();
    } catch (err) {
      setGenerationStatus("failed");
      setEnhanceError(
        err instanceof Error && err.message === "transcript_not_ready"
          ? "Transcript is still processing."
          : "Could not generate notes."
      );
    }
  }

  async function updateTemplate(nextTemplateId: string) {
    if (nextTemplateId === templateId) {
      setTemplatePickerOpen(false);
      return;
    }
    const previous = templateId;
    setTemplateId(nextTemplateId);
    setTemplatePickerOpen(false);
    setTemplateState("saving");
    try {
      const response = await fetch(`/api/notes/${mediaId}/template`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ templateId: nextTemplateId }),
      });
      if (!response.ok) throw new Error("template_failed");
      setTemplateState("idle");
      if (enhancedSummary) setViewMode("original");
    } catch {
      setTemplateId(previous);
      setTemplateState("error");
    }
  }

  async function updateFolder(nextFolderId: string | null) {
    if (nextFolderId === folderId) {
      setFolderPickerOpen(false);
      return;
    }
    const previousFolderId = folderId;
    setFolderId(nextFolderId);
    setFolderPickerOpen(false);
    setFolderState("saving");
    try {
      const response = await fetch(`/api/recordings/${mediaId}/folder`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ folderId: nextFolderId }),
      });
      if (!response.ok) throw new Error("folder_failed");
      setFolderState("saved");
    } catch {
      setFolderId(previousFolderId);
      setFolderState("error");
    }
  }

  async function updateAttendees(nextPersonIds: string[]) {
    const uniqueIds = Array.from(new Set(nextPersonIds));
    const previousIds = attendeeIds;
    const previousLegacyNames = legacyAttendeeNames;
    setAttendeeIds(uniqueIds);
    setLegacyAttendeeNames([]);
    setAttendeePickerOpen(false);
    setAttendeeState("saving");
    try {
      const response = await fetch(`/api/recordings/${mediaId}/attendees`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ personIds: uniqueIds }),
      });
      if (!response.ok) throw new Error("attendees_failed");
      const data = (await response.json()) as { attendees?: string[] };
      setAttendeeIds(Array.isArray(data.attendees) ? data.attendees : uniqueIds);
      setAttendeeState("saved");
    } catch {
      setAttendeeIds(previousIds);
      setLegacyAttendeeNames(previousLegacyNames);
      setAttendeeState("error");
    }
  }

  async function createAttendeePerson(input: {
    displayName: string;
    email: string | null;
  }): Promise<NotePerson> {
    const response = await fetch("/api/people", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error("person_create_failed");
    const person = (await response.json()) as NotePerson;
    const normalized = {
      id: person.id,
      displayName: person.displayName,
      email: person.email ?? null,
      isSelf: person.isSelf ?? false,
    };
    setPeopleState((current) => [normalized, ...current]);
    return normalized;
  }

  async function requestObsidianSave() {
    setObsidianSaveState("saving");
    try {
      const response = await fetch(`/api/notes/${mediaId}/obsidian-save`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!response.ok) throw new Error("obsidian_save_failed");
      const data = (await response.json()) as { path?: string; status?: string };
      setObsidianPath(typeof data.path === "string" ? data.path : null);
      setObsidianSaveState(data.status === "queued" ? "queued" : "idle");
    } catch {
      setObsidianSaveState("error");
    }
  }

  async function applyDictionaryToTranscript() {
    if (!transcriptText.trim()) return;
    setDictionaryApplyState("applying");
    setEnhanceError(null);
    try {
      const response = await fetch(`/api/notes/${mediaId}/dictionary/reapply`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = (await response.json().catch(() => ({}))) as {
        changed?: boolean;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(data.error ?? "dictionary_reapply_failed");
      }
      if (!data.changed) {
        setDictionaryApplyState("unchanged");
        return;
      }
      setDictionaryApplyState("applied");
      setGenerationStatus("pending");
      setEnhancedSummary(null);
      setViewMode("original");
      setActionsOpen(false);
      window.setTimeout(() => window.location.reload(), 250);
    } catch {
      setDictionaryApplyState("error");
    }
  }

  async function uploadAttachmentFiles(files: File[]) {
    const imageFiles = files.filter((file) => file.type.startsWith("image/"));
    if (imageFiles.length === 0) return;

    setAttachmentState("uploading");
    setAttachmentError(null);
    try {
      for (const file of imageFiles) {
        const formData = new FormData();
        formData.append("file", file);
        const response = await fetch(`/api/notes/${mediaId}/attachments`, {
          method: "POST",
          body: formData,
        });
        const data = (await response.json().catch(() => ({}))) as {
          attachment?: NoteAttachment;
          error?: string;
        };
        if (!response.ok || !data.attachment) {
          throw new Error(data.error ?? "attachment_upload_failed");
        }
        setAttachments((current) => [data.attachment!, ...current]);
      }
      setAttachmentState("idle");
    } catch {
      setAttachmentState("error");
      setAttachmentError("Could not attach image.");
    }
  }

  async function removeAttachment(attachmentId: string) {
    const previous = attachments;
    setAttachments((current) =>
      current.filter((attachment) => attachment.id !== attachmentId)
    );
    try {
      const response = await fetch(
        `/api/notes/${mediaId}/attachments/${attachmentId}`,
        { method: "DELETE" }
      );
      if (!response.ok) throw new Error("delete_failed");
    } catch {
      setAttachments(previous);
      setAttachmentError("Could not remove image.");
    }
  }

  function handleAttachmentDrag(event: DragEvent<HTMLElement>) {
    if (!hasDraggedImage(event)) return;
    event.preventDefault();
    setDraggingAttachment(true);
  }

  function handleAttachmentDragLeave(event: DragEvent<HTMLElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDraggingAttachment(false);
  }

  function handleAttachmentDrop(event: DragEvent<HTMLElement>) {
    if (!hasDraggedImage(event)) return;
    event.preventDefault();
    setDraggingAttachment(false);
    void uploadAttachmentFiles(Array.from(event.dataTransfer.files));
  }

  const seekTo = useCallback(
    (
      sec: number,
      options: { play?: boolean; updateHash?: boolean } = {}
    ) => {
      const audio = audioRef.current;
      if (!audio) return;
      const duration =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : audioDurationSec;
      const nextTime =
        Number.isFinite(duration) && duration > 0
          ? Math.min(Math.max(0, sec), duration)
          : Math.max(0, sec);
      try {
        audio.currentTime = nextTime;
      } catch {
        return;
      }
      setCurrentTime(nextTime);
      if (options.updateHash) {
        replaceTimestampHash(nextTime);
      }
      if (options.play ?? true) {
        audio.play().catch(() => undefined);
      }
    },
    [audioDurationSec]
  );

  function applyInitialHashSeek() {
    if (hashSeekAppliedRef.current) return;
    const hashTime = parseTimestampHash();
    if (hashTime == null) return;
    hashSeekAppliedRef.current = true;
    seekTo(hashTime, { play: true });
  }

  function seekWaveformToClientX(clientX: number, play: boolean) {
    const waveform = waveformRef.current;
    if (!waveform || !canSeekAudio) return;
    const rect = waveform.getBoundingClientRect();
    if (rect.width <= 0) return;
    const fraction = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    seekTo(fraction * audioDurationSec, { play });
  }

  function handleWaveformPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !canSeekAudio) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setScrubbingWaveform(true);
    seekWaveformToClientX(event.clientX, playing);
  }

  function handleWaveformPointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!scrubbingWaveform) return;
    event.preventDefault();
    seekWaveformToClientX(event.clientX, playing);
  }

  function handleWaveformPointerUp(event: PointerEvent<HTMLDivElement>) {
    if (!scrubbingWaveform) return;
    event.preventDefault();
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // Pointer capture can already be gone after a browser cancel.
    }
    setScrubbingWaveform(false);
  }

  function handleWaveformKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!canSeekAudio) return;
    const step = event.shiftKey ? 15 : 5;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      seekTo(currentTime - step, { play: playing });
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      seekTo(currentTime + step, { play: playing });
    } else if (event.key === "Home") {
      event.preventDefault();
      seekTo(0, { play: playing });
    } else if (event.key === "End") {
      event.preventDefault();
      seekTo(audioDurationSec, { play: playing });
    }
  }

  function handleActionItemSeek(sec: number) {
    seekTo(sec, { play: true, updateHash: true });
  }

  function togglePlay() {
    if (!audioRef.current) return;
    if (audioRef.current.paused) {
      audioRef.current.play().catch(() => undefined);
    } else {
      audioRef.current.pause();
    }
  }

  const showingEnhanced = viewMode === "enhanced" && !!enhancedSummary;
  const generating =
    generationStatus === "pending" || generationStatus === "streaming";
  const isLive = status === "uploading";
  const dateLabel = datePillLabel(new Date(createdAt));
  const segmentClass = (active: boolean) =>
    cn(
      "inline-flex h-7 items-center gap-1.5 rounded-full text-xs font-medium transition-colors",
      active
        ? "bg-bg-raised px-3 text-text shadow-sm"
        : "px-2.5 text-text-muted hover:text-text"
    );

  function onNotesSegment() {
    if (tab !== "notes") {
      setTab("notes");
      return;
    }
    if (enhancedSummary) {
      setViewMode((mode) => (mode === "enhanced" ? "original" : "enhanced"));
    }
  }

  async function copyNoteText() {
    const text = showingEnhanced && enhancedSummary ? enhancedSummary : body;
    try {
      await navigator.clipboard.writeText([title.trim(), text].filter(Boolean).join("\n\n"));
      toast.success("Note copied.");
    } catch {
      toast.error("Could not copy.");
    }
  }

  async function copyNoteLink() {
    try {
      await navigator.clipboard.writeText(window.location.href.split("#")[0]);
      toast.success("Link copied.");
    } catch {
      toast.error("Could not copy the link.");
    }
  }

  return (
    <div
      className="min-h-screen bg-bg pb-40 text-text"
      onDragEnter={handleAttachmentDrag}
      onDragOver={handleAttachmentDrag}
      onDragLeave={handleAttachmentDragLeave}
      onDrop={handleAttachmentDrop}
    >
      {draggingAttachment && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm">
          <div className="rounded-xl border border-dashed border-ai/70 bg-bg-elevated/95 px-8 py-6 text-center shadow-2xl shadow-black/40">
            <ImagePlus className="mx-auto h-7 w-7 text-ai" />
            <p className="mt-3 text-sm font-semibold text-text">
              Drop images to attach
            </p>
            <p className="mt-1 text-xs text-text-subtle">
              Screenshots, slides, whiteboards, and product screens become note context.
            </p>
          </div>
        </div>
      )}

      <header className="sticky top-0 z-20 bg-bg/90 backdrop-blur">
        <div className="mx-auto flex max-w-[760px] items-center justify-between gap-2 px-4 py-3 sm:px-6">
          <Link
            href="/?tab=notes"
            aria-label="Back to notes"
            className="inline-flex h-8 items-center gap-1 rounded-full border border-border bg-bg-elevated/60 px-2.5 text-text-muted transition-colors hover:bg-bg-subtle hover:text-text"
          >
            <ChevronLeft className="h-4 w-4" />
            <Home className="h-3.5 w-3.5" />
          </Link>
          <div className="flex items-center gap-1.5">
            {status !== "ready" && <Badge variant={status}>{status}</Badge>}
            {status === "failed" && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                disabled={retryBusy}
                onClick={() => void retryProcessing()}
              >
                <RotateCcw className="mr-1 h-3 w-3" />
                Retry
              </Button>
            )}
            <div className="relative">
              <ChromeIconButton
                label="More note actions"
                onClick={() => setActionsOpen((open) => !open)}
              >
                <MoreHorizontal className="h-4 w-4" />
              </ChromeIconButton>
              {actionsOpen && (
                <NoteActionsMenu
                  mediaId={mediaId}
                  hasTranscript={!!transcriptText.trim()}
                  dictionaryApplyState={dictionaryApplyState}
                  obsidianSaveState={obsidianSaveState}
                  obsidianPath={obsidianPath}
                  onRequestObsidianSave={requestObsidianSave}
                  onApplyDictionary={applyDictionaryToTranscript}
                />
              )}
            </div>
            <div className="relative">
              <ChromeIconButton
                label={currentFolder ? `In ${currentFolder.name}. Change folder` : "Add to folder"}
                onClick={() => setFolderPickerOpen((open) => !open)}
              >
                <FolderInput className="h-4 w-4" />
              </ChromeIconButton>
              {folderPickerOpen && (
                <FolderPickerPopover
                  folders={folders}
                  selectedFolderId={folderId}
                  onSelect={updateFolder}
                  onClose={() => setFolderPickerOpen(false)}
                />
              )}
            </div>
            <ChromeIconButton label="Copy link" onClick={() => void copyNoteLink()}>
              <Link2 className="h-4 w-4" />
            </ChromeIconButton>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[760px] flex-col px-4 sm:px-6">
        <section className="mt-6">
          <textarea
            ref={titleRef}
            value={title}
            rows={1}
            onChange={(event) =>
              setTitle(event.target.value.replace(/\s*\n+\s*/g, " "))
            }
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
            onBlur={saveTitle}
            placeholder="New note"
            className={cn(
              "block max-h-40 min-h-[2.4rem] w-full resize-none overflow-hidden border-none bg-transparent px-0 font-serif text-[1.75rem] font-normal leading-[1.15] tracking-[-0.01em] text-text outline-none placeholder:text-text-subtle sm:text-[1.875rem]",
              !title.trim() && "text-text-subtle"
            )}
          />
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-0.5 rounded-full border border-border bg-bg-elevated p-[3px]">
              <button
                type="button"
                onClick={onNotesSegment}
                className={segmentClass(tab === "notes")}
                title={
                  tab === "notes" && enhancedSummary
                    ? showingEnhanced
                      ? "Show my notes"
                      : "Show enhanced notes"
                    : undefined
                }
              >
                {showingEnhanced ? (
                  <Sparkles className="h-3.5 w-3.5 text-ai" />
                ) : (
                  <FileText className="h-3.5 w-3.5" />
                )}
                {tab === "notes" && (showingEnhanced ? "Enhanced" : "My notes")}
                {tab === "notes" && enhancedSummary && (
                  <ChevronsUpDown className="h-3 w-3 text-text-subtle" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setTab("transcript")}
                className={segmentClass(tab === "transcript")}
                aria-label="Transcript"
              >
                {isLive ? <LiveDots /> : <AudioLines className="h-3.5 w-3.5" />}
                {tab === "transcript" && "Transcript"}
              </button>
            </div>
            <button
              type="button"
              onClick={() => setTemplatePickerOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-bg-elevated/60 px-3 text-xs font-medium text-text-muted transition-colors hover:bg-bg-subtle hover:text-text"
              title="Note template"
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span className="max-w-[12rem] truncate">{selectedTemplate?.name ?? "Template"}</span>
            </button>
            {isLive && (
              <span className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-bg-elevated/60 px-3 text-xs font-medium text-text">
                <span className="h-2 w-2 animate-pulse rounded-full bg-recording" />
                Recording on desktop
              </span>
            )}
            <span className="flex-1" />
            <div className="relative">
              <button
                type="button"
                onClick={() => setDatePopoverOpen((open) => !open)}
                className="inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-bg-elevated/60 px-3 text-xs font-medium text-text-muted transition-colors hover:bg-bg-subtle hover:text-text"
                aria-label={`${meetingDate}. Date and attendees`}
              >
                <Calendar className="h-3.5 w-3.5" />
                {dateLabel}
              </button>
              {datePopoverOpen && (
                <DatePopover
                  meetingDate={meetingDate}
                  durationLabel={durationLabel}
                  attendeeLabel={attendeeLabel}
                  onEditAttendees={() => {
                    setDatePopoverOpen(false);
                    setAttendeePickerOpen(true);
                  }}
                  onClose={() => setDatePopoverOpen(false)}
                />
              )}
              {attendeePickerOpen && (
                <AttendeePickerPopover
                  people={externalPeople}
                  selectedIds={attendeeIds}
                  busy={attendeeState === "saving"}
                  onSave={updateAttendees}
                  onCreatePerson={createAttendeePerson}
                  onClose={() => setAttendeePickerOpen(false)}
                />
              )}
            </div>
          </div>
          <div className="mt-2 flex min-h-4 flex-wrap items-center gap-3 text-xs">
            <SaveIndicator state={titleState} />
            {templateState === "saving" && (
              <span className="text-text-subtle">Saving template</span>
            )}
            {templateState === "error" && (
              <span className="text-destructive">Template not saved</span>
            )}
            <SaveIndicator state={attendeeState} />
            <SaveIndicator state={folderState} />
          </div>
        </section>

        {tab === "notes" && <MeetingAgendas key={mediaId} mediaId={mediaId} />}
        {tab === "transcript" ? (
          <section className="mt-4 flex-1">
            {transcriptText.trim() ? (
              <TranscriptPanel
                mediaId={mediaId}
                words={transcriptWords}
                transcriptVersion={transcriptVersion}
                fullText={transcriptText}
                currentTime={currentTime}
                onSeek={(sec) => seekTo(sec)}
                people={peopleState}
                speakerAssignments={speakerAssignmentsState}
                onSpeakerAssignmentsChange={setSpeakerAssignmentsState}
                tone="neutral"
              />
            ) : (
              <p className="py-10 text-center text-sm text-text-subtle">
                {status === "ready" ? "No transcript for this note." : "The transcript will appear here once it's ready."}
              </p>
            )}
          </section>
        ) : (
          <section className="mt-4 flex-1">
            <NoteAttachments
              attachments={attachments.filter(
                (attachment) => attachment.kind !== SCREENSHOT_KIND
              )}
              state={attachmentState}
              error={attachmentError}
              onUpload={uploadAttachmentFiles}
              onRemove={removeAttachment}
            />
            <NoteScreenshots
              screenshots={attachments.filter(
                (attachment) => attachment.kind === SCREENSHOT_KIND
              )}
              onRemove={removeAttachment}
            />
            <div className="mt-4">
              {showingEnhanced && enhancedSummary ? (
                <EnhancedMarkdown markdown={enhancedSummary} />
              ) : (
                <Textarea
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder="Write notes"
                  className="min-h-[46vh] resize-none border-0 bg-transparent px-0 py-0 text-base leading-[1.6] text-text-muted shadow-none placeholder:text-text-subtle focus-visible:ring-0 focus-visible:ring-offset-0"
                />
              )}
            </div>
            <div className="mt-3 flex items-center gap-2 text-xs text-text-subtle">
              <SaveIndicator state={saveState} />
            </div>
            {review.active ? (
              <ActionItemReview key={mediaId} mediaId={mediaId} review={review} onSeek={handleActionItemSeek} />
            ) : (
              showingEnhanced &&
              review.loaded && (
                <ActionItemsBlock actionItems={actionItems} onSeek={handleActionItemSeek} />
              )
            )}
          </section>
        )}
      </main>

      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 px-4 pb-4 pt-3">
        <div className="pointer-events-auto mx-auto flex max-w-[760px] flex-col items-center gap-2">
          <GenerateNotesPill
            generating={generating}
            generationStatus={generationStatus}
            hasTranscript={!!transcriptText.trim()}
            hasEnhancedSummary={!!enhancedSummary}
            selectedTemplateName={selectedTemplate?.name ?? "template"}
            generatedTemplateName={generatedTemplate?.name ?? null}
            enhancedUsesSelectedTemplate={enhancedUsesSelectedTemplate}
            error={enhanceError}
            onGenerate={generateNotes}
          />
          <div className="flex w-full items-center gap-2 rounded-full border border-border bg-bg-elevated p-1.5 pl-2 shadow-lg shadow-black/20">
            <button
              type="button"
              onClick={togglePlay}
              disabled={!audioUrl}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-bg-subtle text-text transition-colors hover:bg-bg-raised disabled:opacity-50"
              aria-label={playing ? "Pause audio" : "Play audio"}
            >
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </button>
            <div
              ref={waveformRef}
              role="slider"
              tabIndex={canSeekAudio ? 0 : -1}
              aria-label="Seek audio"
              aria-valuemin={0}
              aria-valuemax={Math.round(audioDurationSec)}
              aria-valuenow={Math.round(currentTime)}
              aria-valuetext={`${formatAudioTime(currentTime)}${
                durationLabel ? ` of ${durationLabel}` : ""
              }`}
              onPointerDown={handleWaveformPointerDown}
              onPointerMove={handleWaveformPointerMove}
              onPointerUp={handleWaveformPointerUp}
              onPointerCancel={handleWaveformPointerUp}
              onKeyDown={handleWaveformKeyDown}
              className={cn(
                "relative min-w-0 flex-1 overflow-hidden rounded-full bg-bg-subtle outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ai/40",
                canSeekAudio ? "cursor-pointer" : "cursor-default opacity-80"
              )}
            >
              {waveformUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={waveformUrl}
                  alt=""
                  className="h-8 w-full object-cover opacity-70"
                />
              ) : (
                <span className="flex h-8 items-center px-3 text-xs text-text-subtle">
                  {status === "ready" ? "Waveform unavailable" : "Processing"}
                </span>
              )}
              <span
                className="pointer-events-none absolute inset-y-0 left-0 bg-ai-muted"
                style={{ width: `${progressPercent}%` }}
              />
              <span
                className="pointer-events-none absolute bottom-0 left-0 h-0.5 bg-ai"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <span className="hidden w-[78px] shrink-0 text-right text-xs tabular-nums text-text-subtle sm:block">
              {formatAudioTime(currentTime)}
              {durationLabel ? ` / ${durationLabel}` : ""}
            </span>
            <BarChip label="Copy text" onClick={() => void copyNoteText()}>
              <Copy className="h-3.5 w-3.5" />
            </BarChip>
            <BarChip
              label={
                obsidianSaveState === "saving"
                  ? "Saving…"
                  : obsidianSaveState === "queued"
                    ? "Queued"
                    : obsidianSaveState === "synced"
                      ? "Saved to Obsidian"
                      : "Save to Obsidian"
              }
              disabled={obsidianSaveState === "saving"}
              onClick={() => void requestObsidianSave()}
            >
              <HardDriveDownload className="h-3.5 w-3.5" />
            </BarChip>
          </div>
        </div>
        {audioUrl && (
          <audio
            ref={audioRef}
            src={audioUrl}
            preload="metadata"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onLoadedMetadata={(event) => {
              setAudioDurationFromMetadata(event.currentTarget.duration);
              applyInitialHashSeek();
            }}
            onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
            onEnded={() => setPlaying(false)}
          />
        )}
      </div>
      {templatePickerOpen && (
        <TemplatePickerDialog
          templates={templates}
          selectedTemplateId={templateId}
          onSelect={updateTemplate}
          onClose={() => setTemplatePickerOpen(false)}
        />
      )}
    </div>
  );
}

function ChromeIconButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="grid h-8 w-8 place-items-center rounded-full text-text-muted transition-colors hover:bg-bg-subtle hover:text-text"
    >
      {children}
    </button>
  );
}

function BarChip({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-border bg-bg-subtle px-2.5 text-xs font-medium text-text transition-colors hover:bg-bg-raised disabled:text-text-subtle md:px-3"
    >
      {children}
      <span className="hidden md:inline">{label}</span>
    </button>
  );
}

/** Three dots that breathe while a note is recording (desktop's LiveDots). */
function LiveDots() {
  return (
    <span className="inline-flex items-center gap-[3px]" aria-hidden>
      <span className="h-1 w-1 animate-pulse rounded-full bg-ai" />
      <span className="h-1 w-1 animate-pulse rounded-full bg-ai [animation-delay:150ms]" />
      <span className="h-1 w-1 animate-pulse rounded-full bg-ai [animation-delay:300ms]" />
    </span>
  );
}

function DatePopover({
  meetingDate,
  durationLabel,
  attendeeLabel,
  onEditAttendees,
  onClose,
}: {
  meetingDate: string;
  durationLabel: string | null;
  attendeeLabel: string;
  onEditAttendees: () => void;
  onClose: () => void;
}) {
  return (
    <>
      <button
        type="button"
        className="fixed inset-0 z-[55] cursor-default"
        aria-label="Close"
        onClick={onClose}
      />
      <div className="absolute right-0 top-10 z-[60] w-72 rounded-xl border border-border bg-bg-raised p-3 text-sm text-text shadow-2xl shadow-black/30">
        <p className="font-medium">{meetingDate}</p>
        {durationLabel && <p className="mt-0.5 text-xs text-text-subtle">{durationLabel} recorded</p>}
        <div className="mt-3 border-t border-border pt-3">
          <p className="text-xs text-text-subtle">Attendees</p>
          <p className="mt-1 text-text-muted">{attendeeLabel}</p>
          <Button variant="outline" size="sm" className="mt-3 w-full" onClick={onEditAttendees}>
            <Users className="h-3.5 w-3.5" />
            Edit attendees
          </Button>
        </div>
      </div>
    </>
  );
}

function SaveIndicator({ state }: { state: SaveState }) {
  if (state === "idle") return null;
  if (state === "saving") {
    return (
      <span className="inline-flex items-center gap-1 text-text-subtle">
        <RefreshCcw className="h-3 w-3 animate-spin" />
        Saving
      </span>
    );
  }
  if (state === "error") {
    return (
      <span className="inline-flex items-center gap-1 text-destructive">
        <CircleAlert className="h-3 w-3" />
        Not saved
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-ai">
      <Check className="h-3 w-3" />
      Saved
    </span>
  );
}

function FolderPickerPopover({
  folders,
  selectedFolderId,
  onSelect,
  onClose,
}: {
  folders: NoteFolder[];
  selectedFolderId: string | null;
  onSelect: (folderId: string | null) => void;
  onClose: () => void;
}) {
  return (
    <>
      <button
        type="button"
        className="fixed inset-0 z-[55] cursor-default"
        aria-label="Close folder picker"
        onClick={onClose}
      />
      <div className="absolute right-0 top-10 z-[60] w-64 overflow-hidden rounded-xl border border-border-strong bg-bg-elevated p-1.5 text-sm text-text shadow-2xl shadow-black/30">
        <button
          type="button"
          onClick={() => onSelect(null)}
          className={cn(
            "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-text-muted transition-colors hover:bg-bg-subtle hover:text-text",
            selectedFolderId === null && "bg-bg-subtle text-text"
          )}
        >
          <Folder className="h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate">Unfiled</span>
          {selectedFolderId === null && (
            <Check className="h-3.5 w-3.5 shrink-0 text-ai" />
          )}
        </button>
        {folders.length > 0 ? (
          <div className="max-h-72 overflow-y-auto">
            {folders.map((folder) => (
              <button
                key={folder.id}
                type="button"
                onClick={() => onSelect(folder.id)}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-text-muted transition-colors hover:bg-bg-subtle hover:text-text",
                  selectedFolderId === folder.id && "bg-bg-subtle text-text"
                )}
              >
                <Folder className="h-3.5 w-3.5 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{folder.name}</span>
                {selectedFolderId === folder.id && (
                  <Check className="h-3.5 w-3.5 shrink-0 text-ai" />
                )}
              </button>
            ))}
          </div>
        ) : (
          <p className="px-2.5 py-2 text-xs text-text-subtle">No folders yet</p>
        )}
      </div>
    </>
  );
}

function AttendeePickerPopover({
  people,
  selectedIds,
  busy,
  onSave,
  onCreatePerson,
  onClose,
}: {
  people: NotePerson[];
  selectedIds: string[];
  busy: boolean;
  onSave: (personIds: string[]) => void;
  onCreatePerson: (input: {
    displayName: string;
    email: string | null;
  }) => Promise<NotePerson>;
  onClose: () => void;
}) {
  const [draftIds, setDraftIds] = useState(selectedIds);
  const [query, setQuery] = useState("");
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const draftSet = useMemo(() => new Set(draftIds), [draftIds]);
  const filteredPeople = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return people;
    return people.filter((person) => {
      return (
        person.displayName.toLowerCase().includes(q) ||
        (person.email ?? "").toLowerCase().includes(q)
      );
    });
  }, [people, query]);

  function togglePerson(id: string) {
    setDraftIds((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      return [...current, id];
    });
  }

  async function createPerson() {
    const displayName = newName.trim();
    const email = newEmail.trim();
    if (!displayName) return;
    setCreating(true);
    setError(null);
    try {
      const person = await onCreatePerson({
        displayName,
        email: email || null,
      });
      setDraftIds((current) =>
        current.includes(person.id) ? current : [...current, person.id]
      );
      setNewName("");
      setNewEmail("");
      setQuery("");
    } catch {
      setError("Could not add person");
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="fixed inset-0 z-[55] cursor-default"
        aria-label="Close attendee picker"
        onClick={onClose}
      />
      <div className="absolute right-0 top-10 z-[60] w-80 overflow-hidden rounded-xl border border-border-strong bg-bg-elevated p-2 text-sm text-text shadow-2xl shadow-black/30">
        <div className="rounded-lg bg-bg-subtle/70 px-2.5 py-2">
          <div className="flex items-center gap-2 text-text">
            <Users className="h-3.5 w-3.5 text-text-subtle" />
            <span className="min-w-0 flex-1 truncate font-medium">Me</span>
            <Check className="h-3.5 w-3.5 text-ai" />
          </div>
        </div>
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search people"
          className="mt-2 h-9 text-sm"
        />
        <div className="mt-2 max-h-48 overflow-y-auto">
          {filteredPeople.length > 0 ? (
            filteredPeople.map((person) => {
              const selected = draftSet.has(person.id);
              return (
                <button
                  key={person.id}
                  type="button"
                  onClick={() => togglePerson(person.id)}
                  className={cn(
                    "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-bg-subtle",
                    selected ? "text-text" : "text-text-muted"
                  )}
                >
                  <span
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                      selected
                        ? "border-ai bg-ai text-accent-fg"
                        : "border-border"
                    )}
                  >
                    {selected && <Check className="h-3 w-3" strokeWidth={3} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{person.displayName}</span>
                    {person.email && (
                      <span className="block truncate text-xs text-text-subtle">
                        {person.email}
                      </span>
                    )}
                  </span>
                </button>
              );
            })
          ) : (
            <p className="px-2.5 py-2 text-xs text-text-subtle">No people found</p>
          )}
        </div>
        <div className="mt-2 border-t border-border pt-2">
          <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              placeholder="Name"
              className="h-9 text-sm"
            />
            <Input
              value={newEmail}
              onChange={(event) => setNewEmail(event.target.value)}
              placeholder="Email"
              type="email"
              className="h-9 text-sm"
            />
            <Button
              type="button"
              size="sm"
              onClick={createPerson}
              disabled={creating || !newName.trim()}
              className="h-9"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </Button>
          </div>
          {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
        </div>
        <div className="mt-3 flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => onSave(draftIds)}
            disabled={busy || creating}
          >
            Save
          </Button>
        </div>
      </div>
    </>
  );
}

function NoteAttachments({
  attachments,
  state,
  error,
  onUpload,
  onRemove,
}: {
  attachments: NoteAttachment[];
  state: AttachmentSaveState;
  error: string | null;
  onUpload: (files: File[]) => void;
  onRemove: (attachmentId: string) => void;
}) {
  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-full border border-border bg-bg-subtle/80 px-3 text-sm font-medium text-text-muted transition-colors hover:bg-bg-elevated hover:text-text">
          <ImagePlus className="h-4 w-4 text-ai" />
          {state === "uploading" ? "Attaching..." : "Attach images"}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            multiple
            className="sr-only"
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              onUpload(files);
            }}
          />
        </label>
        {error && <span className="text-xs text-destructive">{error}</span>}
      </div>

      {attachments.length > 0 && (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {attachments.map((attachment) => (
            <div
              key={attachment.id}
              className="group relative overflow-hidden rounded-lg border border-border bg-bg-subtle"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={attachment.url}
                alt={attachment.filename}
                className="aspect-[4/3] w-full object-cover"
              />
              <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent p-2">
                <p className="truncate text-xs font-medium text-white">
                  {attachment.filename}
                </p>
                <p className="text-[11px] text-white/60">
                  {formatAttachmentSize(attachment.byteSize)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onRemove(attachment.id)}
                className="absolute right-1.5 top-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-white opacity-0 transition-opacity hover:bg-destructive/80 group-hover:opacity-100"
                aria-label={`Remove ${attachment.filename}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Frames the desktop app saved from the meeting window, oldest first. */
function NoteScreenshots({
  screenshots,
  onRemove,
}: {
  screenshots: NoteAttachment[];
  onRemove: (attachmentId: string) => void;
}) {
  if (screenshots.length === 0) return null;
  const ordered = [...screenshots].sort(
    (a, b) => (a.offsetMs ?? 0) - (b.offsetMs ?? 0)
  );
  return (
    <div className="mt-5">
      <p className="text-xs font-medium uppercase tracking-wide text-text-subtle">
        Meeting screenshots
      </p>
      <div className="mt-2 flex gap-2 overflow-x-auto pb-2">
        {ordered.map((screenshot) => (
          <div
            key={screenshot.id}
            className="group relative w-44 shrink-0 overflow-hidden rounded-lg border border-border bg-bg-subtle"
          >
            <a href={screenshot.url} target="_blank" rel="noreferrer">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={screenshot.url}
                alt={screenshot.description || "Meeting screenshot"}
                title={screenshot.description ?? undefined}
                loading="lazy"
                className="aspect-video w-full object-cover"
              />
            </a>
            {screenshot.offsetMs !== null && (
              <span className="absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-white">
                {formatScreenshotOffset(screenshot.offsetMs)}
              </span>
            )}
            {screenshot.description && (
              <p className="line-clamp-2 px-2 py-1.5 text-[11px] leading-snug text-text-muted">
                {screenshot.description}
              </p>
            )}
            <button
              type="button"
              onClick={() => onRemove(screenshot.id)}
              className="absolute right-1.5 top-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/65 text-white opacity-0 transition-opacity hover:bg-destructive/80 group-hover:opacity-100"
              aria-label="Remove screenshot"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function NoteActionsMenu({
  mediaId,
  hasTranscript,
  dictionaryApplyState,
  obsidianSaveState,
  obsidianPath,
  onRequestObsidianSave,
  onApplyDictionary,
}: {
  mediaId: string;
  hasTranscript: boolean;
  dictionaryApplyState: DictionaryApplyState;
  obsidianSaveState: ObsidianSaveState;
  obsidianPath: string | null;
  onRequestObsidianSave: () => void;
  onApplyDictionary: () => void;
}) {
  return (
    <div className="absolute right-0 top-10 z-50 w-72 overflow-hidden rounded-lg border border-border bg-bg-elevated p-1.5 text-sm shadow-2xl shadow-black/35">
      <MenuDownloadLink
        href={`/api/notes/${mediaId}/export.md`}
        icon={<FileDown className="h-4 w-4" />}
        label="Download full meeting .md"
      />
      <MenuDownloadLink
        href={`/api/notes/${mediaId}/transcript.md`}
        icon={<FileText className="h-4 w-4" />}
        label="Download transcript .md"
      />
      <MenuDownloadLink
        href={`/api/notes/${mediaId}/export.json`}
        icon={<FileJson className="h-4 w-4" />}
        label="Download note .json"
      />
      <div className="my-1 border-t border-border" />
      <button
        type="button"
        onClick={onApplyDictionary}
        disabled={!hasTranscript || dictionaryApplyState === "applying"}
        className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-text-muted transition-colors hover:bg-bg-subtle hover:text-text disabled:opacity-60"
      >
        <RefreshCcw className="h-4 w-4 text-ai" />
        <span className="min-w-0 flex-1">
          <span className="block">
            {dictionaryApplyState === "applying"
              ? "Applying dictionary"
              : "Apply dictionary & regenerate"}
          </span>
          {dictionaryApplyState === "unchanged" && (
            <span className="mt-0.5 block text-[11px] text-text-subtle">
              No matching corrections found.
            </span>
          )}
          {dictionaryApplyState === "error" && (
            <span className="mt-0.5 block text-[11px] text-destructive">
              Could not apply dictionary.
            </span>
          )}
        </span>
      </button>
      <button
        type="button"
        onClick={onRequestObsidianSave}
        disabled={obsidianSaveState === "saving"}
        className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-text-muted transition-colors hover:bg-bg-subtle hover:text-text disabled:opacity-60"
      >
        <HardDriveDownload className="h-4 w-4 text-ai" />
        <span className="min-w-0 flex-1">
          <span className="block">
            {obsidianSaveState === "saving"
              ? "Queueing Obsidian save"
              : obsidianSaveState === "queued"
                ? "Queued for Obsidian"
                : obsidianSaveState === "synced"
                  ? "Synced to Obsidian"
                : "Save to Obsidian"}
          </span>
          {obsidianPath && (
            <span className="mt-0.5 block truncate font-mono text-[11px] text-text-subtle">
              {obsidianPath}
            </span>
          )}
          {obsidianSaveState === "synced" && (
            <span className="mt-0.5 block text-[11px] text-text-subtle">
              Click to save again.
            </span>
          )}
          {obsidianSaveState === "error" && (
            <span className="mt-0.5 block text-[11px] text-destructive">
              Could not queue save.
            </span>
          )}
        </span>
      </button>
    </div>
  );
}

function MenuDownloadLink({
  href,
  icon,
  label,
}: {
  href: string;
  icon: ReactNode;
  label: string;
}) {
  return (
    <a
      href={href}
      className="flex items-center gap-2 rounded-md px-2.5 py-2 text-text-muted transition-colors hover:bg-bg-subtle hover:text-text"
    >
      <span className="text-text-subtle">{icon}</span>
      <span>{label}</span>
    </a>
  );
}

/** Floating pill above the bottom bar (desktop's Generate notes pill). */
function GenerateNotesPill({
  generating,
  generationStatus,
  hasTranscript,
  hasEnhancedSummary,
  selectedTemplateName,
  generatedTemplateName,
  enhancedUsesSelectedTemplate,
  error,
  onGenerate,
}: {
  generating: boolean;
  generationStatus: GenerationStatus;
  hasTranscript: boolean;
  hasEnhancedSummary: boolean;
  selectedTemplateName: string;
  generatedTemplateName: string | null;
  enhancedUsesSelectedTemplate: boolean;
  error: string | null;
  onGenerate: () => void;
}) {
  if (generating) {
    return (
      <span className="inline-flex items-center gap-2 rounded-full border border-border bg-bg-elevated px-4 py-2 text-sm font-medium text-text shadow-lg shadow-black/20">
        <LoaderCircle className="h-4 w-4 animate-spin text-ai" />
        Enhancing notes
      </span>
    );
  }
  if (!hasTranscript) return null;
  // Once generated with the chosen template, the pill only offers a regenerate
  // when something changed (template) or the last run failed.
  const stale = hasEnhancedSummary && !enhancedUsesSelectedTemplate;
  if (hasEnhancedSummary && !stale && generationStatus !== "failed" && !error) {
    return null;
  }
  return (
    <div className="flex flex-col items-center gap-1.5">
      <button
        type="button"
        onClick={onGenerate}
        className="inline-flex items-center gap-2 rounded-full bg-ai px-4 py-2 text-sm font-medium text-accent-fg shadow-lg shadow-black/20 transition-opacity hover:opacity-90"
      >
        <Sparkles className="h-4 w-4" />
        {generationStatus === "failed"
          ? "Try again"
          : hasEnhancedSummary
            ? "Regenerate notes"
            : "Generate notes"}
      </button>
      {stale && (
        <p className="rounded-full bg-bg-elevated/90 px-3 py-1 text-center text-xs text-text-subtle">
          Current notes used {generatedTemplateName ?? "another template"}.
          Regenerate to use {selectedTemplateName}.
        </p>
      )}
      {error && (
        <p className="rounded-full bg-bg-elevated/90 px-3 py-1 text-xs text-destructive">{error}</p>
      )}
    </div>
  );
}

function TemplatePickerDialog({
  templates,
  selectedTemplateId,
  onSelect,
  onClose,
}: {
  templates: NoteTemplate[];
  selectedTemplateId: string;
  onSelect: (templateId: string) => void;
  onClose: () => void;
}) {
  const [previewId, setPreviewId] = useState(selectedTemplateId);
  const preview =
    templates.find((template) => template.id === previewId) ?? templates[0];
  const grouped = useMemo(() => {
    const map = new Map<string, NoteTemplate[]>();
    for (const template of templates) {
      const items = map.get(template.category) ?? [];
      items.push(template);
      map.set(template.category, items);
    }
    return Array.from(map.entries());
  }, [templates]);

  if (!preview) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 px-4 backdrop-blur-sm">
      <div className="flex max-h-[78vh] w-full max-w-4xl overflow-hidden rounded-xl border border-border bg-bg-elevated shadow-2xl shadow-black/40">
        <aside className="w-72 shrink-0 border-r border-border bg-bg-subtle/50 p-3">
          <div className="mb-3 flex items-center justify-between gap-3 px-1">
            <div>
              <h2 className="text-sm font-semibold text-text">Note templates</h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-7 w-7 items-center justify-center rounded-full text-text-muted hover:bg-bg-elevated hover:text-text"
              aria-label="Close templates"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="max-h-[62vh] overflow-y-auto pr-1">
            {grouped.map(([category, items]) => (
              <div key={category} className="mb-4">
                <p className="mb-1 px-2 text-[11px] font-medium uppercase tracking-normal text-text-subtle">
                  {category}
                </p>
                <div className="space-y-1">
                  {items.map((template) => (
                    <button
                      key={template.id}
                      type="button"
                      onClick={() => setPreviewId(template.id)}
                      className={cn(
                        "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors",
                        previewId === template.id
                          ? "bg-bg-elevated text-text"
                          : "text-text-muted hover:bg-bg-elevated/70 hover:text-text"
                      )}
                    >
                      <BookOpen className="h-3.5 w-3.5 shrink-0 text-ai" />
                      <span className="min-w-0 flex-1 truncate">{template.name}</span>
                      {selectedTemplateId === template.id && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-ai" />
                      )}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </aside>
        <section className="min-w-0 flex-1 overflow-y-auto p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-medium text-ai">{preview.category}</p>
              <h3 className="mt-1 text-2xl font-semibold tracking-normal text-text">
                {preview.name}
              </h3>
              <p className="mt-2 max-w-xl text-sm leading-6 text-text-muted">
                {preview.description}
              </p>
            </div>
            <Button
              variant="outline"
              onClick={() => onSelect(preview.id)}
              className="rounded-full border-border-strong bg-bg-subtle px-4 text-text hover:bg-bg"
            >
              {selectedTemplateId === preview.id ? "Selected" : "Use template"}
            </Button>
          </div>

          <div className="mt-6 rounded-lg border border-border bg-bg-subtle/60 p-4">
            <p className="mb-2 text-xs font-medium text-text-subtle">
              Meeting context
            </p>
            <p className="text-sm leading-6 text-text-muted">
              {preview.meetingContext}
            </p>
          </div>

          <div className="mt-5 space-y-2">
            {preview.sections.map((section) => (
              <div
                key={section.title}
                className="rounded-lg border border-border bg-bg-subtle/45 p-4"
              >
                <p className="text-sm font-semibold text-text">{section.title}</p>
                <p className="mt-1 text-sm leading-6 text-text-muted">
                  {section.prompt}
                </p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function EnhancedMarkdown({ markdown }: { markdown: string }) {
  return (
    <article className="min-h-[46vh] text-[1.04rem] leading-[1.72] text-text-muted">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ node: _node, ...props }) => (
            <h1
              className="mb-6 mt-12 text-3xl font-semibold leading-tight text-text first:mt-0"
              {...props}
            />
          ),
          h2: ({ node: _node, ...props }) => (
            <h2 className="mb-5 mt-12 text-[1.45rem] font-semibold leading-snug text-text first:mt-0" {...props} />
          ),
          h3: ({ node: _node, ...props }) => (
            <h3 className="mb-4 mt-10 text-[1.18rem] font-semibold leading-snug text-text first:mt-0" {...props} />
          ),
          p: ({ node: _node, ...props }) => (
            <p className="my-5 leading-[1.72] text-text-muted" {...props} />
          ),
          ul: ({ node: _node, ...props }) => (
            <ul
              className="mb-8 mt-4 list-disc space-y-3 pl-8 text-text-muted marker:text-text-subtle [&_ul]:mb-1 [&_ul]:mt-2.5 [&_ul]:list-[circle] [&_ul]:space-y-2 [&_ul]:pl-8 [&_ul]:marker:text-text-muted"
              {...props}
            />
          ),
          ol: ({ node: _node, ...props }) => (
            <ol
              className="mb-8 mt-4 list-decimal space-y-3 pl-8 text-text-muted marker:text-text-subtle [&_ol]:mb-1 [&_ol]:mt-2.5 [&_ol]:space-y-2 [&_ol]:pl-8"
              {...props}
            />
          ),
          li: ({ node: _node, ...props }) => (
            <li className="pl-2 leading-[1.68] [&>p]:my-0" {...props} />
          ),
          strong: ({ node: _node, ...props }) => (
            <strong className="font-semibold text-text" {...props} />
          ),
          em: ({ node: _node, ...props }) => (
            <em className="text-text" {...props} />
          ),
          code: ({ node: _node, ...props }) => (
            <code className="rounded bg-bg-elevated px-1 py-0.5 font-mono text-sm text-text" {...props} />
          ),
          blockquote: ({ node: _node, ...props }) => (
            <blockquote className="my-5 border-l border-border-strong pl-4 text-text-muted" {...props} />
          ),
          hr: ({ node: _node, ...props }) => (
            <hr className="my-8 border-border" {...props} />
          ),
          a: ({ node: _node, ...props }) => (
            <a className="text-text underline decoration-border-strong underline-offset-4 hover:decoration-text-muted" {...props} />
          ),
          input: ({ node: _node, ...props }) => (
            <input className="mr-2 align-middle accent-ai" {...props} />
          ),
        }}
      >
        {markdown}
      </ReactMarkdown>
    </article>
  );
}

const ATTENDEE_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function attendeeIdsFromRaw(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is string =>
      typeof item === "string" && ATTENDEE_UUID_RE.test(item)
  );
}

function attendeeNamesFromRaw(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item !== "string") return [];
    const name = item.trim();
    if (!name || ATTENDEE_UUID_RE.test(name)) return [];
    return [name];
  });
}

function formatAttendeeLabel(names: string[]): string {
  if (names.length === 0) return "Me";
  if (names.length === 1) return `Me, ${names[0]}`;
  return `Me, ${names[0]} +${names.length - 1}`;
}

function normalizeActionItems(value: unknown): NoteActionItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const text = "text" in item ? item.text : null;
    const timestamp = "timestamp_sec" in item ? item.timestamp_sec : null;
    if (typeof text !== "string" || !text.trim()) return [];
    if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return [];
    return [{ text: text.trim(), timestamp_sec: Math.max(0, timestamp) }];
  });
}

function parseTimestampHash(): number | null {
  if (typeof window === "undefined") return null;
  const match = window.location.hash.match(/^#t=(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const seconds = Number.parseFloat(match[1]);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

function replaceTimestampHash(seconds: number): void {
  if (typeof window === "undefined") return;
  const timestamp = Math.max(0, Math.floor(seconds));
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${window.location.search}#t=${timestamp}`
  );
}

function formatAudioTime(value: number): string {
  const seconds = Math.max(0, Math.round(value));
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function hasDraggedImage(event: DragEvent<HTMLElement>): boolean {
  const items = Array.from(event.dataTransfer.items);
  if (items.length > 0) {
    return items.some(
      (item) => item.kind === "file" && item.type.startsWith("image/")
    );
  }
  return Array.from(event.dataTransfer.files).some((file) =>
    file.type.startsWith("image/")
  );
}
