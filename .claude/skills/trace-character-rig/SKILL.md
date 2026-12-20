---
name: trace-character-rig
description: Build a skinned vector rig for a cartoon character from its model/turnaround sheet (like assets/cuu.png) by measuring the drawing instead of guessing — crop views and parts, threshold ink to gray/B&W masks, vectorize to Bézier, read joints from the sheet's skeleton overlay, fit the part drawings onto the front view and emit rigs/<char>_traced. Use when the user asks to dựng/tạo/sinh rig nhân vật từ ảnh mẫu, chuyển ảnh mẫu (model sheet) thành rig/vector, trace nhân vật, or add a new character drawn like Cừu.
---

# Trace a model sheet into a rig

Pipeline lives in `src/trace/` (Node ESM, sharp + @resvg/resvg-js, no Python/OpenCV):

| step | script | output |
|---|---|---|
| inspect sheet | `grid_overlay.js` | labelled coordinate grid PNG |
| trace | `ref2vec.js <sheet.json>` | `output/trace/<char>/<crop>/{01..10 stage PNGs, vector.svg, data.json}`, `summary.json`, contact sheets |
| name joints | `annotate_joints.js <crop dir>` | numbered joint markers + list |
| assemble + rig | `assemble.js <assemble.json>` | `rigs/<char>_traced/{rig.json, parts.json, assembly.json, rest.svg, assembly_compare.png, …}` |
| pose stress | `pose_test.js <rig dir>` | `rigs/<char>_traced/pose_test.png` |

Rendering uses the generic `renderRigCharacter` (src/core/character_renderer.js); traced pieces are
`rig.skinned_parts` rendered by src/core/skinned_renderer.js (every Bézier control point skinned by
blended bone matrices). Worked example: `src/trace/configs/cuu.json` + `cuu.assemble.json`.

## Ground rules

- **Run every heavy script through the watchdog** (lowest CPU/IO priority, kills on RSS/time):
  `G=.claude/skills/trace-character-rig/scripts/guarded.sh; $G 2000 300 node --max-old-space-size=1536 src/trace/ref2vec.js …`
  Limits that worked for a 2700px sheet: ref2vec 2000MB/300s (peak ~400MB, 30–100s), assemble
  1200MB/90s (~100MB, 1s), pose_test 1000MB/60s. Report peak RSS to the user.
- Never read `resvg.render().pixels` inside a loop — it is a getter that copies the whole buffer per
  access (this once ate 7GB and swapped the machine). Read it once into a local.
- Never overwrite a hand-built rig (`rigs/<char>/`); traced output goes to `rigs/<char>_traced/`.
- Before editing `src/trace/*`, check `ps -eo pid,etime,cmd | grep -w claude` — another session may
  be editing the same files. If so, stop and ask the user which session owns the work.
- Measure, don't guess: every coordinate in a config must come from a grid overlay, a probe, or
  data.json. Verify each step visually (Read the PNGs) before moving on.

## Sheet requirements (check first, tell the user what is missing)

1. A **front view** with a skeleton overlay: saturated cyan/magenta lines and joint dots (hues in
   `overlay.hueRanges`). Other views (back/left/right) are traced but not assembled yet.
2. A **parts row**: at least `head_front`, `body_front`, one arm drawn with pivot dots
   (shoulder/elbow/wrist), and a leg pair drawn with pivot dots (hip/knee). Open limb tops are fine.
3. Character ink is **tinted** (e.g. brown); annotations (text, pointer lines, arrows) are
   **neutral gray** — that is how they are told apart. Light, flat-ish paper.
4. Topology the assembler knows: head (+2 side ears), body, 2 arms, 2 legs, mirrored left/right.
   Other topologies (tail, wings, props) need assemble.js extensions — say so instead of forcing it.

## Workflow

### 1. Inspect the sheet
```
node src/trace/grid_overlay.js assets/<char>.png <scratchpad>/grid.png 100
```
Read the grid; note the y-band of the views row and of the parts row (exclude title text).
Zoom with `… <out> 25 x,y,w,h 2` where needed.

