# Fieldwork

Eight command-line tools for ChatGPT and Codex, and a second program that checks what they say.

An agent can run a good tool and still give you a wrong number: the tool has a bug, or the
agent misquotes it. So every Fieldwork answer comes with a checker. It is written in another
language, shares no code with the tool, opens your file itself and works the values out again.
Hand it the sentence your agent wrote and it also says which numbers in that sentence are not in
the answer.

**Seven of the eight tools have zero dependencies.** Each is one file on Python's standard library,
and every checker is plain JavaScript on Node's own modules. CAD Rescue needs ezdxf. Fit to Upload
runs the FFmpeg you installed. Frame Lab's optional Minecraft recorder is separate from the tool and
needs ASM and Minescript. The page runs the tools in Pyodide, and the packages in
`requirements-dev.txt` only test them.

[![The open case on the front page, with a sentence from Frame Lab being checked](docs/case.webp)](https://fieldwork-plugins.vercel.app)

**[Try it on your own file](https://fieldwork-plugins.vercel.app).** The page runs seven
of the tools and all eight checkers in your browser and uploads nothing. Fit to Upload needs
FFmpeg, so the page shows its recorded run and you run it on your own machine.

![Tablebeam's answer beside the checker's second opinion](docs/bench.webp)

## Install

```sh
codex plugin marketplace add fortunexbt/fieldwork-plugins
codex plugin add tablebeam@fieldwork
```

| Tool | What it does | Needs |
| --- | --- | --- |
| [Frame Lab](plugins/frame-lab) | Measures frame times: the true 1% lows, the stutters, and whether two runs really differ | |
| [Fit to Upload](plugins/fit-to-upload) | Fits a video under an upload limit, and finds the size that looks best there | FFmpeg |
| [Tablebeam](plugins/tablebeam) | Answers questions about a CSV with exact decimals and shows the rows it used | |
| [ShipProof](plugins/shipproof) | Compares the file a URL serves with the one you built, byte for byte | |
| [Safe Tidy](plugins/safe-tidy) | Finds copies and sorts a folder, with a receipt that undoes it. It never deletes | |
| [CAD Rescue](plugins/cad-rescue) | Repairs damaged DXF drawings and lists every line it changed | ezdxf |
| [CI Spend Check](plugins/ci-spend-check) | Finds the GitHub Actions failures you paid for more than once | |
| [Asset Check](plugins/asset-check) | Weighs a glTF model and shows where its triangles go | |

They need Python 3.11. The checkers need Node 20.

## Check an answer

```sh
$ python tablebeam.py query penguins.csv --spec query.json --json --explain > answer.json
$ node check.mjs answer.json --says "342 of 344 rows matched."
```

Add `--in FOLDER` if the files are not in the current folder and `--json` for a report a program
can read. The exit code is 0 if everything it checked holds, 3 if something is wrong and 1 if it
could not check.

The tools share one contract. `--json` prints one envelope, `--schema` prints its JSON Schema,
and `--explain` adds the main claims with the place in the data each comes from. Exit codes are
0 for fine, 3 for finished but needs a decision, 1 for could not finish and 2 for wrong arguments.

## How good are the checkers?

I tested them by planting mistakes, in two ways.

**Wrong values.** `scripts/score_checkers.mjs` changes one value at a time in the recorded
answers: the last digit, one percent, the sign, a dropped row. Of 5,381 wrong values the
checkers caught 4,530. 750 were in fields they list as not checked, and 101 got through.

**Broken tools.** `scripts/plant_bugs.py` puts one small bug in a copy of a tool, on a line the
demo runs, and lets it answer. Three tools have been tested this way. Of 263 planted
bugs, 93 changed the answer, and the checkers caught 86 of those 93.

| Checker | Wrong values caught | Got through | Listed as not checked | Buggy answers caught |
| --- | ---: | ---: | ---: | ---: |
| Frame Lab | 966 of 993 | 24 | 3 | not tested |
| Fit to Upload | 256 of 411 | 25 | 130 | not tested |
| Tablebeam | 635 of 643 | 1 | 7 | 20 of 21 |
| ShipProof | 287 of 490 | 26 | 177 | not tested |
| Safe Tidy | 526 of 635 | 4 | 105 | not tested |
| CAD Rescue | 257 of 333 | 1 | 75 | not tested |
| CI Spend Check | 921 of 940 | 1 | 18 | 56 of 61 |
| Asset Check | 682 of 936 | 19 | 235 | 10 of 11 |

I counted on 23 December 2026. I tightened the Tablebeam, ShipProof, Fit to Upload, Asset
Check and CI Spend Check checkers afterwards and have not counted those again.

What gets past them:

- Fields a checker cannot work out a second way. It lists these every time as not checked.
  Fit to Upload's picture-quality scores are the main ones.
- The last printed digit of a few figures that can only be confirmed to within a tolerance.
- A misquoted number that happens to appear elsewhere in the same answer. The checker then
  accepts the sentence and names the wrong source. Of 90 sentences
  with one number changed, 62 were caught.
- A wrong question. If the agent filters on the wrong column, both programs answer that question
  correctly.

The counts are in [`site/recorded/scores.json`](site/recorded/scores.json). Both scripts print
every miss.

## Work on it

```sh
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt -r plugins/cad-rescue/skills/cad-rescue/requirements.txt
python -m unittest discover -s tests         # includes every tool run the way an agent runs it
node scripts/score_checkers.mjs --check      # every recorded answer still holds
python scripts/build_site.py                 # the site, into .artifacts/site
node tests/browser.mjs chromium phone        # drives it; needs `npm install --no-save playwright`
```

The answers you see first on the site were recorded with `scripts/record_demos.py`, and the page
says so until its own run replaces them. In the browser the tools run unmodified in Pyodide with
two stand-ins from `site/run/`: hard links on an in-memory disk and HTTP through the browser.

GitHub Pages publishes `main` by itself. Vercel does not: run `vercel link --project fieldwork-plugins`,
then `vercel deploy --prod`. The samples and their licences are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

If Fieldwork is useful to you, you can [support this project](https://fortunexbt.com/support).

## Licence

MIT, except `plugins/cad-rescue`, which is GPL-3.0-only.
