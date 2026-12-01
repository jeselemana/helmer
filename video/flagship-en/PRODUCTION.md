# Helmer 5 · Production report

## Art direction

The diagonal shoulder and long underside of the original Helmer 5 campaign numeral suggested the film’s recurring shape. A single curved edge opens into 73 engraved leaves. Their spacing changes as the film moves from thought to execution. On the pale horizon they open wide enough to read as separate sheets. Closely spaced contours return inside the final five.

All campaign type is Inter. Black, graphite, midnight navy, paper white and cool silver carry the film. A locally synthesized stereo score follows the folio gestures with bowed tones, short felt notes and filtered paper-like accents. Three upper notes resolve over the final lockup. The story is told without voice-over.

## Cut

| Time | Picture and sound |
| --- | --- |
| 00–06 | Five horizontal sections of the opening line register on black. A narrow folio emerges beneath it. The first pair of notes introduces the score. |
| 06–14 | The leaves fan across the frame, then turn to expose the edge. Two changes of orientation separate model capability from reasoning choice. |
| 14–23 | The workspace enters along an angled cut. The Ask effort control moves from Fast to Balanced. The example conversation introduces a three-café wholesale pilot. |
| 23–32 | Build takes over the same surface. The roastery brief is assessed, strategy generation starts, and the process continues in the background. |
| 32–43 | The existing Build stays on the right as the divider opens to reveal Ask on the left. Ask answers a new question while the Build progresses through output validation. The result and its linked status update together. |
| 43–50 | A shallow fan opens across a light ground. The upper and lower headlines bracket the moving surface. The curved cut into the five follows the direction of its shoulder. |
| 50–57 | The camera travels back from an engraved diagonal to the complete, custom-drawn numeral. The lockup holds alongside it. |
| 57–60 | The original H mark and Helmer wordmark settle above the campaign line. The site address holds through the last frame. |

## Product and brand sources

The campaign reference and official H mark came from the repository’s public brand assets. The English release notes, effort levels, Ask/Build pane order, linked status, follow transcript and background execution were checked against the application’s English localization, workspace renderer and Split View logic. The film uses editorial reconstructions with original example dialogue. No customer conversation or live model output was used. The numeral is native vector artwork drawn for this film.

## Review

The first proof showed bright contours behind two headlines. The early fan moved down and to the right, and the horizon changed to dark type on a pale ground. A complete 1080p render exposed a double title at the Ask-to-Build change and a blank left pane while Split View opened. The revised cut separates the titles in time and uses the application’s “Ask a question” empty state. A shaped wipe replaced the dissolve into the numeral. The revised preview was decoded in full and reviewed using ten scene samples and 45 transition samples before the native 4K pass.

## Export measurements

| File | Picture | Video duration | File size |
| --- | --- | --- | --- |
| Master | 3840 × 2160, 60 fps, H.264 High, BT.709 | 3,600 frames, 60.000 s | 91,443,473 bytes |
| Preview | 1920 × 1080, 60 fps, H.264 High, BT.709 | 3,600 frames, 60.000 s | 41,595,759 bytes |

Both MP4s decoded end to end in FFmpeg with fatal error checking. Audio and picture start at 0.000 s. Both stereo AAC streams run at 48 kHz and end at 60.011 s, an 11 ms encoder tail. At seven cues from 2.12 to 57.76 seconds, the lowest correlation between the decoded left channel and the source at the same sample position was 0.99891. The encoded preview measured −17.48 LUFS integrated and −2.16 dBTP. The ten 4K stills were extracted from the encoded master. Each was compared with its preview counterpart, and the numeral’s engraved edge was inspected at native pixel size.

## Repository verification

The film TypeScript check and the repository’s `npm run check` passed. The standard Node 24 `npm test` run passed 1,026 tests, with three Redis-dependent tests skipped. A separate local Redis-enabled run executed all 1,029 tests. It passed 1,028 and reproduced one failure at `test/astra-build-admission.test.js:92`. The test rewrites its fixture key immediately before checking its remaining lifetime and receives −1 where it expects a positive TTL. The project-wide all-tests-passing gate remains open. All film work is contained in the isolated production directory.
