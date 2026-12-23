# Licenses and provenance

The suite's original code is MIT-licensed except for CAD Rescue, which is distributed
under GPL-3.0-only. Read the license in each plugin archive before redistributing it.

- **Frame Lab** includes selected unchanged source files from
  [Minecraft Frame Bench](https://github.com/fortunexbt/minecraft-frame-bench),
  MIT. Its original license and source revision notice are bundled beside the
  harness. Minecraft, shader packs, Java, Minescript and ASM binaries are not bundled.
- **Tablebeam** is a standalone implementation informed by the author's earlier
  Tablebeam project. Its deterministic calculation code does not require pandas or
  an external AI provider.
- **Fit to Upload** invokes a separately installed FFmpeg and FFprobe. Those tools
  and their configured codecs retain their own licenses; binaries are not bundled.
- **CAD Rescue** uses separately installed ezdxf (MIT) for DXF processing. Its optional
  DWG adapter invokes a separately installed `@mlightcad/libredwg-web` runtime,
  which declares GPL-3.0. CAD Rescue's own package is GPL-3.0-only. The suite does not
  distribute that runtime or claim ownership of upstream CAD data or libraries.

The remaining plugins use the Python standard library and, for optional live
repository operations, separately installed Git or GitHub CLI. The catalog icons
and the test fixtures are original unless an adjacent notice says otherwise.

## Demo inputs in `samples/`

The catalog site runs each tool on one of these files. None was edited except where
noted.

- `tablebeam/penguins.csv`: Palmer Penguins by Allison Horst, Alison Hill and Kristen
  Gorman, from [allisonhorst/palmerpenguins](https://github.com/allisonhorst/palmerpenguins)
  (`inst/extdata/penguins.csv`, commit `8957207`). Data collected by Kristen Gorman with
  Palmer Station LTER. CC0 1.0.
- `ci-spend-check/barter-runs.json`: the GitHub Actions API record of every workflow run
  of the public repository [fortunexbt/barter](https://github.com/fortunexbt/barter) (MIT),
  saved on 2026-10-23 with `ci_spend_check.py fetch fortunexbt/barter --limit 100 --jobs`.
  It includes the commit metadata the API returns, such as author names and emails.
- `asset-check/`: the [Fox](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Fox)
  model from Khronos glTF-Sample-Assets (commit `15cd02d`). Model by PixelMannen, CC0 1.0;
  rigging and animation by tomkranis, CC BY 4.0; glTF conversion by AsoboStudio and
  scurest, CC BY 4.0. The upstream `LICENSE.md` is beside it.
- `cad-rescue/case-foam.dxf` and `case-foam-damaged.dxf`: drawn for this repository by
  `scripts/make_case_drawing.py` from `art/pockets.json`, the cutting drawing of the foam on
  the front page. The damaged copy has seven faults and a cut-off end, written in by the same
  script. MIT.
- `shipproof/pyodide.mjs` and `pyodide-314.0.6.mjs`: from the npm packages `pyodide@314.0.7`
  and `pyodide@314.0.6`, MPL-2.0. The source form is at
  [pyodide/pyodide](https://github.com/pyodide/pyodide/tree/314.0.7).
- `fit-to-upload/clip.mp4`: five seconds (1:15.5 to 1:20.5) of
  [Big Buck Bunny](https://peach.blender.org/), (c) 2008 Blender Foundation, CC BY 3.0. Cut
  with stream copy by `scripts/make_samples.py`, so the frames are not re-encoded, from
  [BigBuckBunny_640x360.m4v.zip](https://download.blender.org/peach/bigbuckbunny_movies/BigBuckBunny_640x360.m4v.zip),
  downloaded 2026-12-23. The script holds the SHA-256 of the source and of the clip.
- `minecraft-capture/`: the twelve files of capture session `mmc-r12-112954` from the
  author's [minecraft-apple-silicon-framework](https://github.com/fortunexbt/minecraft-apple-silicon-framework)
  (MIT), recorded on 2026-10-06 with Minecraft 26.3.

`site/recorded/` holds what the tools answered on these files, and the files they wrote.
`scripts/record_demos.py` makes it again.

## The site

It bundles two typefaces under the SIL Open Font License 1.1, as the variable Latin files
their projects publish: [National Park](https://github.com/benhoepner/National-Park) by
Andrea Herstowski, Ben Hoepner and Jeremy Shellhorn, and
[Red Hat Mono](https://github.com/RedHatOfficial/RedHatFont) by MCKL for Red Hat. The
instruments in the case are original, modelled and rendered by `art/render_case.py`.

At run time the page loads [Pyodide](https://pyodide.org) (MPL-2.0) and, when Fit to Upload is
run there, [`@ffmpeg/core` 0.12.10](https://github.com/ffmpegwasm/ffmpeg.wasm), a build of
FFmpeg with libx264 under GPL-2.0-or-later, both from jsDelivr. Neither is copied into this
repository.
