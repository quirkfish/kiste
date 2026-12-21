# ADR 0037: Duration of audio and video from container headers

- Status: accepted
- Date: 2026-12-21
- Amends [ADR 0011](0011-idempotency-and-robustness.md) (which files are parsed where, and the 100 MB limit)

## Context

F-5 asks for the duration of audio and video in a version's automatic metadata (#52). Kiste runs on a NAS with 512 MB
of RAM (N-2) as one distroless image (ADR 0003). Automatic metadata so far reads at most 100 MB of a file, and the
parsers that work on a whole file in memory (PNG text, glTF) run in a child process with a 256 MB heap that is killed
after 10 seconds (ADR 0011). Audio and video files are often larger than 100 MB, and the duration sits in a few bytes of
the container: a header at the start (WAV, FLAC, MP3, Ogg, WebM) or a box that may come after the media data (MP4/MOV
without "fast start"), or the last page of the file (Ogg).

## Decision

- **A small reader of our own** (`packages/core/src/media-duration.ts`), no dependency and no binary. It recognises the
  format by its first bytes, not by the MIME type, and reads:
  - WAV: the `fmt ` byte rate and the `data` size (a size of 0 or `0xFFFFFFFF` from streaming writers runs to the end
    of the file);
  - FLAC: total samples over sample rate from STREAMINFO;
  - MP3: after ID3v2 tags, the first frame confirmed by the next one; the frame count of a Xing/Info or VBRI header, or
    constant bitrate over the size without an ID3v1 tag;
  - Ogg: the codec's sample rate from the first page (Vorbis, Opus with its pre-skip, FLAC) and the last granule
    position of the same stream in the last 256 KiB;
  - MP4/MOV/M4A: `mvhd` in `moov` (version 0 and 1), for fragmented files `mvex/mehd`, by walking the box headers;
  - WebM/Matroska: `Duration` times `TimecodeScale` in the segment's `Info`.
- **Ranged reads instead of the whole file**: the blob store already serves byte ranges. At most 64 reads of at most
  256 KiB each and at most 48 entries per container walk; so a crafted file of 10,000 empty boxes ends the walk early,
  not the server. The file size therefore does not matter: media files are read above 100 MB too.
- **In the server process, not in the parser process**: like OBJ and STL (ADR 0011), the reader awaits between two reads
  and checks the time limit there; each step is linear in at most 256 KiB. It allocates at most that per read, never a
  structure whose size the file chooses. Sending ranges to the parser process would add a round trip per box for no gain.
- **Unknown or unreadable: no key, no warning.** The result is `metadata.auto.media.durationSeconds` (seconds, rounded to
  milliseconds, only if positive and finite). A live WebM recording without a duration, an MP3 in free format or an
  unknown codec is not an error of the file; a missing blob or the time limit still give their usual warnings.
- **Existing versions** get the duration from the regenerate route (`POST /assets/{id}/versions/{n}/renditions/regenerate`,
  F-85), which queues the metadata job as well; `setAutoMetadata` keeps what is already there and adds `media`.

## Rejected

- **ffprobe in the image**: a static ffprobe adds 30 to 80 MB to an image that is otherwise small, is a native binary in
  a distroless image (ADR 0003) that parses untrusted files with a large attack surface, and a process per file costs tens
  of MB of RAM on the NAS. It would be the right tool for posters and transcoding (F-83), not for one number.
- **`music-metadata`** (MIT, maintained): it covers many more formats and tags, but it is a runtime dependency with a
  dozen transitive packages for one number, reads tags we do not store, and for MP3 without a header it scans the whole
  file unless told otherwise. Our formats need about 300 lines.
- **Scanning every MP3 frame** for an exact VBR duration without a Xing header: reads the whole file. Encoders have
  written Xing or VBRI headers for VBR for twenty years; a file without one counts as constant bitrate.

## Consequences

- Formats beyond the list (AAC in ADTS, AIFF, AVI) have no duration; adding one is a function in the same file.
- An MP4 with `moov` behind tens of thousands of top-level boxes, or a WebM with `Info` after its clusters, has no
  duration (the walk stops). Neither is produced by common encoders. A fragmented MP4 without `mehd` (ffmpeg's
  `empty_moov`) has none either: its length is only the sum of its fragments.
- MP3 durations include the encoder delay and padding (LAME writes them, ffprobe subtracts them): a few hundredths of a
  second longer than ffprobe says. Checked against ffprobe on files made with ffmpeg: WAV, FLAC, Ogg Vorbis and Opus, MP4
  with `moov` first and last, MOV, M4A and WebM match to the millisecond.
- The web UI shows the fact "Duration" (`m:ss`, `h:mm:ss`, tenths under 10 seconds) and lists it in version comparison.
