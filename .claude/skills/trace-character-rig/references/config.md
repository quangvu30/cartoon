# Config reference

All pixel values are ORIGINAL sheet pixels unless noted (the tracer works at `upscale`× internally
and emits crop-local original-pixel coordinates in data.json).

## Trace config — `src/trace/configs/<char>.json` (read by ref2vec.js)

| key | default | meaning |
|---|---|---|
| `character` | — | output folder `output/trace/<character>/` |
| `source` | — | sheet image path |
| `upscale` | 2 | internal upscale (lanczos) |
| `paper` | — | background colour for vector renders |
| `layout[]` | [] | rows of drawings: `{kind: view\|part, region: [x,y,w,h], names: [...], mergeGap}`. Drawings are auto-detected (tinted ink + overlay), merged when closer than `mergeGap`, sorted left→right; count must equal `names.length` |
| `views`, `parts` | {} | optional manual boxes `{name: [x,y,w,h]}` overriding auto layout |
| `ink.lumaMax` | — | strong ink: luma below this… |
| `ink.inkSatMin` | 0 | …and saturation ≥ this (neutral annotations excluded). Cừu: 110 / 0.15 |
| `ink.neutralDarkMax` | -1 | also accept neutral pixels darker than this (sheets with black ink) |
| `ink.lumaWeak`, `weakSatMin`, `weakHues` | 150 / 0.12 / all | weak ink (light inner detail lines) by luma + sat + hue ranges |
| `ink.closeRadius` | — | morphological close before filling the silhouette (Cừu: 2) |
| `ink.gapCloseMax` | 12 | largest close radius tried to seal a leaky outline (smallest first) |
| `ink.gapGainMin` | 1.25 | seal accepted only if filled area grows by this factor |
| `ink.maxBridgeTries` | 40 | free-end pairs tried for bridging open outlines; a bridge is kept only if it encloses real area |
| `ink.spurRadius` | 3 | opening radius that trims thin strokes poking out (pointers) |
| `ink.pointerChain` | 6 | gap (px) to chain detached neutral dots to an edge-touching pointer line |
| `ink.pointerHalo` | 2 | ink removed around those dots |
| `ink.blobK` | 1.9 | ink thicker than blobK × stroke width becomes a filled blob (pupils, hooves) |
| `overlay.satMin`, `hueRanges` | — | skeleton overlay colour (Cừu: 0.25, cyan [165,215] + magenta [285,335]) |
| `overlay.grow` | — | overlay mask growth before inpainting (Cừu: 3) |
| `overlay.markerRing` | 2.5 | extra growth around round pivot markers |

## Assemble config — `src/trace/configs/<char>.assemble.json` (read by assemble.js)

| key | meaning |
|---|---|
| `trace` | trace output dir (`output/trace/<char>`) |
| `out` | rig output dir (`rigs/<char>_traced`) — never the hand-built rig dir |
| `view` | overview crop the pieces are fitted onto (`front`) |
| `rig.axis`, `rig.ground`, `rig.height`, `rig.canvas` | rig space: centre x, ground y, silhouette height, [w, h] |
| `joints` | `{name: front-view joint index}` from annotate_joints. Required names: `hair_tip, hair_root, neck, pelvis`, and `_left/_right` of `shoulder, elbow, wrist, hip, knee, ankle` |
| `pieces.body` / `pieces.head` | `{source, fit: "chamfer_symmetric", scale_range}`; body needs `center_between: [jointA, jointB]` (vertical search band), head uses `top_align: true` |
| `pieces.arm_left` / `pieces.leg_left` | `{source, fit: "markers", markers: {partMarkerIdx: jointName}}`; leg pair drawings add `half: "left"` (clip to the left half) |
| `pieces.arm_right` / `leg_right` | `{mirror_of: "arm_left"}` — mirrored about the axis |
| `z_order`, `front_z_order` | piece draw order (rest pose uses `z_order`) |

Fit = similarity transform (scale, rotation, translation) minimising truncated chamfer distance of
the piece's ink to the overview ink (τ = 4px, so parts hidden in the overview don't pull), seeded by
Procrustes on markers or by an axis-locked grid search.

## Rig output (rig.json)

Bones: `body_root → torso (pelvis) → chest → head → hair_tuft, ear_left/right`;
`chest → arm_<s>_upper → arm_<s>_forearm → hand_<s>`; `torso → leg_<s>_upper → leg_<s>_lower → foot_<s>`.
`skinned_parts.{body, head, arm_left, arm_right, leg_left, leg_right}` with `layers`
(`role: region | ink_weak | ink_strong`) and `ramps` (`{bone, at, dir, half, perp_half?, layers?}`).
`ik_chains` (bend direction auto-picked to reproduce the rest pose), `anchors`, `fidelity`.
FK track keys per bone: `dx, dy, rot (deg, + = clockwise on screen), sx, sy`.
