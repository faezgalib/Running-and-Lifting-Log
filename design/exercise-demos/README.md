# Exercise demos — prototype (parked, not in the app)

Short animated demos of how to do an exercise, for the exercise panel. Built and reviewed as mockups; the owner decided to keep them for later. Nothing here is loaded by the app or cached by the service worker.

## What is here
| Folder | What | Exercises |
|---|---|---|
| `pilot/` | **Best version.** Tapered limbs with soft light, hands and shoes, translucent target muscles, hex dumbbells, bench, floor shadow, 5 keyframes with real tempo (2 s down, pause, 1 s up), phase cues, elbow-angle arc, camera chosen by score, second view | Bench Press (Dumbbell), Romanian Deadlift (Dumbbell) |
| `demo3d/` | First 3D version, two poses per exercise | RDL, Seated Cable Row, Lateral Raise, Lat Pulldown, Bench Press |
| `demo2d/` | First 2D version (side/front only). Shows why 2D is not enough: bench press elbows move out of the drawing plane | RDL, Seated Cable Row, Lateral Raise, Lat Pulldown |

`pilot-stills.png` and `pilot-panel.png` show the pilot without running anything.

## How it works
- **SVG only, no libraries**, offline. The app's strict CSP would not change.
- **Skeleton with fixed bone lengths** (Drillis & Contini proportions). Hands and feet are placed on targets with two-bone IK, so a limb can never stretch; arcs (lateral raise) use joint angles. Shoulder blades can move.
- **Technique targets drive the poses**: e.g. the bench bottom is computed from "elbows 57° from the body, forearm vertical, elbow 5 below the bench top".
- **Checks on every frame** (pilot: 25/25 over 228 frames per exercise): bone lengths, reachable targets, knees/elbows 0–150° and never backwards, left/right mirror, smooth motion, plus each exercise's checklist (RDL: hips back first, knees 15–30°, dumbbells over the feet, balanced; bench: flare 45–70°, forearms vertical, nothing through the bench, press ends slightly inward).

## Rebuild
Needs Node and Playwright (Chromium). From this folder:
```
node pilot/build.mjs      # pilot.webm, pilot-stills.png, pilot-vs-current.png, pilot-panel.png (in pilot/)
node demo3d/render3d.mjs  # demos3d.webm, stills3d.png, panel3d-bench.png
node demo2d/render.mjs    # demos.webm, stills.png, panel-rdl.png
```
Generated files are git-ignored.

## Honest limits
- Mannequin style: no real chest/shoulder/back anatomy, no fingers or face. It is a clean diagram, not a filmed coach.
- RDL: the camera score picks a view from behind (to show the hamstrings); a plain side view shows the hip hinge more clearly — tune the score or default to side.
- Small labels (angle arc) are hard to read at phone size.

## If it goes into the app later
- About 70 exercises, 3–5 keyframes each, with their own checks and camera: roughly 20–30 min per exercise including review. Start with the exercises the training program uses.
- About 20 KB rig + renderer and ~1.5 KB per exercise (≈120 KB total). Render live at 30 fps only while visible; "reduce motion" shows 3 still frames.
- Shown at the top of the exercise panel with 1–2 cues; a Side/Top (or Front) toggle.