### 2. Trace config
Copy `templates/sheet.template.json` to `src/trace/configs/<char>.json`. Fill `source`, the two
`layout` rows (`region` = [x, y, w, h] band, `names` left→right in drawing order). Knob reference:
`references/config.md`. Run:
```
$G 2000 300 node --max-old-space-size=1536 src/trace/ref2vec.js src/trace/configs/<char>.json
```
`detectLayout` throws if the drawing count in a row ≠ names count → tighten the band or adjust
`mergeGap`. Use `--only=a,b` to iterate on single crops.

**Gate** (summary.json / console): ink IoU ≥ 0.90 for every crop; front view has the joint count of
the overlay; symmetric parts have `symmetry.mismatch` < 0.03. Read `contact_*.png`, and for each
piece you will assemble read `07_regions.png` + `08_vector.png`: the silhouette must contain the
whole drawing (a white hole where fur/wool should be = leaky outline, see troubleshooting).

### 3. Name the joints
```
node src/trace/annotate_joints.js output/trace/<char>/front
node src/trace/annotate_joints.js output/trace/<char>/arm_left   # and the leg pair
```
Read the annotated PNGs. Map front-view joint indices to names in the assemble config (`joints`),
and part marker indices to front joints (`pieces.<p>.markers`). "left" = limb on the viewer's left.
Pairs are symmetrised about the measured axis automatically.

### 4. Assemble config + run
Copy `templates/assemble.template.json` to `src/trace/configs/<char>.assemble.json`, fill
`joints`, `pieces`, `rig` (axis/ground/height/canvas in rig px). Run:
```
$G 1200 90 node --max-old-space-size=1024 src/trace/assemble.js src/trace/configs/<char>.assemble.json
```
**Gate**: `silhouette_iou` ≥ 0.95, `ink_mean_dist_rig_px` ≤ 2.5, marker errors ≤ ~10px. Read
`assembly_compare.png` (reference | rig | diff: red = only in reference, blue = only in rig).

### 5. Pose stress test
```
$G 1000 60 node src/trace/pose_test.js rigs/<char>_traced
```
Read `pose_test.png`: elbows/knees bend smoothly, no tearing at ear roots, no seams between pieces,
arms in front of the body in the front view.

### 6. Report
Numbers (IoU, ink distance, marker errors, peak RSS), the compare + pose images, known limitations
below, and what was not verified. Don't wire the rig into scenes unless asked.

## Troubleshooting

| symptom | cause | fix |
|---|---|---|
| fur/wool missing from a piece (white hole inside the outline) | outline fades out (gap) so the background floods in | gap seal is automatic (`ink.gapCloseMax`, `gapGainMin`); gain-tested bridging handles open ends (`maxBridgeTries`). Check `warnings` for "outline gap sealed"/bridges |
| ring/dot from an annotation pointer on the piece | pointer dot detached from its neutral line, rim reads as tinted ink | `ink.pointerChain` (px gap to chain dots to the pointer), `ink.pointerHalo` |
| thin stroke sticking out of the silhouette | pointer line touching the drawing | `ink.spurRadius` (border spurs are trimmed) |
| part row finds too many/few drawings | title text inside the band / pieces too close | narrow `region`; raise/lower `mergeGap` |
| joints missing on arm/leg parts | pivot dots not in the overlay hue/sat range | check `02_overlay.png`; widen `overlay.hueRanges` / lower `overlay.satMin` |
| ring left around pivot dots after cleaning | dot rim not covered by the overlay mask | `overlay.markerRing` (extra growth around round markers) |
| overlay residue (dark ring at pelvis) | overlay mask too tight | lower `overlay.satMin`, raise `overlay.grow` |
| arms hidden behind body | z-order | `z_order`/`front_z_order` in the assemble config |
| ear root tears when rotating | ear ink is one compound path with the wool outline | keep ear rotation within about ±20°; ramps are already restricted to ear regions + ink |
| machine swaps / disk 100% | unguarded run, buffer copies in loops | guarded.sh; read `.pixels` once |

## Known limitations (state them to the user)

- Fills are flat per region (no blush/gradients/soft shading yet).
- Only the front view is assembled into a rig; back/side traces exist as data only.
- Face is part of the static head drawing — no expression swaps or blinking yet (face anchors could
  be derived from the eye/mouth regions).
- Tuned on one sheet (Cừu). Expect to tune ink/overlay knobs on a sheet with different line colour,
  paper or overlay hues.
