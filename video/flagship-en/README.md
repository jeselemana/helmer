# Helmer 5 · International launch film

A one-minute English launch film for Helmer. The working composition is **Film**. Frame zero is black, and the final lockup holds through frame 3599. The production is self-contained and uses local assets throughout rendering.

## Local setup

Use a macOS Apple Silicon machine with Node 22 or 24, npm, and enough disk for render intermediates. The production machine had an M4 Pro, 12 CPU cores and 24 GiB of unified memory. The renderer uses four browser workers. The preview and master both run at 60 fps.

From this directory, install the locked dependencies and cache the Remotion browser. This first setup can require internet access.

```sh
npm ci
npx --no-install remotion browser ensure
npm run audio
npm run check
```

To edit the film, launch the local Remotion Studio.

```sh
npm run studio
```

## Render and review

```sh
mkdir -p .review deliverables/keyframes
npm run proof
npm run preview
```

The proof composition renders ten timeline samples into `.review/proofs`. Review the full preview and its transitions before rendering the master.

```sh
npm run master
```

For postproduction, use Python 3 with Pillow 13.0.0. The extraction tool uses the FFmpeg and FFprobe shipped with the locked Remotion macOS ARM64 compositor. A Python environment can be prepared once and used offline thereafter.

```sh
python3 -m venv .review/venv
.review/venv/bin/python -m pip install Pillow==13.0.0
.review/venv/bin/python tools/post.py preview
.review/venv/bin/python tools/post.py master
```

The preview command decodes the complete export, compares the score at seven sync points, and extracts key moments plus 45 transition samples. The master command repeats the decode and sync checks, extracts ten native 4K PNGs and builds the contact sheet in `deliverables`.

## Edit map

| File | Responsibility |
| --- | --- |
| `src/index.tsx` | 3,600-frame composition, scene overlaps, master aperture and proof selections |
| `src/design.tsx` | Palette, shared type system, five-band text mask and timing curves |
| `src/Folios.tsx` | Animated cubic sections, depth, engraved edges and highlight gradients |
| `src/Workspace.tsx` | The roastery example, reasoning selector, background progress and split choreography |
| `src/Bookends.tsx` | Opening, model evolution, pale horizon, dimensional five and closing lockup |
| `tools/score.mjs` | Stereo voices, cue timings, envelope shapes and deterministic synthesis |
| `tools/post.py` | Full-stream verification, timecode samples and contact-sheet layout |
| `public/` | Official campaign reference, Helmer mark and original stereo PCM score |

The sampled score is included as well as its generator. Inter is packaged through the locked Fontsource dependency. The release masters use H.264 4:2:0 in BT.709 and stereo AAC at 48 kHz.
