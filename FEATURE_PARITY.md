# Filmcraft-inspired editing tools

Reference: [storytold/filmcraft](https://github.com/storytold/filmcraft). This application uses its editing workflows as a reference; it does not embed Filmcraft's Rust engine or claim full feature parity.

## Available

| Workflow | Implementation |
| --- | --- |
| Long video to shorts | Local file upload, duration-based segmentation, trim, split, duplicate, delete, selected/batch export |
| Reframing | 9:16, 1:1, 16:9; fit/fill, zoom, focal position, safe-zone guide |
| Color | Per-clip brightness, contrast, saturation, hue, blur; bypass and reset; shared preview/export compositor |
| Colour wheels & curves | Resolve-style Lift / Gamma / Gain / Offset wheels with master sliders, temperature, tint, contrast with pivot, saturation; Custom (Y/R/G/B), Hue vs Hue, Hue vs Sat and Luma vs Sat curves; apply to all clips, reset, undo; same GPU pass as preview and export |
| Scopes | Waveform (luma), RGB parade, vectorscope (Rec.709 targets, skin-tone line) and histogram with crushed/clipped readout, measured from the graded video before titles and captions |
| Looks (LUT & CDL) | Import `.cube` (1D/3D), `.3dl` and ASC CDL (`.cdl`/`.cc`/`.ccc`) — e.g. from DaVinci Resolve or Premiere Pro; per-clip look with intensity, apply to all clips, a looks library kept in this browser; GPU (WebGL2) grading of the video area only, identical in preview and export |
| Audio | Per-clip volume, mute, fade in/out; fades measured in output seconds and scaled to fit short clips. Sequence Studio adds clip audio effects ([EQ, gate, compressor](#audio-effects-in-sequence-studio)) and loudness metering and normalization ([below](#loudness-in-sequence-studio)) |
| Speed | 0.5×, 1×, 1.5×, 2×; playback and export use the same speed; output duration and SRT timings adjust |
| Titles | One timed text overlay per clip, position, size, color and background; suitable for titles/lower thirds |
| Captions | Manual timed cues, SRT/VTT import, style controls, burn-in toggle, speed-adjusted clip-relative SRT download |
| Auto-captions | On-device speech recognition (Whisper via transformers.js in a Web Worker, WebGPU or WebAssembly) for one clip or the whole video; word-timed cues grouped by a length preset; one undoable edit that can replace captions in the range |
| Word-by-word captions | Karaoke, Highlight, Pop and Reveal animations with an accent colour; uses spoken word timing from auto-captions and length-weighted timing for other captions; identical in preview and export |
| Timeline | Horizontal zoom/scroll, trim handles, optional eight-pixel snapping to other clip boundaries and markers, named markers |
| Keyboard | Space play/pause, I/O trim, M marker, Ctrl/Command+K split, arrows source time step, Shift+arrows one second, undo/redo |
| Export | 720p / 1080p / 4K (2160p) presets at 24/30 fps; frame-exact WebCodecs encoding (MP4 H.264+AAC or WebM VP9+Opus) with pitch-preserving speed changes, real-time recording as a fallback; progress/cancel, ZIP with matching SRT |
| Native templates | Five original single-clip styles, animated titles/subtitles, motion/tempo/accent controls, optional per-clip caption styling, selected-clip application and undo |
| Projects | Existing v1 JSON compatibility, autosave (flushed when the tab is hidden or closed), source video kept in this browser so a refresh restores it, Video menu to replace or remove the source, relink fallback, project import/export, undo/redo for edits |
| Export isolation | Each queued job captures its source File, clip settings, captions/style, quality and SRT; later edits cannot change it |
| Small screens | Shorts/Preview/Tools panel navigation; eight inspector tabs |

## Timing and project behavior

- Trim, caption, title and marker times are **source seconds**. Speed changes output time, not source positions.
- Audio fade durations are **output seconds**. When both fades exceed output duration, their lengths are scaled proportionally.
- Arrow stepping uses 1/24 or 1/30 source-second increments. It is not decoded-frame-accurate navigation.
- Color filters apply only to video; titles and captions stay sharp. Blur is scaled with render resolution.
- Burn-in controls both previewed captions and rendered captions. SRT sidecars remain available when burn-in is off.
- New source/project operations clear edit history, preventing undo from restoring metadata for a different local File. Source changes cancel pending exports; completed downloads remain available.
- Local videos are never uploaded and are not stored in project JSON. A copy is kept in this browser's own storage (IndexedDB) so a refresh restores the video automatically; see [Keeping media after a refresh](#keeping-media-after-a-refresh).

## Auto-captions

Open **Captions → Auto-captions**, choose the range (this clip or the whole video, up to 60 minutes per run), the model (Accurate ≈ 80 MB, the default, or Fast ≈ 40 MB — quicker but noticeably less accurate), the spoken language (or auto-detect) and a caption length, then **Generate captions**.

- Audio is decoded locally with Mediabunny, mixed to mono and resampled to 16 kHz. It is cut into windows of up to 28 seconds at the quietest nearby moment, and silent windows are skipped to avoid invented text.
- Whisper runs in a Web Worker: WebGPU with fp16 weights when the GPU supports `shader-f16`, otherwise 8-bit weights on WebAssembly. Model weights download once from Hugging Face and the ONNX runtime from jsDelivr; both are cached by the browser. **The video and its audio are never uploaded.**
- Word timestamps are grouped into cues by the length preset (Punchy, Standard or Sentences). Cues break at sentence ends and pauses, have a minimum on-screen time and never overlap. Times are source seconds like every other caption, so clip-relative SRT export, speed changes and burn-in work unchanged.
- The result is one undoable edit. Captions already in the range are replaced unless you untick the option. Progress, ETA and Cancel are shown; canceling changes nothing. Switching the source mid-run discards the result.
- Verified in headless Chromium (WebAssembly path) on a 31 s H.264/AAC test video with two spoken passages: the decoded 16 kHz audio matches ffmpeg's conversion (correlation 0.989, zero lag); Accurate transcribed both passages with cue times within ~0.3 s of speech onset in ≈ 26 s including model load; Fast took ≈ 18 s but misheard most of the second passage. The WebGPU path was not exercised (no GPU in the test environment).
- Limits: automatic transcripts make mistakes (names, jargon, overlapping speakers, music), so review the text. CPU (WebAssembly) transcription is slower than real time on many devices; the first run also waits for the model download.

## Word-by-word captions

In **Captions**, choose a **Word animation** and an **Accent** colour:

- **Karaoke** — spoken words fill with the accent colour.
- **Highlight** — an accent pill sits behind the word being spoken (text colour picked for contrast).
- **Pop** — the current word bounces in the accent colour.
- **Reveal** — words fade in as they are spoken; the box grows with them.
- **None** (default) — the whole caption at once, exactly as before.

Auto-captions store each word's spoken time alongside the caption. Correcting a misheard word keeps the timing as long as the number of words is unchanged; adding or removing words, or captions that were typed or imported from SRT/VTT, fall back to spreading the caption's time across its words by length. Trimming a caption's in/out points clamps its word times. The same canvas code draws the preview and the export, so what you see is what is burned in. SRT/VTT downloads stay plain (one cue per caption). Older projects load with no animation.

Verified in Chromium: on the 31 s test video, Accurate auto-captions stored timings for every word; preview screenshots of all five modes and a real 1080×1920 export with Highlight showed the pill on the spoken word at 4.65 s ("are"), 5.40 s ("one") and 12.20 s ("and").

## Frame-exact export and 4K

**Export → Resolution** offers 720p, 1080p and **4K (2160p)**: 2160×3840 for 9:16, 2160×2160 for 1:1 and 3840×2160 for 16:9, at 32 Mbps. 4K needs a WebCodecs encoder that supports the size; if there isn't one the job stops with a message — it never falls back to real-time capture or a smaller file. 4K files are about 4× larger than 1080p and are held in memory until downloaded. 4K only adds detail when the source has it: a 9:16 crop of 1080p footage is about 600 px wide, so exporting it at 4K is an upscale.

Verified in headless Chromium on a CPU-only 4-core sandbox (no GPU, no hardware video, no AAC encoder, so WebM VP9 + Opus was chosen):

| Export | Wall clock | Output |
| --- | --- | --- |
| 20 s test pattern, 1080×1920, frame-exact path | 35 s | 600 / 600 frames at 30 fps, 20.0 s, 440 Hz tone intact |
| Same, original real-time path (WebCodecs hidden) | 21 s | **216 / 600 frames** (≈ 11 fps) — dropped 64% of frames |
| 2× speed | 23 s | 300 frames, 10.0 s, tone still **440 Hz** (not 880) |
| 0.5× speed | 67 s | 1,200 frames, 40.0 s, tone still **440 Hz** (not 220) |
| 30 s speech video, 1080×1920 | 50 s | 900 frames, 30.0 s |
| 20 s test pattern, 2160×3840 (4K) | 114 s | 600 / 600 frames at 30 fps, 20.0 s, 40.9 MB, audio intact |

Profiling showed decode ≈ 11 ms/frame, encode ≈ 22 ms/frame and compositing 0.07 ms/frame; in this sandbox, moving each decoded frame onto the 2D canvas is a CPU copy (software rendering), which dominates. On machines with a GPU canvas and hardware codecs those costs are much lower, but that was not measured here.

## Keeping media after a refresh

Both editors keep a copy of imported media in the browser's own storage (IndexedDB) on this device, so refreshing or reopening the tab restores it — no re-selecting. Nothing is uploaded.

- **Shorts editor:** the header's **Video** menu shows whether the video is kept (and its size), and offers **Replace video…** and **Remove video**. Both ask first, because clips, captions and markers belong to a specific video; Remove also deletes the kept copy. Caption style and export settings are preserved.
- **Sequence Studio:** each media-bin item has **Remove**, which also removes that media's clips (and their crossfades) from the timeline after a confirmation; Undo brings them back. A clip on a locked track blocks removal. Copies of media no longer in the sequence are deleted on the next load.
- **Setting:** "Remember video after refresh" (Video menu) / "Keep media after refresh" (media bin) is one setting for the whole app. Turning it off deletes every kept copy.
- **Limits:** a file is only kept if it fits in the storage the browser allows this site (checked first); otherwise the menu explains why and the previous relink flow is used. The browser is asked to treat the storage as persistent, but it may still evict it under disk pressure; private windows usually discard it. Kept media takes disk space until removed.
- A restored file must match the saved name, size and modified date, so a different file is never silently swapped in.
- Autosave of edits now also flushes when the tab is hidden or closed and immediately after Remove/New, so a quick refresh can't bring back a removed video or drop the last edit.

Verified in Chromium: load video → add caption → refresh restored the video (playable) with its clips and caption and no relink screen; Replace and Remove confirmed and worked; Remove → refresh showed the empty stage. In Sequence Studio, two imported files survived a refresh with no relink prompts; removing one removed its timeline clip after confirmation, and Undo restored both.

## Looks: LUTs and CDL from Resolve or Premiere

**Color → Looks** imports a look file and applies it to the selected clip, with an **Intensity** slider (0–100% blend with the original), **Apply to all clips** and **Delete look**.

- **Formats:** `.cube` 3D LUTs (2³–65³) and 1D LUTs including `DOMAIN_MIN/MAX` and input ranges; `.3dl` (10–16-bit integer, with or without the mesh line); ASC CDL `.cdl`/`.cc`/`.ccc` (slope, offset, power, saturation with Rec.709 luma). Malformed files are rejected with a specific message.
- **Getting looks out of other apps:** DaVinci Resolve — Color page, right-click a clip thumbnail → *Generate LUT* (33/65-point cube). Premiere Pro — Lumetri Color panel menu → *Export .cube*. Native Resolve `.drx` and Premiere `.prfpset` presets are proprietary and are not read.
- **What carries over:** a LUT/CDL is a colour transform only; masks, qualifiers, noise reduction and blur in the original grade do not come across. LUTs are built for a footage type — most expect Rec.709 video; camera log LUTs only suit footage in that log format. Browser decoding and export are 8-bit, so very strong looks can band slightly more than in Resolve.
- **Rendering:** a WebGL2 pass (3D LUT in a half-float 3D texture with trilinear filtering) grades only the video rectangle, after the basic adjustments and before templates, titles and captions — the same code path for preview, frame-exact export and real-time export. Without WebGL2 the panel says so, and exports that need a look stop with a message instead of dropping the grade.
- **Library:** imported looks are kept in this browser (IndexedDB), separate from kept media, so clearing media never deletes looks. Projects store only which look and intensity a clip uses; on another browser the clip shows "Missing look" and exports are blocked until it's re-imported or set to None.

Verified: the `.cube` and `.3dl` parsers matched **ffmpeg's `lut3d`** within 1/255 on 57,600 pixels using an asymmetric test LUT (confirming each format's data order); the GPU shader matched the CPU reference within 1/255 for 3D/1D LUTs, CDL and 50% intensity, with pixels outside the graded rectangle untouched; and in Chromium, a look imported through the UI and exported at 1080×1920 matched ffmpeg's rendering of the same frame within 6.4/255 mean (the codec/scaling baseline without a look was 5.9/255), versus 134.6/255 for the same export without the look.

## Colour wheels and curves

**Color → Colour wheels & curves** grades the selected clip, Resolve-style:

- **Wheels:** Lift (shadows), Gamma (midtones), Gain (highlights) and Offset (everything). Drag the puck toward a hue (arrow keys nudge it; Shift for bigger steps); the slider under each wheel brightens or darkens that range. Pucks are luminance-neutral colour shifts; double-click a wheel, puck or slider to reset it.
- **Temperature, Tint, Contrast (with Pivot), Saturation** (Rec.709 luma).
- **Curves:** Custom — a master Y curve applied to every channel, then R, G and B curves; Hue vs Hue (rotate one hue), Hue vs Sat (saturate/desaturate one hue) and Luma vs Sat (e.g. clean colour out of shadows). Click to add up to 16 points, drag to shape, double-click or Delete to remove; tone curves keep their end points at 0 and 1, hue curves wrap around. Interpolation is monotone (no overshoot between points).
- **Apply to all** copies the grade to every clip; **Reset** removes it. Edits are undoable; a grade returned to neutral is removed from the project.
- **Order:** basic correction → wheels/temperature/contrast/saturation → curves → HSL secondary → imported look (at its intensity). [Basic correction and the HSL secondary](#basic-correction-and-hsl-secondary) have their own section. Everything runs in the one WebGL2 pass, over the video area only, identical in preview and both exporters; an export whose grade can't be rendered stops with a message.

Verified: the GPU pass matched the CPU reference exactly (0/255) for wheels and sliders, within 1/255 for all curves, and within 1/255 for everything combined with a LUT at 60%, over 57,600 pixels each. In Chromium, a grade made through the UI (Gain puck dragged toward orange, Lift master −0.3, Saturation 130%, a Y-curve point clicked at 0.5 → 0.62) and exported at 1080×1920 matched the CPU reference on the same frame within 1.42/255 mean, while the grade itself changed that frame by 9.65/255. 
## Basic correction and HSL secondary

Both are in **Colour wheels & curves**, in the Shorts editor and per clip in Sequence Studio, and run in the same GPU pass as the wheels and curves.

**Basic** (above the wheels):
- **Exposure:** ±3 stops: each stop doubles or halves the levels, before anything else.
- **Highlights, Shadows, Whites and Blacks:** a smooth tone curve on luma. Shadows and Highlights move the quarter and three-quarter points. Whites and Blacks move the end points: positive Whites clips the brightest values to white, and negative Blacks crushes the darkest to black. The curve never turns back on itself, whatever the combination. It changes brightness only, so colours keep their hue.
- **Vibrance:** saturation that favours muted colours. At +100 %, grey-ish colours roughly double in saturation while already-vivid ones barely change. Negative values mute the weakest colours first.

**HSL secondary** (under the curves): **Add HSL secondary** picks out one colour range and changes only that, for example to make a green shirt blue or to warm up skin without touching the background.
- **Qualifier:** Hue (with **Pick** to sample the screen in Chrome and Edge), Hue width (up to "All hues"), Saturation from/to, Luma from/to, and Softness for a gradual edge on all three. **Invert** adjusts everything except the selection.
- **Adjust:** Hue shift (±180°), Selection saturation (0–200 %) and Lightness.
- **Show matte** turns the preview into the selection: white where the adjustment applies fully, black where it doesn't, grey in between, so you can tune the qualifier. It's only a viewing aid: it isn't saved and never reaches an export, even one started while it's on. With a grading mask, the matte shows the mask's effect too.
- The secondary qualifies the clip's **original** colours, so the wheels and curves don't shift what it selects. Its result is mixed through the grading mask, if any.

Basic and secondary settings are saved with the project and in `.reelseq.json`, are copied by **Apply to all** and **Paste attributes** (with the grade), and invalid values are clamped or dropped on load.

Verified in Chromium on a still of 12 colour patches in Sequence Studio, at a 720p preview:
- **Basic:** Exposure +0.5, Shadows +40, Highlights −30, Blacks +20, Whites −20 and Vibrance +50 matched the CPU reference exactly (0/255) on every patch.
- **Secondary:** a green selection shifted by +120°, at 50 % saturation and +10 lightness, also matched it exactly. The three green patches changed (the 96° yellow-green one partly, in the soft edge) and the other nine were left exactly as the basic correction made them.
- **Matte and invert:** the matte matched the qualifier exactly (255 on the greens, 220 on the edge patch, 0 elsewhere), and Invert matched it exactly too.
- **Export:** a 720p export started with the matte showing came out graded, within 4 levels of the graded preview, and the matte stayed on afterwards. The grade survived a reload.

Unit tests cover exposure, the tone curve's shape and monotonicity, vibrance, the qualifier (hue wrap-around, saturation and luma limits, softness, invert), adjusting only the selection, validation, and the matte being preview-only.

## Scopes

**Color → Scopes** shows live scopes of the graded preview frame:

- **Waveform** — luma per column of the picture, 0 (black) at the bottom to 100 (white) at the top.
- **Parade** — red, green and blue waveforms side by side; level them to neutralise a cast.
- **Vectorscope** — Rec.709 Cb/Cr: hue around the circle, saturation outward, with boxes at the 75 % colour-bar targets (R, Mg, B, Cy, G, Yl) and the skin-tone line at 123°. Points are tinted by their hue.
- **Histogram** — red, green and blue overlaid with a luma line, plus the share of pixels crushed to black and clipped to white.

The scopes measure the video **after grading and before templates, titles and captions** — the pixels that get exported — so text doesn't skew them. They sample a 256-pixel-wide copy of the frame about eight times a second, only from the editor preview (never from exports), and only while the panel is open; the mode and open state are remembered.

Verified: unit tests check Rec.709 Cb/Cr geometry (complementary targets exactly opposite, correct order and quadrants, skin tones near the I-line), histogram/waveform/parade placement and crushed/clipped shares. In Chromium, a test pattern's yellow and blue bars read at about 93 % and 7 % on the waveform and land on the Yl and B targets on the vectorscope; adding a white caption over the frame left every scope value unchanged; and warming the Gain wheel raised the red mean (63 → 71) and lowered blue (93 → 88) on real footage.

## Titles in Sequence Studio

**＋ Title** (timeline toolbar) adds a five-second text layer at the playhead, on the highest unlocked video track that is free there (V3, then V2, then V1), selects it and selects its placeholder text so you can type straight away. A title is a clip like any other: move, trim, split, crossfade, fade, keyframe, move/scale/rotate/crop it on the monitor, undo, save and export.

- **Text:** multiple lines, up to 500 characters. Double-click a title on the monitor to jump to its text.
- **Style:** font (Instrument Sans, Instrument Serif and JetBrains Mono — the web fonts the app loads, identical on every device — plus System UI, Georgia and Impact, which depend on the exporting computer), Regular/Bold/Heavy, italic, size as a share of the frame height, colour, left/centre/right alignment, line spacing, outline width and colour, drop shadow, and a rounded background box with colour and opacity.
- **Presets:** Big title, Lower third, Subtitle and Label set a look, a position and an entrance/exit animation; your text is kept.
- **Animation:** each title has an **In** (at its start) and an **Out** (at its end) with a duration of 0.1–3 s: **Fade**; **Rise** (fades in while moving up); **Slide** (fades in from the left); **Pop** (grows from 60 % with a slight overshoot); **Typewriter** (letters appear one by one); **Word by word** (each word fades and rises in turn). Out plays the same motion in reverse. Typewriter and Word by word keep the final layout, so text never shifts while it appears. Motion follows the title's own axes when it's rotated. If In and Out together are longer than the clip they share it in proportion. Animations multiply with the clip's fades, opacity and keyframes. Splitting a title keeps the entrance on the first part and the exit on the second, so the cut doesn't play an exit.
- **Rendering:** the text is laid out relative to the frame height and rendered at the size it is drawn (frame height × scale), so it is sharp at 4K and the same in preview and export. Fonts are loaded before drawing. Titles have no source file, so they never need relinking, and removing media from the bin leaves them alone. Stored titles are validated on load (unknown fonts/values fall back to defaults, numbers are clamped).

Verified in Chromium over a colour-bars clip: ＋ Title put a title on V3 at the playhead with the text box focused; typed two lines appeared centred inside the monitor's selection box; Lower third moved it to the lower left with a dark box; switching the colour to amber left no white text pixels; dragging it to the top centre snapped to X 50 %; and a 720p export matched the preview frame within 2.61/255 mean (the codec baseline), with the italic amber text crisp in its box. The title survived a reload with its text, double-clicking it focused the text field, and rotating it with the knob (Shift) snapped to −15°.

Animations, verified in Chromium on "Hello big world" over colour bars: with a 1 s Typewriter in, the first frame showed nothing, 0.5 s showed the left half (same left edge, x 0.306, as the finished line) and 1 s the full line; Word by word showed "Hello" then "Hello big" in place. Rise 0.2 s in sat 0.032 of the frame lower (predicted 0.031), Pop measured 0.344 of the frame wide (predicted 0.345, 88 % of 0.391) and Slide sat 0.044 to the left (predicted 0.043); all settled at the same place. A 0.5 s Fade out was partly transparent a quarter-second before the end and gone on the last frame. A 720p export's half-typed frame matched the preview within 2.79/255 with the same text extent.

## Brand kits

A **brand kit** holds a channel's colours, font and logo, and Sequence Studio puts them into every title, caption and logo bug. Open **Brand kit** in the panel rail:

- **Kits:** **New kit…** makes one (name it after your channel); make as many as you have channels. Kits are kept in this browser, like the looks library; each project remembers which kit it uses (*Kit for this project*), and its rail button’s tooltip names it.
- **In a kit:** colours for **Text**, **Boxes** (lower thirds, boxed captions), **Accent** (labels) and **Outline**; a **Font** — one of the built-in fonts, or **your own font file** (.woff2, .woff, .ttf or .otf, up to 5 MB) with the built-in one as fallback; and a **Logo** (PNG, JPEG, WebP, SVG or GIF) with its corner, size and opacity. A live preview shows the kit's title styles and logo.
- **Using it:** with a kit chosen, **＋ Title**, the title **presets** (Lower third in the box colour, Label in the accent) and **Auto-captions** use its font and colours. In the title panel the font list offers the kit's own font. **Apply to all titles & captions** restyles every existing title (on unlocked tracks), keeping each one's size, position and animation. **Add logo to video** puts the logo on the highest free video track for the whole sequence, in its corner at its size and opacity — an ordinary clip you can move, resize or trim.
- A project opened in a browser without its kit keeps its titles' colours; titles that used the kit's own font fall back to the built-in font until the kit is recreated.

Verified in Chromium: a new kit with yellow text, a navy box colour, the Lobster font (uploaded as .woff2) and a logo PNG; ＋ Title came out in the kit's font and colour — the program monitor showed it in Lobster, and switching the title to Instrument Sans changed it, confirming the uploaded font is what's drawn; the Lower third preset used the navy box; Add logo to video put the logo on the free V2 track at the top-right for the whole sequence at 90 % opacity; after changing the text colour, Apply to all recoloured the titles; and after a reload the kit, the project's choice and the brand font were all still there. Unit tests cover kit validation, title/preset/caption styling, brand-font fallback, logo placement and the IndexedDB library.

## Timeline notes

Pin review notes to moments of a Sequence Studio timeline — "cut the pause here", "lower third too big" — and work through them:

- **Pin a note:** press **N** (outside text fields) or **＋ Note** in the timeline toolbar. The note is pinned at the playhead and the Notes panel opens with the cursor in it.
- **See them:** each note is a pin on the timeline ruler (yellow open, grey done; click to jump there and edit it). For two seconds after a note's moment, the program monitor shows it; click it to edit.
- **Work through them:** the **Notes** panel (its rail button shows how many are open) lists them in time order. Click a time to jump, edit the text, tick **Done**, **Move here** (to the playhead), delete, or use **Prev/Next** to step between them; *Show done* hides finished ones.
- **Take them away:** **Copy** or **Download .txt** gives a plain review list with timecodes (`mm:ss:ff`), and **Export XML** puts them in the Premiere/Resolve file as markers (done ones marked ✓).
- Notes are saved with the project (autosave and `.reelseq.json`), every change can be undone (typing in a note is one step), a frame-rate change re-times them and Smart cut moves them with the edit (a note inside a cut lands where the cut was). Up to 200 notes, 1,000 characters each.

Verified in Chromium: N at 2 s pinned a note with its text focused and ＋ Note pinned one at 7 s; the ruler showed both pins and the toolbar "Notes (2)"; just after 2 s the monitor showed the first note; ticking it done updated the count and Undo/Redo restored it; Download .txt gave both lines with timecodes; both notes survived a reload (clicking a pin focused its note); and the exported XML, read back with OpenTimelineIO, carried them as markers at frames 60 and 210.

## Smart cut in the Shorts editor

The Shorts editor's **Clip** tab has **Smart cut** too: it listens to the selected short on this device and proposes cuts for pauses, filler words, stutters and retakes inside it — the same detection, settings and review list as in Sequence Studio (click a time to jump there; untick what to keep). **Apply** removes the chosen stretches from inside the clip; the clip's in and out points don't change, the stretches are drawn striped on the timeline, and **Restore all** (or Undo) brings them back.

Removed stretches are skipped everywhere a short is played or made: the preview jumps over them, the frame-exact export maps every output frame and splices the audio to the kept stretches (with a few milliseconds of fade at each join and no change in length, so sound stays in step with the picture), the real-time export skips them while recording, and the output length, audio fades, template animation, title durations and the clip's SRT captions all use the shortened timing (a caption wholly inside a cut is left out). Speed changes still apply on top. Trimming the clip afterwards keeps whichever removed stretches are still inside it.

Verified in Chromium with the real Accurate model on the 24.8 s talking clip: Find cuts proposed the four pauses and the retake; applying them left four removed stretches (the pause and retake next to each other joined) and the clip read 24.8 s → 15.2 s; playing from just before the first stretch jumped from 3.15 s to 7.44 s and carried on; and the exported 1080×1920 short was 15.22 s long with no silence of 0.5 s or more (ffmpeg's silence detection). Unit tests cover the source/output time mapping, merging and clamping, the never-remove-everything guard, audio fades, SRT retiming, template timing, export frame times, audio splicing and saving.

## Auto-reframe in the Shorts editor

The Shorts editor's **Frame** tab has **Auto-reframe**: it keeps the subject of a landscape video inside a 9:16 or 1:1 crop as it moves, the way Premiere Pro's Auto Reframe and CapCut's auto reframe do. Choose what to **Follow** and choose **Analyse clip**:

- **Faces & people** looks for faces, then people, then animals, then other objects (furniture, screens and other scenery are ignored), using Google's MediaPipe face detector (BlazeFace) and object detector (EfficientDet-Lite0). They run in the browser on the CPU via WebAssembly; the runtime and the two models (about 20 MB in all) download once from jsDelivr and Google's model storage and are cached. Faces in medium and wide shots are found by looking at the frame in overlapping squares as well as whole.
- **Visual interest** needs no download: it follows what draws the eye, from colour contrast, edge detail and motion between frames, which suits products, sport and scenery. It is also the fallback for frames where nothing is detected.

The clip is decoded 5 times a second (fewer for clips over 3 minutes, at most 900 frames), and scene cuts are found from sharp colour changes between samples and then pinned down to within a frame. Where everything of the main kind fits in the crop (two people talking, say), the crop takes in all of it; otherwise it follows the most prominent one and sticks with it rather than flipping between two people. Faces sit a little above the middle of the crop.

The camera path is smoothed for each shot on its own: a dead zone keeps the camera still while the subject only shifts a little, and a Gaussian-weighted fit turns the moves into smooth pans without lagging at the end of a shot. The camera cuts with the picture at scene cuts and never pans past the edge of the picture. **Camera** picks **Calm** (larger dead zone, slower pans) or **Responsive**; changing it re-smooths the last analysis without decoding again. The path is simplified to a handful of keyframes.

Editing and storage:

- Auto-reframe switches the clip to **Fill (crop)**; with **Fit (bars)** the path is kept but paused. Aspect and Zoom still apply, and changing them keeps the same points centred, since keys store where the crop is centred in the source picture rather than a pan setting.
- While a path exists, **Focus X** / **Focus Y** show the framing at the playhead and set (or replace) a keyframe there. The arrows jump between keyframes, **Delete key** removes the one under the playhead and **Turn off** removes the path. Analysing is one undo step, and dragging a slider is one step.
- Keys are in source seconds, so trimming, splitting, Smart cut and speed changes keep the crop on the subject. The path is saved with the project (autosave and project JSON), checked on load (at most 5,000 keys), and used identically by the preview, the mask overlay and both export paths.

Verified in Chromium on a generated 8 s, 1920×1080 clip: a portrait slides from left to right for 4 s, then a hard cut goes to a person standing right of centre. With Faces & people the first run (models downloading included) took 17.7 s. It followed faces 100% of the time with 5 keyframes and found the cut at exactly 4.000 s. The face stayed inside the 9:16 crop throughout (the crop centre trailed it by about 2.5% of the frame width), and the second shot was centred on the person's face (0.574 against 0.575). Visual interest took 4.9 s and made no network requests. The exported 1080×1920 video matched the preview. Undo, redo, reload and Turn off behaved as described. Unit and component tests cover the crop window and pan conversion, interpolation, key editing, subject choice (groups, sticking with one subject, priorities, small background faces), the visual-interest point, histogram cut detection, the camera path (holding still, smooth pans within the picture, cutting at scene cuts, gaps, the two camera styles), loading saved paths, sampling, the pinned runtime version, and the panel's analyse/undo/error/keyframe/turn-off flows.

Limits: one subject path per clip (no split screen for two people far apart). Detection quality is that of the small on-device models: profile faces and faces under about 1/20 of the frame height can be missed, in which case people, objects or visual interest are followed instead. Analysis speed depends on the device (roughly real time on a laptop CPU).

## Grading masks

The colour panel (Shorts editor **Colour** tab, Sequence Studio's **Colour** section) has a **Mask** under the wheels and sliders — a "power window" that limits the clip's wheels and curves to part of the picture, such as a face or the sky.

- **Mask shape:** *Whole picture* (no mask), **Ellipse** or **Rectangle**. Choosing a shape opens it on the monitor.
- **On the monitor:** drag anywhere to move the mask, drag the four edge handles to resize it (about its centre), and drag the knob above it to rotate it (Shift: 15° steps). Arrow keys nudge it (Shift: further); Enter, Escape or **Done** finishes. The solid line is the edge; the dashed lines show where the soft edge starts and ends. Each drag is one undo step. **Edit on monitor** in the panel reopens it.
- **Sliders:** Mask X / Y (centre), width, height, rotation and **Soft edge** (0 = hard; the fade spans from (1 − soft) to (1 + soft) times the shape's size). **Invert** grades everything outside the shape instead.
- The mask is placed in the clip's own picture, so it follows the clip when it's moved, scaled, rotated, cropped (Sequence Studio) or reframed and zoomed by a template (Shorts editor). It can also be animated to follow a moving subject — see *Animated masks* below.
- Only the wheels, sliders and curves are masked. A look (LUT/CDL) still applies to the whole picture, after the masked grade. Colour match measures the whole picture; with a mask, its curves apply inside the mask like the rest of the grade.
- In the Shorts editor, a 16:9 source filling a 9:16 frame is wider than the screen, so a wide mask's side handles can sit off-screen; use the Mask width slider then.
- Preview and both exporters use the same GPU pass; masks are saved with the project, copied by Copy/Paste attributes, and validated when a project is opened. A mask with no grade yet is kept, ready for the grade, and changes nothing on screen.

Verified in Chromium. In Sequence Studio, a desaturating grade with the default soft ellipse turned the centre grey and left the corners untouched; across the centre line the measured mask weights (0, 0.12, 0.39, 0.71, 0.95, 1 … 1, 0.95, 0.7, 0.39, 0.12, 0) match the CPU reference to two decimals. Dragging moved the mask by exactly the 20% dragged, the right handle set the width to 50%, the knob rotated it 45.5° toward the pointer, and Undo removed just the rotation. With **Invert**, the exported 720p MP4 kept the colours inside the ellipse and was grey outside. In the Shorts editor, the mask's centre went grey while the rest kept its colour, dragging moved it without starting playback, Escape closed the editor, Ctrl/⌘+Z undid the drag, and the exported 1080×1920 short was grey inside the rectangle and in colour above and below it. Unit tests cover the mask weights (shapes, soft edge, rotation, aspect, invert), blending, validation, keeping a mask without a grade, the GPU job, the monitor↔picture↔mask mapping through clip rotation, and every drag.

### Animated masks

A mask can move, resize, rotate and soften over time to follow a moving subject, in both editors. Under the mask sliders:

- **◇ Add key** stores the mask's position, size, rotation and soft edge at the playhead; **◆ Remove key** deletes the key there. **◀ / ▶** jump the playhead to the previous / next key inside the clip. **Stop animating** removes every key and keeps the mask as it is at the playhead.
- Once a mask has a key, any change at another moment — a slider, or a drag on the monitor — adds a key there (auto-key); a change on a key updates it. Between keys the mask glides (steadily, unless the key's easing says otherwise); before the first key and after the last it holds still. The sliders and the monitor overlay show the mask as it is at the playhead.
- Keys are stored in **source time** (seconds into the media file), not timeline time, so they stay on the footage: trimming, moving or splitting a clip in Sequence Studio, and trimming, Smart cut or speed changes in the Shorts editor, keep the mask on the subject. Shape and Invert are not animated.
- **Easing:** on a key that has a later key, a menu sets how the mask moves on to that next key, with the same choices as Sequence Studio's keyframes.
  - **Linear** (the default) moves at a steady speed.
  - **Ease in/out** starts slowly out of this key and slows into the next.
  - **Hold** stays put until the next key, then jumps there.

  Every value (position, size, rotation, soft edge) follows the same curve. The setting is saved with the key and kept when the key is edited. Keys written by tracking are linear, because easing every tracked key would make the mask stop and start at each one.
- With the playhead outside the clip, an animated mask's geometry can't be edited (the panel says so); shape and Invert still can.
- Up to 200 keys per mask; keys within half a frame are the same key. Keys are saved with the project and validated when it's opened.

Verified in Chromium. In Sequence Studio, a small hard-edged desaturating ellipse keyed at 0 s (x 20%) and then dragged on the monitor at 3 s (x 80%) was stored as two keys; the monitor showed the grey area on the left at 0 s, in the middle at 1.5 s and on the right at 3 s, the panel read 50% at 1.5 s, ◀/▶ jumped to frames 0 and 90, splitting the clip at 2 s kept both keys on each half with the mask unchanged at 89, and the exported 720p MP4 had the grey area in the same three places at 0, 1.5 and 2.97 s. In the Shorts editor, a key at 0.5 s and a drag at 3 s moved the mask down the 9:16 frame; the preview and the exported 1080×1920 short both had it at the top, middle and bottom at 0.5, 1.75 and 3 s. Easing was checked the same way: with a 10%-wide grey rectangle keyed at x 20% (frame 0) and x 80% (frame 60) over a solid-colour clip, the monitor put its centre at 35%, 50% and 65% at frames 15, 30 and 45 when linear. With **Ease in/out** it was at 29.4%, 50% and 70.6%, matching the smooth curve's 15.6% / 84.4% of the way at a quarter and three quarters. With **Hold** it stayed at 20% until frame 59 and was at 80% on frame 60.

Unit tests cover interpolation and holding, easing (smooth and hold curves, kept through edits and project round-trips, bad values dropped), auto-keying, key replacement within half a frame, removal, stopping, navigation inside the clip, validation and the key limit, and the GPU job's mask at a given time; a component test drives the panel's key buttons and easing menu with the playhead.

### Mask tracking

**Track ◀ / Track ▶** (under the mask's key buttons) follow the subject under the mask automatically, from the playhead to the clip's start or end, and write the path as mask keys — no hand-keying. Place the mask over the subject at the playhead first (a face, a product, a sign). **Also follow: Size / Rotation** (both on by default) make the mask grow, shrink and turn with the subject too; untick them to track position only.

- **Position:** the clip is decoded at a small size (so the mask's patch is about 56 pixels wide, up to 400-pixel frames; twice that, up to 640 pixels, when size or rotation is followed), once per timeline frame in Sequence Studio and 30 times a second in the Shorts editor, at most 900 frames per run. The patch under the mask is found in each next frame by normalised cross-correlation (coarse then fine, with sub-pixel refinement), searching around where the subject's motion predicts it. The first patch is kept as the reference while it still matches well, so small errors don't add up into drift; when the subject's look changes it re-anchors on the new look. Backward tracking decodes short forward chunks and plays them in reverse, so memory stays small.
- **Size and rotation:** a single patch can't measure these reliably, because the mask nearly always covers some background, which doesn't grow or turn with the subject. So up to 16 small, well-textured detail points inside the mask (corners and texture, not straight edges) are followed one by one, each matched at the subject's current size and angle. The motion most of them agree on (within half a pixel) is fitted to them, and points on the background or on a changing part of the subject are left out. That fit also refines the position. The points are kept while at least half still agree, then fresh ones are picked. If fewer than three agree on a frame, size and angle hold there.
- **Keys:** the path is simplified to the keys needed to redraw it within about 0.15% of the frame (and fewer if the 200-key limit needs it); for size and angle, that's how far the mask's edge would be off. Keys already inside the tracked stretch are replaced; keys outside it are kept, so you can track forward and backward from a point, or fix a stretch and track again. New keys take the mask's size and angle at the playhead, scaled and turned by what was tracked (or unchanged, when only position is followed), and its soft edge.
- **When it loses the subject** (it leaves the shot, is covered, or there's a cut) it stops there, keeps the keys it found, and says where; adjust the mask there and track again. A mask over a flat area (sky, a plain wall) can't be tracked and says so.
- **Progress** shows while it runs, with **Cancel**; tracking is one undo step. It runs in the browser (about 2–3 s for 4 s of 30 fps video in testing); still images can't be tracked. Rotation is limited to the mask's ±180° range, and the subject's proportions are kept (it scales evenly).

Verified in Chromium with two 4 s, 640×360 test videos over colour bars.
- **A textured square that moves, grows 48% and turns 36° clockwise** (known path). In Sequence Studio, a rectangle a little larger than the square, placed at 0 s and tracked forward with size and rotation, gave 30 keys in 3.0 s. It stayed within 0.6 px of the true position, 0.4% of the true size and 0.1° of the true angle for the whole clip, and the monitor showed the grey (masked) rectangle turned and scaled on the subject. Tracking backward from 3 s gave 24 keys in 1.8 s, within 0.7 px, 0.3% and 0.1°.
- **A textured square moving right and bobbing up and down.** Position-only tracking gave 79 keys in 2.1 s, within 2.8 px of the true position on the frame for the whole clip (no drift); backward from 3 s gave 63 keys, within 1.1 px. With size and rotation on, this subject that only moves kept its size within ±0.8% and its angle within 1.4°, with position within 2.3 px. In the Shorts editor, tracking forward from 0.5 s gave 71 keys within 2.2 px.

Unit tests:
- Track a synthetic sub-pixel path forward (within ¾ px over 60 frames, not growing) and backward.
- Follow a subject that moves, grows 30% and turns 24° under a mask that also covers background: within ¾ px, 2.5% and ¾°.
- Don't invent size or angle changes for a subject that only moves.
- Stop at a cut and refuse a featureless mask.
- Cover the path simplification and writing keys, including keeping keys outside the stretch and the 200-key limit.

A component test checks the Track buttons' ranges, the Size and Rotation options, and the keys they write (scaled and turned).

## Colour match

**Colour match** sits under the colour wheels — in Sequence Studio's **Colour** section of the clip inspector, and in the Shorts editor's **Colour** tab. Pick what to match: another picture on the sequence's video tracks (or another clip of the short), or **A still image…** such as a frame you like from another project. **Match colour** makes the selected clip's colour and exposure match it; **Strength** blends between the clip as it was (10%) and a full match (100%).

How it works: six small frames are decoded from across each clip (the stretch the timeline actually uses; for a short, skipping Smart cut stretches and through its basic adjustments), and each channel's distribution of values is matched to the reference's — the same idea as a colourist's shot match. The result is written as the clip's ordinary **R, G and B custom curves** (at most 13 points each, monotone, with slopes kept between ¼ and 4 so nothing posterises or crushes), so it previews and exports like any grade, and can be fine-tuned in the Curves tab. The rest of the clip's grade (wheels, contrast, saturation, the Y curve and the hue/saturation curves) is kept; the reference is measured as it looks, with its own grade. Matching is one undo step. Looks (LUTs/CDLs) are applied after the grade, so they aren't part of the match; the message says so when either clip has one. Everything runs in the browser in well under a second.

Matching works best between shots of similar content (two cameras on one scene, the same location at different times). Between very different scenes the curves still match the overall balance and contrast, but may need a lower Strength.

Verified in Chromium with two renders of one test pattern — one dim and cool, one bright and warm: in Sequence Studio the cool clip's program-monitor average went from RGB 0.336/0.386/0.449 to 0.483/0.468/0.353 against the warm clip's 0.502/0.475/0.365; Undo restored it exactly; matching to a still of the warm clip at 50% landed halfway (0.412/0.429/0.402). In the Shorts editor, matching the cool short to the still moved the preview from 0.295/0.383/0.488 to 0.481/0.482/0.372, and Ctrl/⌘+Z undid it. Unit tests recover a known grade (warmth, tint, gain, contrast) to within 0.015 of the reference's channel averages and 0.03 of its quantiles, and cover identity, strength, slope limits, the kept parts of the grade, measuring the reference through its grade, transparent pixels and the Shorts panel.

## Export to Premiere Pro and DaVinci Resolve

**Export XML (Premiere/Resolve)** in Sequence Studio's header saves the timeline as Final Cut Pro 7 XML, the interchange format both editors import, so you can finish the edit there:

- **Premiere Pro:** File › Import, choose the `.xml`. **DaVinci Resolve:** File › Import › Timeline, choose the `.xml`.
- **Relinking:** the browser never sees folders, so each clip points at its file *name*. Keep the `.xml` with your media; when the editor shows the media as offline, use Premiere's *Link Media* (or Resolve's *Relink*) and point it at that folder — files are matched by name.
- **What comes across:** every clip with its exact source in/out points on its track (V1–V3, A1–A3); still images; each video clip's sound, linked to its picture; crossfades as a centred Cross Dissolve (and a Cross Fade on the sound), dips to black or white as Dip to Color Dissolve, and other transition styles as Cross Dissolves (listed after export); clip volume (as Audio Levels) and opacity; muted/hidden and locked tracks; the frame rate and frame size of the chosen export resolution. Clips that overlap on one track are placed on an extra track, because the format can't overlap clips. Titles become sequence markers carrying their text, over the time they were on screen. Timeline markers keep their name, comment and range (not their colour), and timeline notes become point markers.
- **What doesn't (yet), and the export says how many clips are affected:** position, scale and rotation; crop; keyframes (a keyframed value exports as its value at the clip's start); colour grades and looks (apply the same LUT there); fades in/out; blend modes and green/blue screen keys; blur, sharpen and vignette; title styling.

Verified by reading the exported XML back with OpenTimelineIO's Final Cut Pro 7 importer: a project with a 15-frame crossfade, a gap, overlapping overlays, a still image, a muted music bed, a quieter clip and a title came back with every clip, gap and transition at the right timeline frames and source frames (the dissolve centred on the cut with both clips' handles), the files referenced once with escaped names, and the title as a marker. In Chromium, the button downloaded `<project>.xml` and the same read-back matched the timeline. Unit tests check the structure: the transition pattern (`-1` on the joined edges), lanes for overlaps, links between picture and sound, filters, mutes, markers and escaping. Not yet tried in Premiere Pro or Resolve themselves.

## OpenTimelineIO export

**More exports → Export OTIO (OpenTimelineIO)** saves the timeline as an `.otio` file, the open interchange format from the Academy Software Foundation. DaVinci Resolve imports it with *File › Import › Timeline*; the OpenTimelineIO tools and plugins take it on to Avid Media Composer, Premiere Pro, Hiero / Nuke Studio, RV and studio pipelines. Put the file next to your media and relink when asked: the browser never sees folders, so each clip points at its file name.

- **Tracks:** V1–V3 bottom to top, then each video track's sound on an audio track of its own (`V1 sound` …), then A1–A3. Overlapping clips on one track go to an extra track (`V1 (2)`), since OTIO tracks can't overlap. Hidden video tracks and muted or soloed-out audio tracks are exported disabled; locked tracks are noted in the track's metadata.
- **Clips:** each clip names its file and has its source range in frames from the start of the file (stills from 0). Media references carry the file's length, so editors know the handles. Empty space becomes gaps.
- **Crossfades** become `SMPTE_Dissolve` transitions. The cut is where the incoming clip starts and the dissolve runs on from there into the outgoing clip's handle, as in Sequence Studio and the EDL export. Picture and sound both get them. Dips, wipes, pushes, slides, irises and zooms are dissolves too, named after their style.
- **Markers** keep their name, comment, range and colour. Titles become magenta markers with their text, and notes pink markers, so neither is mistaken for your own markers (OTIO has no text layers).
- **Not carried:** position, scale, rotation, crop, opacity, volume, keyframes, fades, grades and looks, effects, blend modes and keys, audio effects, mixer settings and output gain. The export lists each one it finds so you can redo it. The clip's opacity or volume, fades and track are kept in its `reelcraft` metadata for tools that want them.
- **Compatibility:** the file uses the schema versions of OTIO 0.14 (`Clip.1`, `Marker.2`), which every newer release reads and upgrades, so editors with an older built-in OTIO open it too.

Verified with OpenTimelineIO 0.18.1:
- **Sample sequence:** read back with every clip's record range and source range as expected. The sequence had a crossfade, a wipe between two stills, an overlapping still, music, a title, two markers, a note and a name with `&`, `<`, quotes and `ü`.
- **Structure:** each dissolve had media in the outgoing clip's handle, and the file round-tripped through OTIO unchanged.
- **Cross-check:** OTIO's own CMX 3600 adapter turned the V1 track into the same events and dissolve as ReelCraft's EDL export.
- **In Chromium:** the menu item is disabled on an empty timeline. With two clips crossfaded through the transition controls, a tone on A1 and a marker, the downloaded `.otio` read back with a 15-frame dissolve on V1 and its sound, and the green marker. There were no page errors.

## EDL export (CMX 3600)

**Export EDL…** in Sequence Studio's header saves the edit as CMX 3600 edit decision lists, which Premiere Pro, DaVinci Resolve, Avid Media Composer and OpenTimelineIO can read. An EDL holds a single track, so each track is its own `.edl`; choosing several tracks downloads them together as a `.zip`.

- **Tracks:** every track with clips can be chosen. Hidden video tracks and unheard audio tracks are labelled and start unticked.
- **Events:** each clip is a cut event with source and record timecode (non-drop frame, at 24 or 30 fps). Source timecode counts from the start of the clip's file (browsers can't read a file's own timecode), and stills start from 00:00:00:00. Gaps simply skip record time. Each event names its file (`* FROM CLIP NAME:` and `* SOURCE FILE:`) so the editor can relink it.
- **Crossfades** become dissolves (`D` with their length in frames), starting where the incoming clip starts, as in Sequence Studio. Wipes, pushes, slides, irises, zooms and dips are listed as dissolves, and the toast says how many.
- **Overlapping clips on one track:** the clip drawn on top (the later one) is listed where they overlap, and the one underneath resumes after it. A clip completely covered is left out and counted.
- **Options** (remembered in this browser):
  - **Video clips' sound with their pictures:** video events carry their own sound (`AA/V`). Untick it, or mute the track, for picture-only (`V`) events. Audio tracks are always `AA`.
  - **Markers as locators:** timeline markers become Avid-style `* LOC:` lines with their names and colours. Purple becomes magenta, and orange becomes yellow.
  - **Timecode starts at:** 01:00:00:00 (the broadcast convention, and DaVinci Resolve's default) or 00:00:00:00 (Premiere Pro's default).
  - **Reel names:** `AX`, with the clip name identifying the media (what Premiere Pro and Resolve expect), or up to 8 characters from each file name, kept unique, for Avid and tape-based systems.
- **Not carried over** (listed in the toast): titles (download them as subtitle files, or use Export XML), position, scale, rotation and crop changes, opacity, blend modes and keys, grades and effects, fades, volume and audio effects, keyframes, and mixer settings.

Verified in Chromium with two copies of a 20-second test pattern (with sound) on V1 and an 8-second tone on A1, at 30 fps:

- **Setup:** the first clip was trimmed to source 2–7 s, the second crossfaded in over 15 frames, a red marker was placed at 2 s, and a ＋ Title added.
- **The dialog:** it listed V1 (2 clips) and A1 (1 clip), with the empty tracks disabled.
- **Both tracks:** this gave `Untitled_sequence-EDL.zip` with `-V1.edl` and `-A1.edl`. The toast listed the 50% volume and the title as not carried over.
- **V1 only, from zero, with file-name reels:**
  - `001  PATTERN  AA/V  C        00:00:02:00 00:00:06:15 00:00:00:00 00:00:04:15`
  - the locator `* LOC: 00:00:02:00 RED     Check this`
  - the dissolve pair ending in `002  PATTERN  AA/V  D    015 00:00:00:00 00:00:20:00 00:00:04:15 00:00:24:15`
- **Options and layout:** the options were remembered, Escape closed the dialog, and it fits a 390 px screen.
- **OpenTimelineIO's CMX 3600 reader:** it read all three files as written:
  - the first clip from source 2:00 for 135 frames, a 15-frame SMPTE dissolve, then the second clip for 600 frames
  - `AA/V` as a video track plus audio tracks A1 and A2
  - the red locator as a red marker

Unit tests cover timecode at 24 and 30 fps, exact event lines, dissolves, flattening overlaps (and fully covered clips), `V` / `AA/V` / `AA` channels, unique reel names, locator placement, one file per track and the list of what isn't carried over.


## GIF and still export

The **Pictures** section of **More exports** in Sequence Studio makes pictures to share where a video won't do: an animated GIF for chats, docs, issue trackers and previews, or a single frame as a PNG.

**Export GIF…** opens a dialog (its choices are remembered in this browser):
- **Range:** the whole sequence, or **In to Out** when you've marked one (I and O). The dialog starts on the marked range when there is one.
- **Size:** 320, 480, 640 or 800 pixels along the longer side, shown as the exact width × height for the sequence's canvas.
- **Frame rate:** 10, 12, 15, 24 or 30 fps, up to the sequence's own. Frames are taken from the timeline at that rate, and each frame's delay is rounded so the GIF lasts exactly as long as the range.
- **Dither:** ordered dithering smooths gradients at the cost of a slightly larger file. Untick it for flat graphics.
- **Loop forever**, or play once.
- **Limit:** a summary line shows the frame count, length and size. Above 900 frames the export is blocked, with a hint to mark a shorter range or lower the frame rate.

The GIF looks like the export: same compositing, titles, grades, effects and transitions, and the Video Enhancer when it's on. GIFs have no sound. All frames share one 256-colour palette, chosen by median cut from 12 frames spread across the range. Footage whose colours change completely from shot to shot can show banding, and dithering helps there. To keep files small, consecutive frames that come out identical are merged into one longer frame, and each frame stores only the rectangle that changed, with unchanged pixels left transparent.

**Export frame (PNG) ↓** saves the frame under the playhead at the export resolution chosen in the top bar (for example 3840×2160 for 4K UHD), named after the sequence and frame number (`Name_frame00089.png`).

Both use the same bounded, abort-aware frame decoding as the video export, and stop if a picture clip's media needs relinking.

Verified:
- **Unit tests:**
  - Timing at every rate, including uneven delays that still add up exactly, and In/Out ranges.
  - Sizes, palettes and dithering.
  - LZW compression, decoded by an independent reader, including the dictionary reset.
  - The file structure: loop extension, frame delays, changed rectangles and transparency.
  - The dialog's defaults, remembered choices, frame limit and Escape.
- **In Chromium**, with In at frame 30 and Out at 89 on a 30 fps sequence, a 320 px GIF at 10 fps:
  - It downloaded with 20 frames of 100 ms (2.0 s), set to loop.
  - On a test clip with a white bar moving 3 px per frame, the frames showed sequence frames 30, 33, … 87 exactly.
  - **Export frame (PNG)** at the playhead (frame 89) gave a 3840×2160 PNG of frame 89.
  - A whole 12 s, 720p clip made a 180-frame, 480×270 GIF at 15 fps in 7.3 s (2.1 MB). FFmpeg read it back as 180 frames lasting 12.0 s.
  - The dialog fits a 390 px phone screen, and there were no page errors.

## Smart cut

**Smart cut** (Sequence Studio panel rail) cleans up a talking clip the way an editor's first pass would: select a clip with speech and choose **Find cuts**. It transcribes that clip's own audio on this device (the same Whisper models as auto-captions) and measures its loudness, then proposes cuts for:

- **Pauses** — dead air before the first word, between sentences and after the last word, longer than *Cut pauses longer than* (default 0.6 s). *Keep around speech* (default 0.15 s) leaves breathing room so words aren't clipped. A pause is only cut if it is actually quiet — a laugh, music or a sound effect between words stays.
- **Filler words** — um, uh, erm, hmm… (only when the model writes them down; Whisper often leaves them out).
- **Stutters** — a word said twice in a row ("I I think").
- **Retakes** — a sentence started again within a few seconds with the same opening words: the earlier attempt is cut and the last take kept.

Review before anything changes: every proposed cut is listed with its time, length and the words it removes, ticked by default; untick any to keep it, tick or untick a whole type at once, and click a time to jump there. The chosen cuts are drawn over the clip on the timeline, and the panel shows how much time they remove. Changing a setting re-plans the cuts instantly without transcribing again.

**Apply** removes the cuts in one undo step: the clip becomes one piece per kept stretch (each still in sync with its source, keyframes and fades preserved) and everything after closes up. Clips on other tracks that run with the clip — a separate microphone, a screen recording — can be cut the same way so they stay in sync (*Also cut, to stay in sync*; tracks whose clip starts with this one are ticked by default, a music bed isn't). Titles and captions move with the timeline, and ones wholly inside a cut are removed. The clip limit (200) applies.

Verified in Chromium with the real Accurate model on a generated 24.8 s talking clip with five long pauses and one restarted sentence: Find cuts took 13 s and proposed the four pauses (0:03.1 for 2.0 s, 0:11.2, 0:18.1 and the 1.6 s tail) plus the retake ("Today I want to show you." cut, the full second take kept). Applying turned the clip into four pieces, each in sync with its source (0:24.7 → 0:15.2), and ffmpeg's silence detection found no silence of 0.5 s or more in the 720p export, against five in the original. Undo restored the single clip. Unit tests cover pause padding, the loudness check (a noisy pause is kept), fillers, stutters, retakes, joining cuts separated by a sliver of silence, companion tracks, titles, keyframes and the clip limit.


## Copy and paste attributes

In Sequence Studio, **Copy attributes** (top of the clip inspector, or **Ctrl/⌘+C** with the timeline or monitor focused) copies the selected clip's settings. Select the clips to change — click one, **Ctrl/⌘/Shift-click** to add more (dashed outline) — and choose **Paste attributes…** (or **Ctrl/⌘+Alt+V**):

- **Settings:** Position, scale & rotation · Crop · Opacity · Fit · Fade in & out · Volume · Audio effects · Colour wheels & curves · Look · Blur, sharpen & vignette · Blend mode · Green / blue screen key · Title style (font, size, colours, outline, box — never the words) · Title animation. Keyframes come with their properties and replace the target's keyframes for those properties (a property that isn't animated on the copied clip becomes static). Your ticks are remembered.
- **Paste to:** the selected clips, every other clip on the copied clip's track, or every video-track clip.
- **Stretch keyframes to each clip's length** maps the copied clip's animation onto each target's duration; otherwise keyframes keep their frame timing. If the frame rate changed since copying, keyframes and fades are re-timed.
- Each clip takes only what suits it (an audio clip takes fades, volume and audio effects, a title takes title style but not a grade); clips on locked tracks and the copied clip itself are skipped, and a message says how many were pasted and skipped. The whole paste is one undo step. The copy is a snapshot, so it still works after the original is edited or deleted. Ctrl/⌘+C inside a text field (or with text selected) is ordinary copy.

Verified in Chromium on three colour-bar clips: clip 1 styled (50 % scale, 15° rotation, X keyed 30 % → 70 %, saturation 0, opacity 70 %) and copied with Ctrl+C; clips 2 and 3 selected with click and Shift-click; Ctrl+Alt+V with Opacity unticked pasted to both — each got the scale, rotation, identical X keyframes and grade while keeping 100 % opacity — and 30 frames into each clip the three pictures measured the same box and were fully grey. One Undo reverted both. Unit tests cover each group, keyframe replacement and stretching, frame-rate changes, titles, audio and locked clips, and the dialog's targets and choices.

## Auto-captions in Sequence Studio

**Auto-captions** in the panel rail transcribes the sequence on this device (the same Whisper models as the Shorts editor, downloaded once, then offline) and adds each caption as a **title clip**:

- **What it hears:** the sequence's own audio mix, so muted tracks are skipped and volumes, volume keyframes, fades and crossfades are respected; times are timeline times. Every clip with sound in the range must be linked.
- **Choices:** range (whole sequence or under the selected clip), track (V3/V2/V1), model (Fast/Accurate), language, caption length (Punchy, Standard, Sentences), look (Subtitle, Boxed, Bold centre) and reveal — **Word by word, as spoken** (each word appears when it's said, from Whisper's word timings) or **Whole caption** (a quick fade).
- **Result:** one title clip per caption on the chosen track, never overlapping the next, lines wrapped to fit the frame (portrait included). They're ordinary titles: edit the words, move, retime, restyle or delete them. All captions arrive as one undo step. Running it again replaces the earlier auto-captions on that track in the range (untick to keep them); other titles are never touched. A caption's **Apply this style to all captions** gives every auto-caption its look, position and animations while keeping each caption's words and timings. Editing a caption's text keeps the spoken timing while the word count is unchanged; otherwise its word-by-word reveal falls back to a timed one.
- **Limits:** one transcription at a time across both editors (the other panel says it's busy); the 200-clip limit applies, and if captions wouldn't fit the panel says how many would and suggests longer captions or a shorter range.

Verified in Chromium with the real Fast model on a 31-second spoken clip on V1: it added 12 captions on V3 in 14 s ("Welcome to RealForge." / "Today we are turning one long" / …), each with one spoken time per word; at 5.0 s the monitor showed "Today we are" — the caption that starts at 4.37 s revealing its words as they're said. Undo removed all 12 in one step and Redo restored them; running it again (8 s with the model loaded) replaced them, leaving 12; and Apply this style to all captions turned every caption amber. Unit tests cover cue→clip conversion (frames, no overlaps, range clipping), replacing, the clip limit, locked/audio tracks, wrapping for portrait frames, spoken-reveal timing and save/load.

## Subtitle files in Sequence Studio

The **Subtitle files** section at the bottom of the **Auto-captions** panel saves the sequence's captions as subtitle files and brings subtitle files in.

- **Download .srt / .vtt:** **Captions** exports the caption titles (from Auto-captions or an import); **All titles** exports every title clip, captions included. Only tracks that are shown count, so titles on a hidden track are left out. Cues are in timeline order with millisecond times (frame-accurate at 24 and 30 fps), keep each caption's line breaks and drop blank lines (which would end a cue early).
  - **SubRip (.srt):** numbered cues, `HH:MM:SS,mmm` times and Windows line ends, which most players and editors expect. SubRip has no escape for `<`, so text that looks like a tag (for example `<laughs>`) gets single angle quotes (`‹laughs›`); players would otherwise hide it as formatting.
  - **WebVTT (.vtt):** `&`, `<` and `>` are escaped. **Word timings in .vtt** (on by default; available when a caption has spoken word timings) adds a timestamp before each word after the first (`Hello <00:00:01.500>there`), so players that support it reveal the words as they're spoken, like the **Word by word, as spoken** reveal.
  - `-->` inside text becomes `→`, so it can't be read as a timing line.
- **Import .srt / .vtt…:** adds each subtitle as a caption title on the panel's **Put captions on** track with its **Look** and the project's brand kit, as auto-captions would, revealed as whole captions. With **Replace earlier auto-captions here** ticked, captions on that track from the first subtitle to the last are replaced; other titles are never touched.
  - WebVTT voice, styling and timestamp tags are removed, character references (`&amp;`, `&#x2014;`) decoded, and NOTE, STYLE and REGION blocks skipped. In SubRip only formatting tags (`<i>`, `<b>`, `<u>`, `<font>`) and position codes (`{\an8}`) are removed, so other text in angle brackets stays.
  - A file timed from 1 hour (broadcast timecode) is moved to the start of the sequence. Subtitles past the 3-minute limit are left out, and the toast says how many. A subtitle that overlaps the next is shortened to end where the next begins.
  - It's one undo step, and it's refused on a locked track, for an empty file, or when every subtitle starts after the limit.

Verified in Chromium: importing an SRT with 3 subtitles (one at 4:00) onto V3 with the Boxed look added 2 boxed captions at frames 30 and 90 ("<i>Hello</i> there" → "Hello there", "Second <one> & more" kept), and the toast said 1 was left out. Downloading gave `Untitled_sequence-captions.srt` (`Second ‹one› & more`) and `.vtt` (`Second &lt;one&gt; &amp; more`), and ffmpeg read both back. A VTT over the second caption replaced it ("Replaced 1 earlier caption"), and Undo restored it. A file timed from 01:00:10 landed at 10 s. **All titles** exported 4 cues, including a ＋ Title. Import is disabled while V3 is locked, and the section fits a 390 px screen. Chromium's own WebVTT parser read an exported file with word timings as two timestamp tags and the text "Hello there world". Unit tests cover cue collection (order, hidden tracks, blank lines), SRT/VTT times and escaping, word-timing tags, parsing both formats, the 1-hour shift, the limit, replacing, locked tracks and SRT/VTT round trips.

## Playback keys in Sequence Studio

Sequence Studio plays and moves around the timeline from the keyboard, as professional editors do. The keys work anywhere except while typing in a text field.

| Key | Action |
|---|---|
| **L** | Play forward. Each further press doubles the speed: 1×, 2×, 4×, 8×. |
| **J** | Play backward, doubling the same way: 1×, 2×, 4×, 8×. |
| **K** | Stop. |
| **K** + tap **J** / **L** | Step one frame back / forward. |
| **K** + hold **J** / **L** | Play at ¼ speed backward / forward until you let go. |
| **Space** | Play or pause at normal speed (also while the playhead slider has focus). |
| **←** / **→** | One frame back / forward. With **Shift**, one second. |
| **↑** / **↓** | The previous / next edit point: a clip's start or end on any track, or the sequence start. |
| **Home** / **End** | The first / last frame. |

- **Speeds:** from one direction, the other key starts again at 1×. A held key's auto-repeat is ignored, so holding L doesn't keep doubling the speed. Changing speed while playing carries on from the same moment without preparing the sound again. Pressing J or L again while the sound is being prepared just changes the speed it starts at.
- **Sound:** you hear the mix from ½× to 4× in either direction, pitched like tape, and backward it plays reversed. At ¼× and 8× playback is silent. Backward playback stops on the first frame and forward playback on the last. The program monitor shows the speed (for example "▶▶ 2×") whenever it isn't normal.
- **Source monitor:** while it has focus (it's outlined and lists the keys), J, K, L and ← / → act on the source instead.
  - Forward uses the media's own playback rate, with its sound at up to 4× and silent at ¼× and 8×.
  - Browsers can't play media backward, so J steps the picture back on every screen refresh, silently.
  - ← / → step one frame of the sequence's frame rate, replacing the media controls' own fraction-of-a-second jumps.
  - The media's own play and pause buttons take over from the shuttle.

Verified in Chromium with two 20 s test-pattern clips on V1 and an 8 s tone on A1 (30 fps), measuring the playhead over time:
- **Forward:** L played at 1.00×, and a second L at 1.99×. Holding L (one press plus auto-repeats) went to 4× (3.91× measured), not 8×. One more L gave 8× (7.72×, as fast as frames decoded), and K stopped dead.
- **Backward:** J played at −1.01× and −2.00×, and L from there went back to +0.96×.
- **Frame steps and slow motion:** K + two taps of L moved 300 → 302, and K + J back to 301. K + holding L played at 0.25× and stopped when L was let go.
- **Ends:** J from frame 20 at 2× stopped on frame 0. L from frame 1150 stopped on frame 1199.
- **Sound:** an instrumented audio node showed the forward mix starting at the playhead (5.000 s from frame 150) at rates 1, 2 and 4, and nothing at 8× or ¼×. Backward used the reversed copy, starting at the mirrored position (19.967 s for frame 600 of 40 s).
- **Space:** from the playhead slider it played at 0.99× and paused again.
- **Navigation:** → / ← gave 101, 102, 101, and Shift+→ 131. ↓ went to the tone's end at 240 then the cut at 600, ↑ back to 240, and End / Home to 1199 / 0.
- **Source monitor:** L played the source at 1×. Three more presses gave 8×, muted with a "▶▶ 8×" readout. J ran it back about a second in a second, and K stopped it. → stepped exactly 1/30 s, and the timeline playhead didn't move.

Unit tests cover the speed sequence (doubling, the limit, switching direction, from slow motion), when sound is heard, the readouts, the time-to-frame mapping both ways (stopping at either end, and the frame shown first going backward), reversing samples, and edit points across tracks.


### Smooth playback of 4K and long-GOP footage

While the program monitor plays, each clip keeps a decoder running forward through its file, so every frame is decoded once. Paused, scrubbing and frame steps still jump straight to the exact frame, drawn at full quality.

Two things made 4K playback lag, and both are fixed:
- **Seeking for every frame.** Each frame shown used to be fetched on its own, seeking back to the previous keyframe and decoding forward from there. With 4K footage whose keyframes are seconds apart, that meant decoding dozens of frames for each one shown.
- **Converting every frame.** Turning a decoded 3840×2160 frame into a picture costs far more than decoding it. Playback now converts only the frame it shows, in one pass at the monitor's size. Frames skipped to keep up are discarded unconverted.

- **Slow computers:** if a computer decodes more slowly than real time, the monitor shows the newest frame it has. Once it falls 2 s behind it jumps to the playhead, and when paused it always shows the exact frame.
- **Jumps:** a jump of more than 2 s ahead, or any step back (including backward shuttle), starts the clip's decoder afresh at the new point.

Measured in production builds in Chromium (software decoding on 4 CPUs, no GPU, the 360p monitor), as distinct pictures shown per second:

| Footage | Before | After |
|---|---|---|
| A 21.7 s 3840×2160 AV1 clip at 25 fps (a typical 4K download) | 13.4 | 22.5 |
| 3840×2160 H.264, keyframe every 4 s | 12.1 | 28.8 |
| 720p H.264, keyframe every 4 s | 10.2 | 29.8 |

On a 4K clip with the frame number drawn into the picture, the monitor used to trail the playhead (and the sound) by a median of 24 frames and up to 63 (2.1 s). Now it shows the playhead's frame.

## Markers in Sequence Studio

Markers label the structure of an edit (chapters, beats, music hits, sections to rework) with a name, a colour and, if you want, a length. Notes are review to-dos you tick off; markers stay.

- **Add one:** press **M** (outside text fields) to add a marker at the playhead. Focus stays where it was, so you can tap M repeatedly, for example to the beat while the sequence plays. A message names it ("Marker 3 at 00:20:00") with an **Edit** button. **M** on a frame that already has a marker opens it for editing instead of adding a second one. In the **Markers** panel, **＋ Marker** adds one with the cursor in its name, and **＋ From In/Out** adds a range marker covering the timeline In to Out.
- **Names and colours:** new markers are numbered ("Marker 4", never repeating a number in use) and take the colour of the marker before them, so a run added left to right stays one colour. There are eight colours: Green, Red, Purple, Orange, Yellow, White, Blue and Cyan. Each marker also has an optional comment.
- **Ranges:** **End here** makes a marker end on the playhead frame, **Make point** turns it back into a point, and **Move here** moves its start to the playhead, keeping its length. **Mark In/Out** sets the timeline In and Out to a range marker, ready for Lift, Extract or a three-point edit.
- **On the timeline:** each marker is a coloured flag on the ruler, with a band under the ruler for its range. Hover for its name, colour, timecode and comment, and click to jump there and edit it. Trim drags, moving clips and dropping media snap to marker frames and range ends.
- **Getting around:** **Shift+M** jumps to the next marker and **Alt+M** to the previous one. **Prev** / **Next** in the panel do the same within the colour shown by the **Show** filter, which also counts each colour.
- **Taking them away:** **Download .csv** gives one row per marker with the columns *Marker Name, Description, In, Out, Duration, Color*, using `HH:MM:SS:FF` timecodes with Out on the last frame covered. It uses RFC 4180 quoting with CRLF line ends, and text a spreadsheet would run as a formula (starting with = + − @) gets a leading apostrophe. **Export XML** carries each marker's name, comment and range to Premiere or Resolve, though not its colour (the export says so).
- **Editing the timeline:** markers are saved with the project and every change can be undone (typing a name or comment is one step). A frame-rate change re-times them. Smart cut moves them with the edit and shortens a range by the frames cut from it. Like notes, they stay at their timeline frame when clips are moved, trimmed, inserted or extracted. Up to 200 markers, with names up to 120 characters and comments up to 1,000.

Verified in Chromium with two 20 s test-pattern clips on V1 (30 fps):
- **Adding:** M at frame 90 added "Marker 1" with focus left on the playhead, and the message's **Edit** button put the cursor in its name, which was renamed "Intro".
- **Ranges and colours:** a marker at 300 was made red, given **End here** at 389 (90 frames) and a comment with a comma, quotes and a line break. M at 600 gave a red "Marker 3", and a second M there opened it instead of adding another.
- **Tapping:** three taps of M, one frame apart, added three markers, and three Undos removed them.
- **Navigation:** from frame 0, Shift+M went to 90 then 300, and Alt+M went back to 90. With nothing after the playhead it said so.
- **Marks:** **Mark In/Out** on the 300–389 marker set the timeline marks to 300–389. **＋ From In/Out** with marks at 450–509 added a 60-frame marker.
- **Panel and ruler:** the Red filter listed 3 of the 4 markers, and the ruler showed 4 flags and 2 range bands. Clicking a flag jumped to its marker and focused its name.
- **CSV:** the download matched the table exactly, with the quoting intact.
- **Saving and layout:** all four survived a reload, and the panel fits a 390 px screen without sideways scrolling.

Unit tests cover numbering and colours, the limits, editing, the point and range helpers, re-mapping (a range shrinking or collapsing to a point), sanitizing stored markers, the CSV (escaping and formula protection), saving and frame-rate changes, snapping, Smart cut and the XML export.

## Three-point editing in Sequence Studio

Choose a source in the media bin to load it in the **Source** monitor, then mark the part you want and where it goes:

- **Source marks:** play or scrub the source and press **Mark in** / **Mark out** (or **I** / **O** while the Source monitor has focus; it's outlined and says which keys act there). The Out includes the frame showing. A bar and a readout show the marked range, and **Clear** (Alt+X) removes the marks. Each source keeps its own marks. Stills have none: their length comes from the timeline (5 s by default).
- **Timeline marks:** **Mark in** / **Mark out** in the timeline toolbar (or **I** / **O** elsewhere) mark the playhead. **Mark clip** (X) marks the selected clip's span and **Clear marks** (Alt+X) removes them. The marked range is shaded on the ruler.
- **Targets:** **Video to** (V1–V3) and **Audio to** (A1–A3) in the Source monitor choose the track. Video files and images go on the video target with their sound, and audio files on the audio target.
- **Overwrite** (.) puts the clip on the target track, replacing whatever is there for its length. Clips are trimmed or split at the edges and nothing else moves.
- **Insert** (,) splits the clips crossing the edit point and moves everything after it later by the clip's length, on every unlocked track, so picture and sound stay in sync. Lock a track to keep it where it is. It refuses to push clips past the 3-minute limit.
- **Lift** (;) removes the timeline's marked range on every unlocked track and leaves a gap. **Extract** (') removes it and closes the gap.
- After an edit the new clip is selected, the playhead moves to its end and the timeline marks are cleared, so pressing **.** or **,** again adds the next shot after it. Source marks stay. Each edit is one undo step, and marks and targets are saved with the project.

Which three points decide the edit:
| Marked | Result |
|---|---|
| Nothing | The whole source, at the playhead |
| Source In/Out | That range, at the timeline In (or the playhead) |
| Source In/Out + timeline Out | That range, ending at the timeline Out (backtimed) |
| Timeline In/Out + source In | The timeline range's length, from the source In |
| Timeline In/Out + source Out | The timeline range's length, ending at the source Out (backtimed) |
| All four, different lengths | The timeline range wins, from the source In; the confirmation says the source Out was ignored |

When the source doesn't have enough media, or a backtimed edit would start before the sequence does, the edit is refused with the numbers ("the timeline range needs 20.00 s but pattern.mp4 has 10.00 s from the source In"). The Source monitor is hidden on narrow screens, so source marks and Insert/Overwrite need a wider window. Timeline marks, Lift and Extract work at any width.

Verified in Chromium with a 20 s test pattern (frame counter in the picture, two copies on V1) and an 8 s tone on A1:
- **Overwrite:** source marks at 2 s and 4 s (Out set with the **O** key in the Source monitor) gave a 61-frame clip. Overwrite at frame 300 put it in the middle of the first clip, which became 0–300 and 361–600 (from 12.03 s), and the playhead moved to 361.
- **Insert:** after Undo, a timeline In at 600 (**I**) and **,** inserted the clip there and moved the second copy to 661. The tone, which ends earlier, stayed put.
- **Backtimed:** with only a source Out at 8 s and a timeline range of 100–159, **.** made a 60-frame clip from 6.03 s, and the message said it was backtimed from the source Out.
- **Target track:** with **Video to** set to V2, the edit went on V2.
- **Not enough media:** a 20 s timeline range from a source In at 10 s was refused with the numbers.
- **Extract and Lift:** **X** on a clip then **'** removed it and closed the gap on V1 and A1 together (the tone was split and pulled in). **Lift** of frames 50–99 left gaps on both tracks.
- **Saving:** marks, targets and the edits survived a reload.

Unit tests cover every combination of marks in the table, backtiming, the error messages, targets, marks replacing each other and clearing, stills, Mark clip, saving and sanitizing marks, re-timing them for a frame-rate change, overwrite (trimming, splitting and removing clips), insert (splitting and moving every unlocked track, locked tracks left alone, the length limit), and lift and extract.

## Trim tools in Sequence Studio

The timeline toolbar has a tool picker. Each tool has a letter key that works anywhere except while typing in a text field. A readout next to the pointer shows the change in frames and the new in, out or edit point. While you drag, the program monitor shows the frame at the edit, then the playhead goes back where it was. The whole drag is one undo step.

- **Select (V):** drag a clip to move it, as before, or drag either edge to trim it. Trimming opens or closes a gap and leaves the other clips alone. An edge stops at the next clip, at the end of the source media, at the start of the sequence and at the 3-minute limit.
- **Ripple (B):** drag an edge, and every later clip on that track moves by the change, so no gap opens. Dragging the start edge keeps the clip where it starts and trims its head. Later clips can't be pushed past the 3-minute limit.
- **Roll (R):** drag the edit point between two clips that touch (or share a transition). One clip gets longer and the other shorter by the same amount, so nothing else moves. Each side needs its media, and each clip keeps at least one frame. Where nothing touches, the edge simply trims.
- **Slip (Y):** drag a clip to play an earlier or later part of its source in the same place, with the same length. It works within the media's length. Stills and titles have nothing to slip.
- **Slide (U):** drag a clip along the track. The clip it touches on each side trims to make room: the one before gets longer or shorter, and the one after starts earlier or later in its media. On a side with no touching clip it fills or opens the gap.
- **Q** (**Trim start to playhead**) removes the selected clip from its start to the playhead and closes the gap, and the playhead moves to follow the picture. **W** (**Trim end to playhead**) removes it from the playhead to its end. **E** (**Extend to playhead**) moves the clip's nearer edge to the playhead, and says why when there isn't enough media or another clip is in the way.

Details:
- Edges snap to the playhead, the start of the sequence and every clip's edges, within about 6 px. Hold **Alt** to drag freely.
- Keyframes stay on the picture they animate. Trimming a head shifts them, so the animation plays at the same moments as before. Fades shrink to fit a shorter clip.
- Transitions follow their clips. Rolling or rippling an edit with a transition keeps its length. Trimming one side changes the length to the new overlap, and the transition is removed once the clips no longer overlap. (Changing a clip's timing in the inspector still removes a transition that no longer fits exactly.)
- Edits only change the clip's own track, and locked tracks show no trim handles and refuse Q/W/E.
- Letter shortcuts now also work after dragging a slider such as the playhead (only text fields keep the keys), and that applies to **N** for notes too.

Verified in Chromium with three 20 s test-pattern clips on V1 (a frame counter in the picture, 600 frames each at 30 fps):
- **W and Q:** W at frame 300 cut A to 300 frames and pulled B and C back. Q on B at frame 360 trimmed its head by 60 frames (B now starts 2 s into its source) and moved the playhead to 300.
- **Ripple:** dragging A's end 30 frames left shortened A to 270 and moved B and C 30 frames earlier. The readout said "Ripple −30 f · Out 00:08:29 · 270 frames", and one Undo restored everything.
- **Roll:** dragging the A|B edit 15 frames right made A 315 frames and B 525 frames from 2.5 s, with C untouched.
- **Slip:** dragging B 30 frames left made it play from 1.5 s in the same place, and the monitor showed that frame. Dragging right stopped with "limit", because B already ran to the end of its media.
- **Slide:** sliding B 15 frames right lengthened A to 330 and started C 15 frames later in its source. Sliding back 7 frames reversed it in proportion.
- **E:** with the playhead 60 frames before C's end, E cut C to 532 frames.
- **Snapping:** a Select-tool drag of A's end to 3 px past the playhead snapped exactly to it and left a gap before B.
- **Locked track:** after locking V1 the handles disappeared and Q said "V1 is locked."
- **Layout:** the toolbar wraps cleanly at phone width.

Unit tests cover trim, ripple, roll, slip and slide with their limits (neighbours, source media, sequence start and the 3-minute limit), stills and titles, keyframes and fades, transitions kept, resized or removed, locked tracks, other tracks left alone, Q, W and E, and the messages when E can't reach the playhead.

## Moving clips in the program monitor

In Sequence Studio you can position clips on the program monitor itself:

- **Click** the picture to select the clip on top at that point (V3 over V2 over V1). The selected clip shows a box with four corner handles while the playhead is over it.
- **Drag** inside the picture to move it. It snaps to the frame's centre lines and to the frame edges (pink guides show what it snapped to); hold **Alt** to move without snapping. A readout shows X/Y while dragging.
- **Drag a corner** to scale around the clip's centre (snaps to 100 %, range 10–300 %).
- **Drag the knob** (the ring near the top of the box) to rotate about the clip's position. Rotation snaps to 0°/90°/180°/270° within 3°; hold **Shift** for 15° steps or **Alt** for free rotation. Range −360° to 360°.
- **Crop:** the **Crop** button on the monitor shows edge handles; drag an edge to trim it (a dashed outline shows the uncropped picture). At least 10 % of the picture stays visible across each axis. Cropping trims in place — the rest of the picture doesn't move.
- **Keyboard:** with the monitor focused, arrow keys nudge by 0.5 % (Shift: 5 %), **+** / **−** scale by 2 % (Shift: 10 %), **[** / **]** rotate by 1° (Shift: 15°).
- The inspector has matching **Rotation (°)** and **Crop left/right/top/bottom (%)** fields; all of them can be keyframed.
- Each drag is one undo step. If Position, Scale, Rotation or a Crop edge has keyframes, a drag adds or updates a keyframe at the playhead instead of changing the whole clip.
- Rendering order per clip: crop the source → grade the cropped picture on its own layer → draw it rotated about the clip's position with its opacity. Clicking selects by the visible (cropped, rotated) picture, and snapping uses its rotated bounds.
- The box is hidden while playing, while exporting, and for clips on locked or hidden tracks. A clip covered by another layer can still be moved with its corner handles, the arrow keys or the inspector.

The box and the picture use the same geometry function as the compositor, so what you drag is exactly what's drawn and exported. Verified in Chromium with full-frame bars on V1 and footage at 50 % on V2: clicking selected the right layer each time; a drag ending just inside the top-left edges snapped flush (X/Y 25 %), the same drag with Alt stayed at 25.8 %/25.5 %, and a drag near the middle snapped to 50 %/50 %; a corner drag scaled to 75.6 %; Undo reverted one gesture at a time; arrow-key nudges moved by 0.5 % and 5 %; and a drag at frame 60 with Position keyed at frame 0 added keys at 60 with frame 30 exactly halfway. The box disappeared during playback and returned on pause.

Rotation and crop, verified in Chromium on a colour-bars clip at 50 % scale: Crop left 50 % left exactly the right half in place (x 0.50–0.75, blue → magenta → cyan); dragging the knob a quarter turn snapped to 90° and the picture measured x 0.359–0.641, y 0.50–0.944 — the cropped half turned about the clip's position, blue at the top; a 720p export's first frame measured the same box and colours. Grading the rotated clip turned exactly that area grey (chroma 0). In crop mode, dragging the (now right-hand) top edge 40 px set Crop top 22.2 % and moved the right edge to 0.578 as predicted; Undo removed it in one step. A rotation keyed 90° → 0° read 45° halfway, and rotation and crop survived a reload.

## Transitions in Sequence Studio

Select the later of two clips on a track and use **Transition from previous** in the inspector.
- **Styles:**
  - **Cross dissolve.**
  - **Dip to black** and **Dip to white:** the outgoing shot fades into the colour over the first half and the incoming one out of it over the second.
  - **Wipe**, **Push** and **Slide**, from the left, right, top or bottom. A wipe reveals the incoming shot from that edge, a push shoves the outgoing shot out the other side, and a slide moves the incoming shot in over it.
  - **Iris:** a circle opening from the centre.
  - **Cross zoom:** both shots push in through the cut.
- **Length and changes:** **Add transition** overlaps the clips by half a second (at most each clip's length less a frame). **Length (frames)**, the style and the direction can be changed at any time, and each change is one undo step. **Remove transition** turns it into a straight cut where the first clip ends, when that's free.
- **Timeline:** the transition shows as a hatched band at the start of the incoming clip, named on hover.
- **Rendering:** preview and export draw transitions with the same compositor code, and each clip's grade, crop, rotation and keyframes still apply during the transition. A dip tints only the picture itself, so the transparent parts of titles and images stay transparent. Sound always crossfades.
- **Saving and XML:** styles are saved with the project; an unknown style in a project file loads as a cross dissolve. In Premiere/Resolve XML, dips export as Dip to Color Dissolve, and the other styles as Cross Dissolves, which the export lists.

Verified in Chromium with a red clip (with a white bar at its left edge) followed by a blue one and a 30-frame transition. At the midpoint the program monitor showed:
- **Cross dissolve:** the two mixed.
- **Dips:** all black or all white.
- **Wipe from left:** blue on the left half and red on the right. **Wipe from bottom:** blue on the bottom half.
- **Push from left:** blue on the left half, and the red shot shifted right with its white bar at the centre.
- **Slide from right:** blue over the right half, with the red shot and its bar still in place on the left.
- **Iris:** blue in the middle, red in the corners.
- **Cross zoom:** the two mixed, with the red shot's bar pushed out of frame.

The timeline band was named "Push from left". Remove made a straight cut at frame 60, and Undo restored the transition. The exported 720p MP4 with the push had the white bar at about 0%, 30%, 50% and 75% across at frames 30, 38, 45 and 52, and all blue at frame 60, matching the preview.

Unit tests cover every style's geometry and timing, validation and labels, adding, restyling, lengthening and removing transitions (only cross dissolves fade the incoming picture; every style crossfades the sound), project round trips, and the XML output.

## Blend modes and green screen

Select a clip in Sequence Studio; **Blend mode** and **Green / blue screen key** sit under the transform fields in the inspector.

- **Blend modes:** how the clip combines with the tracks under it. Normal; Multiply, Darken and Colour burn; Screen, Lighten, Add (linear dodge) and Colour dodge; Overlay, Soft light and Hard light; Difference and Exclusion; Hue, Saturation, Colour and Luminosity. They work on video, images and titles, with opacity, fades, keyframes and transitions on top. Put the clip that should blend on the higher track.
- **Green / blue screen key** (video and image clips) makes the screen colour transparent so lower tracks show through:
  - **Screen colour:** a colour picker, **Green** and **Blue** presets, and, in browsers that have a screen colour picker (Chrome, Edge), **Pick** to click the colour on the monitor.
  - **Similarity:** how far from the screen colour is still removed. **Softness:** the width of the soft edge. **Spill:** how much of the screen's tint to take out of what's kept, such as hair and edges, keeping its brightness.
  - The key measures colour only, never brightness, so greys, blacks and whites are never removed, however dark or bright the screen is lit.
- **Order:** each clip is keyed first (on its own colours), then graded, then composited with its blend mode, opacity and transition. Preview and export use the same compositor code.
- Each change is one undo step. Both are saved with the project, and unknown modes or malformed keys in a project file are dropped. **Paste attributes** has **Blend mode** and **Green / blue screen key** groups. In Premiere/Resolve XML they don't carry over, and the export lists the clips that have them.
- **Speed:** the key runs on the CPU, about 50 ms per 1080p frame, which adds to export time for keyed clips. The preview, at 360p or 720p, keys in a few milliseconds per frame.

Verified in Chromium with a red background on V1 and, on V2, a green-screen clip holding a skin-tone box and a pale-green band. With the default key the screen area showed the red background (236, 58, 40) while the box kept its colour exactly (234, 183, 149). The pale-green band (147, 192, 149) stayed opaque and lost its green cast with spill: 162, 183, 155 at 50 % and 177, 174, 162 at 100 %, at the same brightness. A blue key left the green screen in place. Over the red background, Multiply, Screen, Add, Difference, Darken and Lighten each measured what the formula predicts (Multiply 0, 35, 11; Screen 236, 176, 95; Add 236, 211, 105; Difference 236, 95, 25). 720p exports matched the monitor within 3 levels, for both the keyed and the Difference composite. Unit tests cover the matte, soft edge, similarity, spill, blue screens, existing transparency, validation, project round trips, pasting and the XML note.

## Blur, sharpen and vignette

Select a clip in Sequence Studio and use **Effects** in the inspector, under the blend mode. All three work on video, images and titles, go from 0 to 100 %, and can be keyframed like opacity (◆, ◀ / ▶, easing), for a focus pull or a vignette that closes in.

- **Blur:** a Gaussian blur, sized by the frame (at 100 %, a sigma of 2 % of the frame height), so it looks the same in the preview and at any export resolution, whatever the clip's scale. The picture's edges repeat outwards instead of fading to black, and titles blur without dark fringes.
- **Sharpen:** an unsharp mask at pixel scale. It lifts contrast across edges and leaves flat areas alone. At 100 % it adds 1.5× the fine detail back.
- **Vignette:** darkens the clip's picture towards its corners. It's clear inside an ellipse fitted to the picture and reaches black in the corners at 100 %. Transparent parts of titles and keyed clips stay transparent.
- **Order:** each clip is keyed, graded, blurred, sharpened and vignetted on its own layer before its blend mode, opacity and transition, so effects never touch the tracks below. Preview and export share the compositor.
- **Speed:** in Chrome, Edge and Firefox the blur runs on the GPU. Elsewhere, such as Safari, it runs on the CPU on a smaller copy of the picture and is scaled back up, which looks the same. Sharpen runs on the CPU, about 45 ms per 1080p frame.
- **Saving, pasting and XML:** effects are saved and validated with the project, and **Split** keeps their keyframes. **Paste attributes** has a **Blur, sharpen & vignette** group. In Premiere/Resolve XML they don't carry over, and the export lists the clips that have them.

Verified in Chromium on a clip whose left half is white and right half grey (128), with a 720p preview:
- **Blur 100 %:** 26 px either side of the edge measured 251 and 132, against 250.5 and 132.9 for an exact Gaussian. The corners stayed 255 and 128, so the edges didn't fade.
- **Sharpen 100 %:** the first grey pixel dipped to 80. **Vignette 100 %:** the corners went black, the middle of each side to 120 and the centre stayed 255.
- **Keyframes:** a blur keyed from 100 % at frame 0 to 0 % at frame 60 measured the same as 50 % at frame 30.
- **CPU path:** with the canvas blur filter switched off (as in Safari), every measurement matched the GPU path within 3 levels.
- **Export:** a 720p export matched the preview within 1 level at frames 0 and 30.

Unit tests cover the box-blur approximation, edge handling, transparency, sharpening, the vignette shape, clamping, saving, keyframes across a split, pasting and the XML note.

## Keyframes in Sequence Studio

Select a clip and use the keyframe row under **Position X**, **Position Y**, **Scale**, **Rotation**, the four **Crop** edges, **Opacity**, **Volume**, **Blur**, **Sharpen** or **Vignette** in the inspector:

- **◆** adds a keyframe at the playhead with the current value (lit when the playhead sits on one; click again to remove it). Once a property has keyframes its field is outlined and shows the animated value at the playhead; typing a new value adds or updates the keyframe there.
- **◀ / ▶** jump the playhead to the previous/next keyframe of that property. **✕** stops animating it and keeps the value at the playhead.
- **Easing** (shown when the playhead is on a keyframe) shapes the move to the next keyframe: **Linear**, **Ease in/out** (smooth start and stop) or **Hold** (jump at the next keyframe). Before the first keyframe and after the last, the value holds.
- Keyframes are stored relative to the clip's start, so moving a clip moves its animation. **Split** gives each half exactly the curve it had; changing the frame rate re-times keyframes; trimming keeps keyframes outside the visible range so lengthening the clip again restores them. Diamonds on timeline clips mark keyed frames.
- Animated opacity combines with fades and crossfades; animated volume is applied per audio sample, so ramps are smooth. Keyframes are saved in autosave and `.reelseq.json` (malformed keys are dropped and values clamped on load), and each edit is undoable.

Verified in Chromium on a colour-bars clip at 50 % scale: Position X keyed 25 % → 75 % over 150 frames with Ease in/out, Opacity 40 % → 100 % linear, and Scale held at 50 % until a 30 % key. The program monitor measured X 0.302 at frame 30 (ease in/out predicts 0.302; linear would be 0.35), 0.500 at frame 75 and 0.750 at frame 149, opacity 0.52 and 0.70 at frames 30 and 75, and scale 50 % through frame 149 then 30 % at frame 150. Splitting at frame 75 and reloading the page gave the same values, and a 720p export measured the same X positions (0.250, 0.302, 0.500, 0.750) and opacities (0.40, 0.52, 0.70, 1.0) frame for frame.

## Grading in Sequence Studio

Select a video or image clip in Sequence Studio and open **Colour** in the inspector. It has the same three tools as the Shorts editor, per clip:

- **Scopes** of the **program monitor** — every track composited, after the Video Enhancer — so you can match clips against each other. They update while paused (opening them, switching type or finishing a slider drag shows the current frame).
- **Colour wheels & curves** and **Looks (LUT & CDL)**, stored on the clip. **Apply to all** copies the grade or look to every clip on unlocked video tracks. Slider drags coalesce into one undo step.
- **Order:** each clip is graded on its own layer (wheels → curves → look) before opacity, fades and crossfades composite it over the tracks below, then the sequence-wide Video Enhancer runs on the result. A grade never touches the clip underneath, even at partial opacity.
- Preview and export share the compositor, so exports match the monitor. An export with a clip whose look is missing (or no WebGL2) stops with a message naming the clip instead of dropping the grade. Grades are saved in the sequence and in `.reelseq.json`; malformed values are clamped or dropped on load.

Verified in Chromium with bars on V1 and footage at half size on V2: desaturating V2 left every pixel outside its box unchanged (0.00/255) and made V2 fully grey (chroma 0.00); at 50 % opacity the result matched an exact 50/50 mix of grey V2 over the bars within 0.26/255, so the grade did not leak onto V1. A 720p export's first frame matched the monitor within 2.45/255 mean, the grade survived a reload, and the scopes filled while paused and showed the final value after a burst of slider edits.

## Audio effects in Sequence Studio

Select a clip with sound (on an audio track, or a video with its sound) and use **Audio effects** in the inspector, under Volume:

- **Presets:**
  - **Voice clarity:** low cut, presence lift and gentle compression.
  - **Podcast voice:** the same plus a noise gate and firmer compression.
  - **Reduce rumble:** a 100 Hz low cut.
  - **Telephone:** band-limited to 300 Hz–3.4 kHz.
  - **Music bed under voice:** a dip around 2.5 kHz so speech sits on top.

  A preset fills in all the settings, which you can then adjust.
- **EQ** (with its frequency response drawn above the controls):
  - **Low cut** (Off, or 20–500 Hz) and **High cut** (1–20 kHz, or Off), 12 dB/octave.
  - **Low** and **High** shelves at 100 Hz and 10 kHz.
  - A **Mid** band with its own frequency (100 Hz–10 kHz) and width (Q).
  - Gains are ±18 dB.
- **Noise gate** turns the clip down by **Reduction** whenever it falls below **Threshold**, to hush room noise between phrases. **Attack** and **Release** set how fast it opens and closes. **Hold** keeps it open a moment after the sound stops, and it closes 3 dB below the threshold so it doesn't chatter.
- **Compressor** evens out levels with a 6 dB soft knee: **Threshold**, **Ratio** (1–20:1), **Attack**, **Release** and **Makeup** gain. A line under it says where a full-scale peak ends up.
- **Bypass** hears the clip without its effects and keeps the settings. **Remove all** clears them. Unticking a module removes it; Undo brings it back.
- **Order:** EQ, then gate, then compressor, on the clip's own sound before its volume, keyframes, fades and crossfades. The gate and compressor treat both channels together, so the stereo image holds.
- Preview, Loudness and export all use the same mix. Changing an effect stops playback (as other edits do); press Play to hear it.
- Effects are saved and validated with the project (values clamped to their ranges). **Split** keeps them on both halves, and the gate and compressor start fresh at a cut. **Paste attributes** has an **Audio effects** group. The Premiere/Resolve XML export lists clips that have them, since they don't carry over.

Verified in Chromium on a 7 s stereo WAV (3 s of 50 Hz rumble under a 1 kHz tone, 1 s of near-silence, 3 s of loud tone):
- **Settings:** applying **Podcast voice**, then setting Mid to −4 dB and the compressor threshold to −24 dBFS, stored exactly those values.
- **In the app:** the Loudness panel measured −15.5 LUFS, −2.7 dBTP and 6.9 LU. The same settings run offline gave exactly those figures. With **Bypass** on, it read the untouched −6.7 LUFS.
- **Export:** in half-second windows, the exported file matched the offline processing within 0.05 dB. The exception was the gated near-silence at −75 dB, where the encoder's noise floor added 0.35 dB.
- **Editing:** unticking the gate, **Remove all**, Undo and a reload all kept the right settings.

Unit tests cover each filter's response against the cookbook formulas, real samples filtered by the predicted amount, the compressor's knee and its gain reduction, the gate opening, holding, closing and reopening, stereo linking, when effects count as active, validation and clamping, only clips with sound keeping effects, pasting, the loudness staleness check and the XML note.

## Track mixer in Sequence Studio

**Mixer** in the panel rail opens a channel strip for each track's sound — V1–V3 (the sound of video clips on those tracks) and A1–A3 — and one for the output:

- **Fader:** −∞ (the bottom, −60 dB) to +12 dB in 0.5 dB steps. Double-click returns it to 0 dB. It scales everything on the track, on top of each clip's volume, keyframes, fades and effects.
- **Balance:** L 100 to R 100, double-click to centre. It uses a constant-power pan law that is unity at the centre: turning towards one side keeps that side at full level and lowers the other (−3 dB at the halfway point, silent at the end), so a centred track sounds the same as before.
- **Mute** (the same switch as the timeline's track mute) and **Solo**. While any track is soloed, only soloed tracks are heard; a muted track stays silent even if soloed. The toolbar button says **Mixer · Solo** and the timeline greys the track names that solo silences.
- **Meters:** each strip has a stereo peak meter (−60 to 0 dBFS, red past 0) at the playhead, plus the track's highest peak. They read the mix that last played: press Play, and they follow the playhead whether playing or paused. After an edit they wait for the next Play, as playback does.
- **Output:** the strip for the whole mix carries the output gain (the same setting **Loudness** normalizes) and its meter, measured before the final clip at full scale. When the output goes over 0 dBFS the panel warns that it will clip.
- **Reset faders, balance & solo** puts every track back to 0 dB, centre and no solo (mutes stay).
- Preview, Loudness, auto-captions and exports all hear the same mix. Every change is undoable (dragging a fader is one step), and the settings are saved and validated with the project (values clamped and rounded).
- The Premiere/Resolve XML export lists fader and balance settings in its notes so you can set the track levels there, and exports tracks that solo silences as disabled.

Verified in Chromium with a video clip on V1 (1 kHz tone at −12 dBFS, AAC) and a WAV on A1 (440 Hz at −12 dBFS), with A1 at −6 dB and V1 balanced full left:
- **Meters:** A1 peaked at −18.0 dBFS on both sides. V1 read −11.1, which is the AAC encoder's start transient in the source file (ffmpeg measures −11.14 for the file itself). The output peaked at −8.1.
- **Loudness and export:** the Loudness panel measured −13.5 LUFS and −8.1 dBTP. ffmpeg's `ebur128` gave the exported file the same −13.5 LUFS and −8.1 dBFS. In the steady part of the export, the right channel held only A1 (RMS −21.05 dB against −21.07 expected) and the left both tones (−14.07 against −14.08).
- **Solo:** soloing A1 left only its tone: −18.7 LUFS, −18.0 dBTP, which is correct for a −18 dBFS sine in both channels.
- **Output gain:** +24 dB pushed the output meter to +6.0 dBFS and showed the clip warning. Double-clicking the output fader set the gain back to 0.
- **Editing:** Undo, a reload and **Reset** all kept the right settings. At phone width the strips scroll sideways inside the panel without widening the page.

This also fixed an older mixing bug. Where two decoded audio packets meet, rounding in their timestamps could make both write the same sample and double it — a one-sample click, about 6 dB over the real peak, seen with AAC sources. The mixer's V1 meter first showed it (−7.0 instead of −12). Packet edges now snap to whole samples.

Unit tests cover the pan law (centre unity, each side, halfway), faders in dB with the bottom silent, mute and solo (mute wins), clamping and rounding, loading saved settings, the loudness staleness check, the XML notes and disabled tracks, applying the fader and balance per channel, unheard tracks adding nothing, packet edges writing each sample once, and the meter readings.

## WAV export in Sequence Studio

**More exports → Export WAV ↓** in Sequence Studio's top bar saves the sequence's sound on its own as a 48 kHz stereo WAV file. It is the same mix as the preview, Loudness and video exports: clip volumes, keyframes, fades, crossfades, audio effects, the track mixer and the output gain. Pick the format in the menu next to it (24-bit by default):

- **WAV 16-bit:** CD quality and plays everywhere. It's dithered with triangular (TPDF) noise of ±1 LSB, so quiet fades don't turn into distortion, but exact digital silence stays silent.
- **WAV 24-bit:** for masters and for further editing. Samples are rounded to 24 bits, with no audible quantization.
- **WAV 32-bit float:** keeps everything, including peaks above full scale, so nothing is lost if the mix is too hot.

Details:
- The file runs the length of the sequence, from 0 to the last clip, so it lines up with a video export of the same sequence. Its name is the sequence's name with `.wav`, and an INFO chunk carries the sequence name as the title and ReelCraft as the software.
- **Overs:** if the mix goes above 0 dBFS, a 16- or 24-bit file is clipped at full scale and a warning says by how much, suggesting a lower output gain (Mixer or Loudness) or 32-bit float. A float file keeps the overs, with a reminder to turn the output gain down before delivery.
- Only clips that are heard need their media files: picture-only clips, muted or soloed-out tracks and clips at zero volume can stay unlinked. If nothing is heard, it says so instead of writing a silent file.
- It's quick, because no video is decoded or encoded. A decoding problem stops the export with an error rather than leaving a gap.

Verified in Chromium with an 8 s video on V1 (1 kHz tone, AAC) and a 16-bit WAV on A1 (440 Hz), with A1 at −6 dB and V1 balanced full left:
- **Files:** all three formats came out at 384,000 frames (8.000 s) of 48 kHz stereo. ffprobe read them as `pcm_s16le`, `pcm_s24le` and `pcm_f32le`, with the sequence name as title and ReelCraft as encoder. Each export took under half a second.
- **Accuracy:** the right channel (A1 only) matched the source WAV × −6 dB within 1 LSB at 16-bit (the dither) and at 24-bit, and within float precision (3 × 10⁻⁸) at 32-bit. The left channel measured −14.08 dB RMS and −8.14 dBFS peak in every format, the same as the video export.
- **Overs:** with +12 dB of output gain, the 24-bit file clipped at 0 dBFS and the warning gave the peak as +3.9 dBFS. The 32-bit float file kept peaks of +3.86 dBFS.
- **Nothing heard:** with only an empty track soloed, the export reported that nothing is heard and wrote no file. **Export WAV** is disabled until there's a clip with sound. The header wraps cleanly at phone width.

Unit tests cover the RIFF/WAVE header fields for PCM and float (with its `fact` chunk), round trips at 24-bit and float, padding of odd-length data, the dither's error (no DC, ¼ LSB² power, at most 1.5 LSB) and untouched silence, deterministic output, clipping in PCM against overs kept in float, the INFO chunk's ASCII text, the accepted bit depths, and the export's refusals (empty sequence, nothing heard, an unlinked file that's heard).

## Loudness in Sequence Studio

**Loudness** in the panel rail measures the sequence's mix (every clip that's heard, with its volume, keyframes, fades, crossfades and effects, and the mixer's track faders and balance) to ITU-R BS.1770-4 and EBU R128:

- **Measure mix** shows **integrated** loudness (gated: silence and passages more than 10 LU below the rest don't count), **true peak** (oversampled 4×, so peaks between samples count), **loudness range** (EBU Tech 3342), and the loudest **short-term** (3 s) and **momentary** (400 ms) values.
- The **graph** plots short-term and momentary loudness across the sequence with the target as a dashed line. Click it to move the playhead, or use **Jump to loudest moment**.
- **Normalize** sets the **output gain** (±24 dB, applied to the whole mix) to reach the chosen target, but never more than lets the true peak reach the ceiling:
  - Streaming and social (YouTube, Spotify, TikTok): −14 LUFS, −1 dBTP.
  - Apple Music and podcasts: −16 LUFS, −1 dBTP.
  - Broadcast, EBU R128: −23 LUFS, −1 dBTP.
  - Broadcast, ATSC A/85: −24 LUFS, −2 dBTP.
  - Custom: your own target and ceiling.
- When the ceiling stops it short of the target, the message says so, and you'd need to lower the loudest moments to get closer. You can also type an output gain. A badge shows how far the mix is from the target, and the panel warns when peaks would clip.
- After an edit that changes the sound, the measurement is marked out of date until you measure again. Changing only the output gain just shifts the readings.
- The output gain applies to the preview and to exports, and is saved and validated with the project. It's an undoable edit, it's shown on the toolbar button, and the Premiere/Resolve XML export notes it.
- **Live meter:** once the sequence has been played, a meter under the program monitor shows the momentary and short-term loudness at the playhead, during playback and when paused. It reads what you hear, output gain included.
- Measuring runs in a background worker, so the page stays responsive.

Verified on a 30 s stereo test mix with loud, silent, quiet and rising passages (16-bit WAV on A1):
- **Measurement:** the panel measured −17.3 LUFS integrated, −2.9 dBTP and 16.7 LU, against ffmpeg's `ebur128` −17.3 LUFS, −2.9 dBFS and 16.8 LU.
- **Normalize:** to −14 LUFS it stopped at +1.9 dB (−15.4 LUFS, true peak −1.0 dBTP) and said the ceiling had stopped it. To EBU R128 it set −5.8 dB, giving −23.1 LUFS ("On target").
- **Live meter:** at frame 395 it showed −37.6 / −42.0 LUFS, the same as measuring the source offline at that moment.
- **Export:** the exported file (Opus audio) measured −23.3 LUFS with ffmpeg. The encoder took 0.2 LU off this noise-based test signal.
- **Editing and reload:** typing −3 set the gain and shifted the readings by the same amount. Changing a clip's volume marked the measurement out of date and disabled Normalize until Undo. The gain survived a reload.

Unit tests check the K-weighting against the BS.1770 coefficients, a 1 kHz tone at −23 dBFS reading −23.0 LUFS, other sample rates and mono, both gates, loudness range, true peak within 0.1 dB from 100 Hz to 20 kHz at any phase, normalizing (target, ceiling and range limits), and saving, staleness and the XML note.

## Sequence Studio layout

Sequence Studio is laid out like a desktop editor and fits the window, so nothing scrolls the page:

- **Top bar:** **File** (New sequence, Open project…, Save project, Import media…), the project name, the export resolution, **Export sequence ↗**, and **More exports** — the WAV format and **Export WAV ↓**, **Export XML (Premiere/Resolve)**, **Export OTIO (OpenTimelineIO)** and **Export EDL…**.
- **Panes:** media bin above the Source monitor on the left, the program monitor in the middle, the inspector on the right, and the timeline across the bottom. Every border between panes can be dragged — or focused and moved with the arrow keys — and the sizes are remembered in this browser. Each pane scrolls on its own.
- **Panel rail:** the strip at the right edge opens Auto-captions, Smart cut, Brand kit, Mixer, Loudness, Notes and Markers in the inspector's place; badges show open notes, markers, solo and output gain. Click the same button again, **Inspector**, or a panel's ✕ to go back to the inspector. N and M still open Notes and Markers from the keyboard.
- **Timeline toolbar:** one row — Undo and Redo, the trim tools, Split, Delete, Ripple delete, trim to playhead, the three-point marks, ＋ Title and ＋ Note — with zoom at the end. Icon buttons have names for screen readers and tooltips; if the window is narrow the row scrolls sideways instead of wrapping.
- **Phones and narrow windows (under 900 px):** the program monitor stays on top, with tabs under it for Timeline, Media, Source, Inspector and each panel. Choosing a file in Media switches to the Source tab, and closing a panel goes back to the timeline.
- **Keyboard:** shortcuts work as before, except while a menu or dialog is open, which keeps its own keys.

Verified in Chromium at 1024×768, 1280×720, 1440×900 and 1920×1080: no page scroll or sideways overflow, the timeline toolbar on one row, the program monitor scaling with its pane; dragging a splitter with the keyboard resized the timeline and the layout was saved. The File and More exports menus opened, J/K/L did nothing while a menu was open, **Export EDL…** opened its dialog with focus inside it and Escape closed it; rail panels opened in the inspector's place and closed again; M, N, J/K/L and Home/End worked. On an iPhone-sized screen the tabs switched views, a media tap opened Source, a closed panel returned to the timeline, and nothing scrolled sideways. No page errors.

## Browser limitations and deferred features

**Export paths.** Where WebCodecs is available (Chrome, Edge, recent Safari and Firefox), exports are frame-exact: each output frame is decoded at its exact source timestamp, composited with the same code as the preview and encoded — the clip is never played, so no frames are dropped. MP4 (H.264 + AAC) is used when the browser can encode both, otherwise WebM (VP9 + Opus); the job shows which. Speed changes are rendered offline with a pitch-preserving time-stretch (WSOLA). How fast this runs depends on the device: with hardware video decode/encode it is typically faster than real time; on CPU-only machines it can take longer than the clip, but the result is still complete. If WebCodecs can't decode the source or encode the size at 720p/1080p, the export falls back to the original real-time capture: canvas + WebAudio + MediaRecorder exports run in real time. Keep the tab visible. Resolution is fixed by the selected preset, while frame rate/bitrate are targets and may vary under device load. Format selection prefers supported H.264 MP4, then browser-selected MP4, then WebM; the UI reports the available choice. MP4 alone does not guarantee H.264/AAC compatibility. Pitch preservation depends on the browser.

Not implemented: AI highlight selection, multitrack video/audio, external music mixing, transitions between clips (Sequence Studio has them), keyframes (Sequence Studio has them), noise reduction, a native Filmcraft/WASM engine, or guaranteed Instagram-compatible encoding on every browser. (Auto-reframe now follows faces and subjects in the Shorts editor — see *Auto-reframe in the Shorts editor*.) No placeholder controls are presented for these features.

## Validation

Run `npm test`, `npx tsc --noEmit`, and `npm run build`. Regression tests cover timing, fades, legacy project loading, snapshot isolation, actual queue wiring, component edits/undo, render-layer ordering, and timeline geometry. Existing seek timeout, cancellation and audio-initialization tests are retained.

Before release, use a short source with visible motion and audio to check import → trim → speed → title/color/audio edits → download. Inspect the output duration, dimensions, frame progression, sound/fades, titles and subtitle timing. Test 720p/24 and 1080p/30, cancellation, and the small-screen layout.

The development environment could not complete this browser smoke test: local Chromium was blocked from creating its process socket and shared Chrome could not connect to the local development server. Build/unit/component checks do not establish media-encoder or visual behavior in a real browser.

## Editable template gallery

Open **Templates** after loading a source. Choose a style, then **Apply to this clip** or **Apply to selected**. Browse cards without changing the project. Applying replaces the clip's color and title styling, preserves any existing nonempty enabled title text, and keeps source trim, framing, playback speed, audio and caption text. Undo restores the prior look. Templates use output seconds for animation and opening title defaults; title ranges remain stored in source seconds like other titles.

| Original Reelcraft style | Inspiration from the provided CapCut shortlist | Native implementation |
| --- | --- | --- |
| Weekend Journal | [weekend story](https://www.capcut.com/template-detail/weekend-story/7547228528903720253) | Warm color, gentle push-in, border and progress line |
| Rhythm Frames | [LF](https://www.capcut.com/template-detail/LF/7493918549925203253) | Smooth rhythmic zoom, framed composition, manual pulse tempo |
| Momentum | [trending video](https://www.capcut.com/id-id/template-detail/trending-video/7606590613190053125) | Bold opening title, push-in and moving accent line |
| Prism Reveal | [EPIC TRANSITION](https://www.capcut.com/template-detail/EPIC-TRANSITION/7628152739305917716) | Opening accent sweep, rising title and corner marks |
| Slow Spotlight | [Trending template](https://www.capcut.com/template-detail/Trending-template/7687835534021971220) | Gentle zoom-out, vignette and minimal title |

These designs are original, locally rendered interpretations of broad styles, not exact reconstructions or imported CapCut templates. No CapCut media, music, project files or proprietary transitions are bundled. The source shortlist was selected using publicly displayed template uses and likes, not Instagram views or a measured engagement rate. Popularity of the source templates is not attributed to these recreations.

All template motion and text use the existing shared canvas compositor in preview/export. Customizations persist in v1 project JSON and queued export snapshots. Optional caption styling applies only to that clip and does not change caption text or SRT. Bypassing template motion/decorations retains the applied color/title edits. Pulse tempo is manual; this version does not detect audio beats, stitch multiple sources or add music. Slow Spotlight preserves playback speed; change it in Clip when desired.

Gallery thumbnails are labeled style sketches. Actual footage is previewed after applying. A real-browser visual and video-encoding check is still required before release; the current execution environment blocked Chromium process sockets. Unit/component tests cover application/undo, batch independence, speed-aware timing, malformed imports, persistence, export snapshots, drawing and preview/export geometry.
