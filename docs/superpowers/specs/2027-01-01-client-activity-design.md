# Client video activity and review

## Playback

A page load has a random visit ID. The player sends cumulative snapshots with increasing sequence numbers. The server serializes changes for the same link and viewer, ignores older snapshots, and adds only the elapsed time delta to legacy totals. Authenticated owner playback and recipient previews are excluded. Existing tabs can finish using the earlier heartbeat format.

- Unique coverage is the union of the browser’s played intervals within the cut. A seek leaves a gap. Total media time includes repeats, while elapsed watch time reflects playback speed.
- A finish requires at least 95% coverage and playback within the smaller of one second or 2% of the duration from the end. Positions alone cannot trigger completion.
- Opening a link or clicking its next step before playback earns no play credit. The owner can inspect the latest 500 visits. Clicks and playback are browser reports and cannot establish attention.
- Open links group visits by the existing anonymous visitor estimate. Named links require a verified mailbox session. Only the recording owner can inspect activity. Purging the copy or recording also purges its visits.

## Draft review

The worker scans the rendered cut, so trimmed footage stays outside the review. Local recognition samples at most 91 frames. The worker removes temporary images and stores category labels and timestamps only. It checks the draft’s visible text, including any optional transcript and summary. The publisher must acknowledge warnings or an incomplete scan. Human review remains necessary, especially for speech and transient content.

## Libraries

Membership is opt-in per named copy. The owner, normalized recipient email and original brand ID determine the group. Unbranded copies have their own group. Verification uses the existing one-time code and a cookie scoped by library ID. Each request checks the session’s original copy and the requested copy. Expiring or revoking the original invalidates that grant. Existing links never join automatically.
