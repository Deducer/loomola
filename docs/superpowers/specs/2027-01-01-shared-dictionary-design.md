# Shared transcription dictionary

A single trusted device reads approved VoiceInk vocabulary and enabled spelling corrections. It can submit a bounded snapshot to the configured owner over the authenticated integration route. Store the snapshot separately under row-level security. Keep manual spellings authoritative. Never ship dictation history, suggested corrections, URLs or snippets as vocabulary. Empty or unreadable input must leave the last import alone.

Use bounded recognition hints in live and recorded speech and apply explicit corrections once per pass. Keep timestamps, speaker boundaries and punctuation. A client copy with fresh text uses the dictionary on the cut alone. No backfill or link changes. Clients never receive a dictionary.
