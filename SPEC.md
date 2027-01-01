# Lift Run Journey — Specification

Personal lifting + running + mobility log. Offline-first, invite-only, no integrations.

## Principles
- Works fully offline (installable PWA on Android). The phone always holds the full copy (IndexedDB); on Cloudflare it is also saved to the person's account.
- No Strava/Hevy sync. On Cloudflare training is saved to the account by itself (v5.5, see Cloudflare). On the old GitHub Pages address backup is a manual export file.
- English UI, dark theme, simple. No exercise "how to", no rest timer.
- Code is public; training data is never committed to the repo.

## Context (asked once per session, at start)
| Field | Options |
|---|---|
| Location | Home / Gym / Offshore |
| Sleep last night | ≤4, 5, 6, 7, 8+ h |

Work hours are not asked: Offshore always means a 12 h shift before training, Home/Gym means no work.
Offshore: sleep can still be recorded, but it is not used for targets (training on the rig always follows a shift, sleep comes after). Offshore targets follow previous offshore sessions and RIR. The screen says nothing about this (v5.4: the note under the sleep question is gone).
Performance is compared against sessions in the same location first.

## Exercises
Each exercise has:
- **Kind**: lift, core, mobility
- **Equipment**: dumbbell, machine, cable, smith machine, barbell, bodyweight → default weight step
  - Dumbbell / barbell: +1.5 kg (options 1.5 / 2 / 3)
  - Machine / cable: **5 kg** (gym stacks at Ashaba and offshore go up 5 kg). Set automatically, no option.
  - Smith machine: **10 kg** — smallest plate is 5 kg, one on each side. Log the plates only (not the bar), the same way every time.
- **Load entry**: per dumbbell, or total of 2 dumbbells (step doubles)
- **Unilateral**: separate Left / Right reps per set (same weight)
- **Muscle group**: legs, chest, back, shoulders, arms, core, full body
- **Rep range**: default 8–12
- **Mobility format**: reps, hold (sec), or distance (m); optional per side
- **Weight + distance or time** (v5.7, Farmers Walk): total kg of both hands, and **Distance | Time** in the open exercise. The last choice is remembered. Written "40 kg × 30 m" or "40 kg × 1:30" (typing 130 = 1:30, 40 = 40 s). No automatic target, no reps in tank, no drop sets. New best compares metres with metres and time with time only.
- **24 more exercises** (v5.7, `ADDED_V57`): barbell basics, more machines, dips, ab wheel and others. They can be picked, logged and chosen in Replace; the program does not choose them by itself. An assisted pull-up is logged as reps, because its weight is help, not load.
- Dumbbell Pullover counts for **chest** 1 and lats 0.5 (v5.7; EMG studies show the chest works harder). Add exercise names the main muscle ("Quads"), not the group.
- Weight is typed manually, never a dropdown.

## Lift session flow
1. **Check-in**: location, sleep.
2. **Plan**: pick 5–7 exercises and order them. The app shows a recommended weight × reps × sets for each, with the reasons. An exercise that was never logged gets no invented weight (v5.4), but a way to choose one, here and during the session: "First time: pick a weight you can lift 8–12 times." (the exercise's own range; without weight "aim for 8–12 clean reps"; holds, distances and mobility "just log what you do").
3. **Log**: enter actual weight and reps per set (Left/Right for unilateral). Optional "reps left in tank" (0/1/2/3+) on the last set. Drop sets are added to a set (with Left/Right reps for unilateral exercises) and count for volume, not for recommendations.
   **One exercise open at a time** (v5.0): the first unfinished one is open; every other exercise is one row (name, target). When all its sets are ticked, the next one opens below while the finished one stays open for reps in tank, note or a drop set. It folds to one row (its sets, then a tick; "New best" next to the tick when it was a record) at the first tick of another exercise. A half-done row shows "1 of 2". Tap a row to open it; one opened by hand never folds by itself. The set you tap stays under your finger when a card above folds.
   **Barbell at the top**: one plate per exercise on each side; every set done fills its plate. "N of M sets" is under it.
4. **Rest**: chosen per exercise, not measured — **1:00 / 1:30 / 2:00 / 3:00 / Custom** in the open exercise (Custom: "230" or "2:30" = 2:30, "3" = 3 min, "90" = 90 s). Every exercise starts at **2:00**; not changing it means 2:00. A changed rest is remembered for that exercise ("Same as last time"). Shown per exercise in the session ("Rest 2:00") and in the CSV export (`rest_sec`). Rest is not measured from the ✓ taps any more (that included the set itself and late taps); old measured rests are not shown.
5. **Finish**: summary of target vs actual ("N/M sets hit"). A set hits when it matches the target weight and reps, **or** when it is heavier and at least as strong by estimated 1RM (80 × 10 hits a 70 × 11 target). Lighter with more reps still needs the target weight. All sets hit = green; otherwise neutral grey, never red.

The active session is saved continuously, so closing the app does not lose it. Every change is first written down in `localStorage` (`lrj-held`) and taken away when the database has it; what is still there at the next start is saved then (v5.7; before, closing the app right after Finish could open the session again). A number typed just before leaving is saved too. If the phone refuses to save, the app says "Not saved yet". A session finished on one phone does not stand open on the other.

**Up, Down, Replace, Remove** (v5.7): the same four buttons everywhere. Tap an exercise on the program page or Plan; during a session they are behind the three dots, where tapping the name still opens its history. Replace opens a list with the same main muscle that fits the equipment and go-easy answers, the most done first ("Done 18 times"). How far it reaches: program page = until this 6-week cycle ends; Plan and session = this session only. In a session, sets already logged stay and the new exercise comes after them.

## Recommendation rules (lift only; core and mobility show last session only)
Baseline = most recent session of that exercise in the same location (else any location).
For unilateral exercises, the weaker side counts. Targets are **per set**: set 1 follows set 1 of the last session, set 2 follows set 2, and so on.

1. **Double progression**: all working sets ≥ top of rep range → add one weight step and reset to the bottom of the range.
   With big steps (machines/cables 5 kg, Smith 10 kg) every suggested weight is one the gym has: up = next multiple of the step above the last weight (35 → 40, 37.5 → 40), down = the multiple below (40 → 35), hold = the weight actually lifted last time.
2. **Reps in reserve (last set)**: 0 → repeat, no increase · 1–2 → +1 rep · 3+ → +2 reps, or add weight if already within 1 rep of the top. Missing a target simply becomes the new baseline.
   **Below the range** (v4.3) = a working set at the baseline weight under the bottom of the range, counted from reps only (reps in tank is optional; before v4.3 a missing value meant the weight never dropped). Below once → same weight, +1 rep on the short sets. **Below two sessions in a row** (same location) → drop one weight step. **Far below** (3+ reps short, e.g. 5 on 8–12) → drop after one session.
3. **Downtrend**: estimated 1RM down two sessions in a row (same location) → hold. Down three in a row → drop one step.
4. **Context**: sleep ≤5 h → −1 rep (Home/Gym only); Offshore (12 h shift) when the baseline session was not Offshore → −1 rep. Once there is enough history (≥6 sessions in each condition), the app replaces these fixed rules with your own measured drop in performance. Tired days block a weight increase unless the last session ended with 3+ reps in reserve.
5. **Order**: the exercise is planned 2+ positions later than usual → −1 rep.
6. **Running load**: a long run (≥15 km, or type Long/Race) or a **bike ride of 90 min or more** (v4.4) in the last 36 h → −1 rep for leg exercises. Both together still give −1. A swim changes nothing.
7. If adjustments push reps more than 2 below the range → drop one weight step instead. Not for big steps (5 kg or more): there the weight stays and only the target reps go down; the weight drops only by the below-the-range rule (rule 2) or after 3 sessions down in a row.

## Running
Manual entry (~30 s): type (Easy, Tempo, Interval, Long, Race, Treadmill), distance, duration, avg HR (optional), date, effort 1–10, location, sleep, notes. Pace is calculated.
**Log run (v4.0)**: the top of the page fills in while typing — distance as the big number, pace and time, and "N s/km faster than your last N <type> runs" only when faster (same rule as the run summary). Empty, it says "Type distance and time. Your pace shows up here." Effort is a 10-step bar that fills up to the chosen number, with a word (1 Very easy, 2–3 Easy, 4–5 Moderate, 6 Somewhat hard, 7–8 Hard, 9 Very hard, 10 All out). **Save** stays off and reads "Add distance and time" until both are filled. Date and time has its own full-width row so the whole date and time are visible on every phone (v4.1). In More, long values (a race name) end with "…"; photo size shows KB under 1 MB.
Duration can be typed on the number pad without ":" — read like a stopwatch: `4530` = 45:30, `003000` = 0:30:00, `13000` = 1:30:00, `45` = 45 min. The field shows the parsed h:mm:ss after leaving it.
After saving a **new** run, a blue summary shows the distance rolling up as the big number (with the run line from the logo drawing in), one positive line, then time, pace, avg HR and effort (when given); "N s/km faster than your last N <type> runs" only when faster; this week's km by day (today highlighted) with the month's total; the next race countdown if any (no old record shown). Done → Home; Back goes Home, not to the form:
- **Your longest run yet.** — farther than every other run (treadmill and races count).
- **Your fastest pace yet.** — fastest pace of all outdoor runs of 5 km or more (treadmill never counts for pace).
- **Your longest run this month.** — farther than every other run this month (treadmill counts; the first run of a month does not count).
- **Every step matters.** — any other run.
Editing an existing run returns to History as before.
Races: name, date, distance, target time, linked result → countdown on the run summary (not on Home).

## Bike and swim (v4.4, log only)
- **Where**: a new entry from the Run button starts with **Run · Bike · Swim** under the title (Run chosen; the run form is unchanged). A saved entry keeps its sport (no switch when editing).
- **Bike**: Indoor | Outdoor, time, distance in km (optional). The top shows km, avg km/h and time. **Swim**: Pool | Open water, time, distance in metres (optional); the top shows metres, pace per 100 m and time. Both: date & time, avg HR (optional), effort, location, notes. No sleep question, no photo. Switching sport keeps time, date, HR, effort, location and notes; the distance is cleared (km vs m).
- **Save** needs only the time ("Add time" until then). A new entry saves with a toast ("Bike ride saved" / "Swim saved") and goes Home; no summary screen, no records, no charts, no races.
- **Stored apart from runs** (`activities` store, database v3), so running km, records, pace charts, easy pace and races never include bike or swim.
- **Shown in**: Home Recent (distance, or time when there is none, with km/h or pace per 100 m) and the week plates on Home (minutes of cardio go down in blue, bike and swim included). **Not** in This week's numbers (no bike/swim count; "km run" stays running only). History: the same blue rows as runs; the filter is All | Sessions | **Cardio** (runs, bike and swim); the month line adds "1 bike · 1 swim". Overview: a **Bike and swim** list (rides, swims, time) under Running, only when there are any; *Where you trained* counts them. Edit and delete from History.
- Program: "Cardio per week" is filled from runs, bike rides and swims ("From your logged cardio").

## After Finish
Right after Finish (redesigned in v5.0): the barbell of the session loads plate by plate — one plate per exercise, record plates bright — then one short positive line and three numbers that roll up: sets, exercises, minutes. The line is chosen from the session, always positive:
- **Lat Pulldown, up 5 kg.** — one personal best: the line names it. Two or more: **3 personal bests.**
- **You nailed it.** — every planned target was hit.
- **Done. Every session counts.** — any other day (a miss is never mentioned).
- **Deload done. Lighter on purpose.** — a deload session.
Below: the personal bests, the muscle map, an optional photo and "See session". The sets themselves are not repeated here. **Done** is always in reach at the bottom and goes Home. The line shows only once; opening the session later from History shows the normal session page.

## Personal best
A set is a personal best when it is heavier than any earlier main set of that exercise, or has more reps at the same weight (weaker side for left/right; drop sets not counted). A first-ever exercise has no record to beat, so it is not a personal best.
- **During the session** (v5.0): when a ticked set is a personal best, **New best** opens right under that set: the number rolls from the old record to the new one, the plates of a small barbell slide in, and "Was 52.5 kg, 14 Nov" is under it with the gain. The newest one is large; earlier ones in the same exercise become one quiet line ("New best +1 rep"). No pop-up message.
- **After Finish** and on the saved session page: every record with the gain, the new set and the old one ("was 52.5 kg × 10 · 14 Nov").

## Mobility and core
Logged inside any session. Formats: reps / hold / distance, optional per side. No progression recommendation.

## Photo (optional)
One photo per session or run, as a small extra — the workout stays the main thing.
- No photo: two small buttons under the workout, **Take photo** (opens the camera) and **Gallery** (v5.7). No empty space.
- With a photo: a rounded square photo, centred, with no text next to it. Tap it for full screen with **Take photo**, **Gallery** and **Remove** (Remove asks first). Back closes it.
- Also on the run summary (above Done) and on a saved run's page. History shows a small grey camera icon on rows with a photo; no thumbnails.
- Photos are shrunk on the phone (longest side 1080 px, JPEG, about 100–150 KB) and stored on the phone only.
- Session and run pages: **Edit sets** as a wide button, **Delete session** / **Delete run** as small red text at the very bottom, apart from the photo.

## Body weight
Optional log at any time.

## Exercise panel (tap any exercise name: plan, session, summary)
Two tabs; **Records** opens first.
- **Records** (no chart): weighted lifts show the heaviest weight lifted for **at least** N reps (so more reps never shows a heavier weight), rows 1 up to the most reps done (max 20), with the date. Left/right exercises have **Right** and **Left** columns. Reps-only exercises show the most reps in one set, holds the longest hold, distances the farthest. Main sets only (drop sets not counted); imported Hevy sessions count. No colours.
- **History**: est. 1RM chart and the last 10 sessions with location.

## Splash screen
When the app starts, Android shows its own splash: sometimes the Chrome logo first, then the app icon on the dark background, without text. For a web app on Android 12+ this screen can only hold the icon and background colour, so it cannot be changed from the app. A custom splash (logo + LIFT RUN JOURNEY, no Chrome logo) comes with the native app (ROADMAP phase 2). Home is drawn at once; its plates only grow in.

## Exercise library
Starter list plus common cable, machine, dumbbell and bodyweight exercises, and 10 Smith machine exercises (v2.13: Bench Press, Incline Bench Press, Shoulder Press, Squat, Split Squat, Romanian Deadlift, Hip Thrust, Calf Raise, Bent Over Row, Shrug) (v2.4, e.g. Seated Cable Row, Face Pull, Leg Extension, Arnold Press, Hip Thrust, Chin Up, Tibialis Raise), and 19 exercises the training program can choose (v3.0, e.g. Lat Pulldown (Cable), Triceps Pushdown, Rear Delt Reverse Fly, Goblet Squat, Standing Calf Raise (Dumbbell)), each with a muscle-map entry, and **Knee Drive (Band)** (v4.4: mobility, reps per side, a running drill). Missing ones are added on start; existing ones are never duplicated. An exercise the owner typed under a known alias is renamed to the standard name on start, keeping its sets ("row cable" → Seated Cable Row).

## Exercise picker
**Recent** (5 most recently used) on top, clearly labelled. Everything else A–Z, grouped Lifts / Core / Mobility. Searching shows A–Z only.
Search is forgiving:
- Short forms: **RDL** (Romanian Deadlift), **DB** (dumbbell), **BB** (barbell).
- Muscle names: "chest" also finds Bench Press; "hamstring curl" finds Lying and Seated Leg Curl.
- Small typos: "bencg press" → Bench Press (1 typo from 4 letters, 2 from 8; short words like "row" must be exact).
- When nothing matches by name, a **Did you mean** list shows up to 5 closest exercises (with the muscle that matched). "+ Create" stays below it with a note that a typo would make a separate history.

## Muscle map
Labelled body figure (Front | Back), one green scale from dark to bright with clearly separated steps. Labels show muscle names only (no numbers), dim when not trained; the legend below explains the shades in sets.
- **The figure** (redrawn in v5.0): a calm silhouette without a face, with real muscle shapes and thin dark gaps between them. Shapes adapted from `react-native-body-highlighter` (MIT, licence in `js/BODY-LICENSE.txt`), stored in `js/muscles.js`; nothing loads from the internet. Only the left half is stored; the right half is its mirror.
- It opens on the side trained most (forearms, traps and calves show on both sides, so they do not count); the side you choose wins while you stay on the page.
- Shown after finishing a session ("Muscles worked") and weekly in Progress (this week / last week).
- Counted in **working sets**. Primary muscle = 1 set, major helper = ½, minor helper = ¼. Core/abs is counted.
- Mobility moves that work a muscle count fully, like any set (high reps close to failure are a real stimulus): Glute Bridge / Single Leg Glute Bridge (glutes 1, hamstrings ½), Clamshell, Fire Hydrants, Lateral Band Walks (glutes 1), Wall Sit (quads 1, glutes ¼), Plank (abs 1, obliques ½), Side Plank (obliques 1, abs ½), Copenhagen Plank (adductors 1, obliques ½), Bird Dog (lower back ½, glutes ½), Knee Raise with Bend (abs ½). Holds count a set when seconds were logged. Running drills (High Knees, A/B Skip, Toe Tap, Knee Drive (Band)) and stretches are not counted.
- The exercise → muscle table lives in `js/muscles.js` (`MUSCLE_MAP`). Unknown exercises fall back to their muscle group.
- **Rows train the upper back first** (v3.0): every row = upper back 1, lats ½ (biceps ½, rear delts ¼). Pulldowns and pull-ups stay lats 1. Overview groups do not change (rows are still Back).

## Progress tab
Three tabs so charts never mix: **Lifting | Running | Overview**.
- **Lifting**, in two titled sections:
  - **Exercise progress** (top, used most): one exercise chosen from a searchable A–Z list. The best number is large, with how much it went up since the first session (or "Last time …" when it did not). **Weight** (opens first) = the heaviest weight actually lifted in each session, and **Est. 1RM**. Points are mint; a white ring = a new best on that day. The place is written with the point, without a colour. Tap the chart to see the nearest point's date and weight × reps (phones have no hover). Below the chart, **Last 5 sessions** with weight × reps per set ("47.5 kg × 10, 10 · 45 kg × 11"; left/right as "R10/L9"), location and set count; tap a row to open the session. **Right vs left** chart for unilateral exercises, with one plain sentence.
  - **Weekly overview** (all exercises): muscle map (this week / last week), working sets per week for 12 weeks (tap a week to read it; dashed line = average of the weeks before).
- **Running** (in running blue): this week's km as the big number next to your usual week, km per week for 12 weeks (tap a week), and pace: dots are single runs, the line is the average. The pace axis is inverted (faster = higher, marked "faster ↑"). Pace has three centred buttons, **Outdoor** (opens first) | Treadmill | All, because treadmill pace is not comparable with outdoor pace. Run type is shown by the point's shape, not colour: filled = outdoor, hollow = treadmill, white ring = race.

Chart axes always use whole numbers with round steps (13, 14 … 18 kg; 0, 10, 20 km; pace in round steps such as 7:00, 7:10, 7:20), so 17.5 kg sits between 17 and 18.

- **Overview**: **1 month** (last 30 days, today included) or **3 months** (last 90 days), each compared with the same number of days just before ("30 Oct – 28 Nov vs 30 Sep – 29 Oct").
  - **New here** (v5.4): no comparison until the period before is fully covered by the person's own training, 60 days (1 month) or 180 days (3 months) after the first thing logged. Until then: only this period's numbers, line and bars, and "Your first comparison is on 12 Feb". Otherwise the same training every week would look like a big rise.
  - **One big number and one chart**: Sets, Sessions, Time or Km — tap one of the four. The chart adds up day by day: colour = this period, grey = the period before; the end of the line is the big number. The sentence says it in words ("12 more than the 30 days before").
  - *Muscle groups*: Legs, Back, Chest, Shoulders, Arms, Core — each set counts once, for the group of the exercise's main muscle, counted like the muscle map (core and mobility included; running drills and stretches not). Dot = now, thin mark = before, and the bar between them is the change.
  - *Where you trained*: the same kind of line for Home, Gym and Offshore; every session, run, ride and swim with a location counts once. The heading is a short label ("Mostly Offshore" when one place has 60% or more, "Offshore and Home" otherwise, "All Gym" when only one).
  - *Running*: runs, km, easy pace = total easy time ÷ total easy km (other run types left out).
  - Sessions = done sessions (an active session does not count); sets = working sets of lifts (same as Home); time from start to end (sessions without an end are skipped).
  - Changes: up in green (blue for running), down in neutral grey, never red. No radar chart, no total kg.

Body weight lives in **More → Body weight**: chart, quick add, and the list of entries.

## Navigation (Back button)
Behaves like a normal Android app:
- Back on **Home** leaves the app.
- Back on a tab (History, Progress, More) returns to Home.
- Back on a detail page returns to its parent (session → History, Exercises → More).
- Back closes an open sheet (exercise picker, exercise history) before leaving the page.
- After Finish or saving a new run, Back does not return to the finished screen.
- There is no "Close app" button (not an Android convention).
- Home and tabs opened from the bottom menu start at the top. A page reached with Back (e.g. the History list after opening a session) returns to where it was.

## Training program (optional, v3.0)
A suggestion, never an obligation: without a program everything works as before; with one, every session can still be changed.
- **Start**: More → Training program, or the "Want a training program?" card on Plan (× hides it for good). 7 questions: goal (Build muscle / Get stronger / Lose fat), experience, days per week (2–6) and split, time per session (45/60/75/90), **up to 2 priority muscles**, equipment (+ "Which machines?", including **Multi press (chest + shoulder)** since v4.4: it gives both Chest Press and Seated Shoulder Press (Machine); a machine exercise is out only when every machine that offers it is unticked), cardio per week (filled from logged runs, bike rides and swims), and optional "go easy on" (knees, lower back, shoulders, wrists — not medical advice).
- **Split**: chosen from a check of every combination of answers. Full body for 2–5 days, Upper / Lower for 6 (Push / Pull / Legs and others can be picked; they favour priorities less often).
- **Size**: exercises per session start at 45/60/75/90 min = 5/7/8/10 with 2 sets (4/6/7/8 with 3). Sets per exercise follow the user's habit (median working sets in the last 6 sessions; new users 2).
- **How it is built** (`js/program.js`, checked against every combination of answers; 0 rule violations):
  1. One direct exercise for each of 13 muscles (quads, hamstrings, glutes, calves, chest, front/side/rear delts, lats, upper back, biceps, triceps, core). Too few exercises in a week: calves → core → rear delts → glutes → overhead press → lateral raise are left out, each with a plain note. **Biceps and triceps are never left out.**
  2. Priorities first: extra exercises alternate between the 2 priorities and inside them (Back = lats ↔ upper back; Shoulders = side ↔ rear delts, never a front raise; Arms = biceps ↔ triceps, overhead extension first).
  3. Big muscles that are not a priority (chest, quads, hamstrings, glutes, lats, upper back) aim for 4 sets a week: when the week is tight they **take turns cycle by cycle** (v4.3; before: week by week); with room, all do. No note. Each muscle's list of options also **starts one further along each cycle** (v4.4), so a muscle with one exercise a week (front delts, hamstrings…) does not always get its first option: machine one cycle, dumbbell the next.
  4. Then other muscles, then priorities to their upper amount. Max 20 sets per muscle a week. Running 3+ times a week: legs get no extra exercises.
  5. Per session: small muscles 1 exercise (2 for a priority, different movements); never the same movement twice (except lateral raise cable + dumbbell for a Shoulders priority). Order: priority compounds → compounds → priority isolation → isolation → core/calves. Each program day is numbered **Program #1, #2…** (not "Day", which read like a calendar day); its name = groups of the first two main lifts ("Program #2 · Back & Hamstrings").
  6. Priorities need at least 16 exercises a week; below that they are turned off with the reason.
  7. **Back keeps up with chest** (v4.2): direct back exercises a week (lats + upper back) ≥ chest exercises (one fewer when Chest is a priority and Back is not). Back exercises are placed before the priorities fill the week, as many as needed (up to 6). Lats go in **2 sessions a week** when the split has 2 days that may hold them; with a pull-up bar the 2nd is Pull Up. When a week is too tight (mostly 2 days, or 45 min Upper / Lower) a plain note says so ("Back: no room…" / "Lats: one session a week only; rows train them too.").
- **Reps** come from each exercise's own range (More → Exercises; default 8–12), the same numbers the weight recommendation uses. **Get stronger**: the 2 main lifts get 3–6 reps; their own ranges come back when the program stops or the goal changes. **Small isolation** (side and rear delts, calves, core) aims for **12–20 reps** while in the program (v4.2), only when the range is still the default 8–12; a range the user changed is never touched, and the old range comes back on Stop or Change answers.
- **Program page**: priority chips (no set totals), "Updated this week" with Undo, Program #1/#2/#3 selector (the next one has a dot; with more than 3 just #1…#6), one row per exercise (muscle with a grey "· priority", sets, reps); **tap a row → Up, Down, Replace, Remove** (v5.7, see Lift session flow). The change holds until the cycle ends. Replaced exercises are listed in Change answers under "Not in your program"; × brings one back. Why this program, Change answers, red Stop program.
- **Plan**: filled with today's day (next in order), still editable as before. One line "Program #2 · Back & Hamstrings ›" opens Choose program (any program day, or **Free session**, which does not move the program on). Under it a small link **"Free session instead"** (v4.5) does the same in one tap; when Free session is chosen it reads "Back to Program #N". **Home shows nothing of the program** (Lift: "Start a session"). **Finishing moves the program on only when at least half of that day's exercises (rounded up: 4 of 7) have logged sets** (v4.5): 1–3 changed or left out still count; counted against the day's own list, so exercises removed on Plan before Start count as not done. Otherwise (e.g. the day's exercises removed and mobility done instead) the session is saved as a free session and the toast says "Session saved · Program #N is still next".
- **Adapts to the trend** (at most once a week, with Undo): the session stores what was planned. If 3 of the last 4 program sessions did not finish the list → one exercise fewer; if all 4 finished within the chosen time → one more (3–10, never under 8 a week). Sets habit is re-read only when a new cycle starts (v4.3). The weekly ±1 exercise changes only the end of each session (v4.3): one fewer drops the last exercise (never the only biceps or triceps of the week); one more adds an exercise at its place in the order; every other exercise stays. Undo puts the list back. **Skipped twice** (v5.7): every exercise left out of the last 2 sessions that planned it gets one quiet line on the program page and Plan, "Skipped last 2 times" with a green Replace (this one always changes the program until the cycle ends, and an open plan keeps its other changes). Its sets and reps stay visible. The line goes away once the exercise is done, also outside the program. There is no question box.
- **Equipment changes** (v4.4): **Change answers keeps the timeline** — same start date (week X of 6, deload), same next program day, same sets per exercise; earlier automatic changes stay listed but can no longer be undone. The list for the current cycle is rebuilt with the new answers. Equipment **just added** (a type, or a machine ticked again) is used at once: each muscle's first exercise of the week takes an option with it when there is one (a leg curl machine replaces the RDL, even though it is an isolation move); later exercises keep the usual mix, so dumbbells still show up when a muscle has 2+ exercises. With short sessions (one exercise per muscle) the whole list can move to the new equipment for that cycle; the next cycle rotates again. Equipment removed: exercises that need it are left out. The toast says "Program updated · week X of 6 continues". Only Stop program + a new program starts again at week 1.
- **Cycle lock** (v4.3): a cycle is 6 weeks (5 training weeks + the deload week). The exercise list is built at the start of a cycle and **locked** (`program.lock` in meta), so every exercise keeps its progress history. It is rebuilt only when a new cycle starts or by Change answers; app updates with new rules take effect from the next cycle. Replace changes only that exercise (same place, the one the person picks; v5.7), Up and Down keep the order the person chose. The program page and Plan show "week X of 6" (no cycle number, which read as confusing).
- **Deload**: every 6th week, same exercises with half the sets (rounded up). Deload sessions never feed targets, personal bests or verdicts; the line after Finish says "Deload done. Lighter on purpose."
- **Data**: the program lives in `meta` (`program`), so it is part of every backup and restore. No network calls.
- **Program changed on another phone** (v5.6): the plan being built stays on its own phone (`draft`), the program does not. When the program changes or moves on elsewhere, a waiting plan is dropped and the next Start opens today's day; a plan that points to a program day that no longer exists gets today's day.

## Versions
Shown at the bottom of More. v2.0 = first full release after the initial build (v1–v9). Small updates: v2.1, v2.2…; a big redesign bumps the major (v3.0 program, v4.0 design, v5.0 design).

## Tests
`node tests/run.mjs` before every pull request (see `tests/README.md`). Fake data only.

## Parked ideas
- **Exercise demos** (animated how-to per exercise): prototype and decisions in `design/exercise-demos/` (not loaded by the app).

## Known issues (watching)
- iPhone (iOS 26.5, home-screen app): once, the bottom menu moved down while scrolling and its labels were partly hidden. It could not be repeated (not after reopening, not after using the keyboard), so nothing was changed. If it comes back, note what was done just before.

Tested on iPhone 13 (iOS 26.5): install to home screen, restore, typing kg/reps (no zoom, comma decimals), panels with Close, Log a run, Progress, Share backup, offline.

## Data
- **Photos are inside the same backup** (no separate photo backup). More shows "Includes N photos · X MB" under Share backup when there are photos. Restoring replaces photos too.
- **Share backup**: one tap opens the Android share sheet (Gmail, Drive, WhatsApp) so the file leaves the phone. The shared file ends in `.txt` (Android only shares certain file types; the content is the same JSON). Falls back to saving in Downloads where sharing is not available. Restore accepts `.json` and `.txt`. **Save to phone** keeps the plain download.
- **Restore** first shows what is in the file (date, sessions, runs, bike/swim when there are any, body weight, photos) next to what is on the phone, in a styled dialog, then asks before replacing everything ("Replace all data").
- Export for Excel: CSV (two files: sets, runs; a third, bike/swim, when there are any).
- Backup reminder (GitHub Pages): a small dot on the **More** tab after 7 days without a backup. No warning text on the home screen.
- Import: JSON backup (restore), Hevy CSV.

### Hevy CSV import
- Location: dates within the offshore periods you enter → Offshore. Otherwise sessions with machine/cable exercises → Gym, the rest → Home.
- Treadmill rows are not imported. They only help decide the location.
- "Running" rows → runs (editable afterwards, e.g. race date).
- "Cycling" (or "Spinning") rows → bike, "Swimming" rows → swim (distance in metres), not lift entries (v4.4; the exact Hevy names are not verified).
- "Stretching" rows → mobility with duration.
- Notes "Kiri beda N" → Left = Right − N for unilateral exercises. All other notes are kept as text.
- Weights are imported exactly as recorded (some exercises are a total of 2 dumbbells).

## Colours
One meaning per colour, taken from the logo:
- **Mint** (#5fd0a6, the barbell) = lifting, and the app's general accent. The lightest mint (#d3f7e8) = a record.
- **Blue** (#6ea8fe, the run line) = cardio: Run on Home, races, Log cardio, Progress → Running.
- **White** = now, **grey** = before or not trained.
- **Locations have no colour** (since v5.0; they were purple, amber and terracotta in charts). The place is always written.
- **Red** (#f07167) only for deleting — never to judge a workout. **Amber** only for a backup that is due.
Keep it to these; no new colours for other features.

## Home screen
- **Top row**: the logo with the name, greeting and date next to it ("Good evening · Friday 18 Dec").
- **This week**: working sets as the one big number. Under it seven **plates**, Monday to Sunday: mint goes up with the sets of that day, blue goes down with the minutes of cardio (run, bike, swim). Tap a day to read it ("Tuesday · 14 sets · 35 min cardio"). Then "N sessions · X.X km run" (running only). No bike or swim count here (v4.4).
- After Finish, the big number counts up from the old total to the new one, once: it waits a moment, takes about 1.5 s and is mint while it counts (v5.1; it was over in about a second and easy to miss). A week that starts at 0 counts from a visible 0. It still happens when Android closed the app between Finish and Home (kept in `localStorage`, not in the backup).
- Resume row when a session is in progress. No race countdown on Home (kept clean); it shows on the run summary and in More → Races.
- **Lift** ("Start a session") and **Run** ("Log a run") side by side, then the **daily line** (Sundays always "No human is limited. — Eliud Kipchoge").
- **Recent**: at most 5 rows — day on the left, title (see History), place, and the main number on the right. "See all" → History.
- Tone: positive. No warnings or negative messages on the home screen.

## Design v5.0
**The logo is the chart.** The barbell plates and the run line of the logo are the drawing language of the whole app: plates for sets and weeks, the line for progress. One big number per screen; space and thin lines instead of boxes.
- **Font**: Inter Tight upright, self-hosted in `fonts/` (SIL Open Font License in `fonts/OFL.txt`), so the CSP stays `default-src 'self'` and nothing loads from the internet. No italics, no small capitals.
- **Surfaces**: background #0a0c0e, text #f3f6f6, muted #98a3a9. The logo is drawn in the page (no picture file).
- **History**: grouped by month with the totals, one small plate per day, then the rows. Three months first; **Show earlier** brings the rest. A session is named after its program day, or after the one or two muscle groups with the most sets ("Back & Chest"); the location is in grey.
- **More**: the backup state first ("Backed up N days ago", or amber "Backup is N days old" / "Not backed up yet"; Share backup, Save to phone; "Your data lives only on this phone."), then **Your training** and **Data**.
- **Dialogs**: every confirm/alert is a styled dialog (title, short text, Cancel + action; delete actions in red). Back, Escape or a tap outside cancels.
- **Motion** (CSS only): something moves only when it tells you something — a plate fills, a record rolls from old to new, the bar loads after Finish. Lists and charts draw once when a page opens, not again when you go Back. Off when the phone asks for reduced motion; the numbers then simply stand there.
- **One layer at the bottom** (v5.1): pages with one job and one button (Plan, a new cardio entry, the page after Finish, the run summary) have no tab bar; the button takes its place and the page fades out above it. ×, Back and the button lead out. The session itself keeps the tab bar.
- **Numbers**: equal-width digits only where numbers stand in columns (sets, tables, lists); big numbers use natural widths, so a 1 leaves no gap. Text is never smaller than 12 px, always a whole size.
- Distances in summaries use one decimal ("9.0 km"); the big distance of a run uses two.

## Updates and data use
- Service worker is cache-first: opening the app uses no data except the browser's ~1 KB check of `sw.js`.
- The full app (~180 KB with the font) downloads again only when `VERSION` in `sw.js` changes.
- A new version reloads the app automatically, except while a session or run is being logged.
- The browser checks for a new version when the app is opened from scratch. To check any time: **More → Check for updates** ("Updating…", "You're on the latest version", "No internet", or "Could not check for updates").
- Pull-to-refresh is disabled, so pulling the screen down never reloads the app like a web page.
- Text on screen cannot be selected (fields you type in can), so tapping or pressing text never opens Chrome's Touch to Search or the iPhone copy menu.
- Every release: bump `VERSION` in `sw.js` and `APP_VERSION` in `js/app.js` (shown at the bottom of More).

## Cloudflare (the address of the app)
Goal: like any normal app. Sign in, and it opens; everything is saved to the account without manual backups. Google sign-in; the owner of the Cloudflare account can technically read stored data, as with Hevy. (Dropped: Cloudflare Access, which asks for a card or ends every login after 7 days; invitation codes; a separate backup password.)
1. **Login (v5.3)**: done.
2. **Automatic saving (v5.5)**: every record goes to the account by itself; a new phone gets everything back. The Cloudflare address is the one address of the app. The owner moves once: Share backup in the old app, sign in on the new address, Restore, compare the counts. Only after that is the GitHub Pages address closed; until then it stays as it was, because the owner's training is there.
3. **Others**: family on the free address; outsiders only after an own domain, "delete my account" and **sign-in with any email address** (a 6-digit code by email, no password, next to Google; sending the code needs the own domain). The same email address = the same account, whichever way they sign in.

**What people see**
- Login page: logo, "Every set. Every kilometer." (rolls once and stops, one color), Continue with Google, "Invite only · Privacy". It appears only when nobody has signed in on this phone, or after Sign out.
- Signed in once, the app opens without internet. A login lasts 6 months from its last use. If it ends, or the person is removed, the app stays open with all its data and More shows "Login ended" with "Sign in again".
- More → Account: who is signed in, Privacy, Sign out. **People only for the owner**: add, remove, send the link. No email is sent by the app.
- One phone, one person: a phone with training on it refuses another account.
- **Saving**: More shows "Everything is saved", or "3 waiting" without internet. Only a state, no explanations. Amber and a dot on More only when something could not be saved for 7 days (this replaces the backup reminder on Cloudflare). "Save a copy" (the same backup file) and Restore stay under Data. Restore replaces the training in the account.
- **New phone**: "Welcome back", the number of sessions and runs, a bar. If the phone and the account both have training, the person chooses which one to keep; the other is downloaded first.
- **People** also shows the owner when each person last used the app and their sessions and runs this month. Never what is in them. Removing a person deletes their training after 30 days; invited again before that, it is still there.
- Sign out waits until everything is saved.
- **A page that fails says so** (v5.6): "This page did not open" with the error in small type and the tab bar. The screen never stays on the page before, where every tap and Back seem dead.
- **Sets without reps** (v5.6.1): a set ticked with nothing typed stays in the session, but gives no target. The target comes from the last session with real reps, and an exercise without any is a first time.
- **Keep words off the screen**: show the state, do not explain how the app works (owner, v5.5).
- Privacy page: short and calm. It must stay true to what is built. It says that the owner sees usage and is technically able to open the data, and that everything is gone within 40 days (30 days, plus the 7-day history of the database).

**How it is built**: `wrangler.jsonc` (settings), `cloud/build.mjs` (copies only the app's files to `dist/` and marks `<html data-cloud>`, which switches the login on), `cloud/worker.js` (`api/login`, `api/callback`, `api/me`, `api/logout`, `api/people`, `api/sync`; once a day it deletes the training of people removed more than 30 days ago), `js/cloud.js` (the app's side), a D1 database (`invites`, `users`, `devices`, `store`, `records`). The service worker never answers `api/` or `/cdn-cgi/` (Cloudflare's own pages). Set-up steps: `cloud/README.md`.

**How saving works** (`js/db.js`, `js/sync.js`, `api/sync`; tables `store` and `records`)
- The phone keeps the full copy and never waits for the internet. Every change leaves a note in `outbox` in the same transaction, so nothing is forgotten. Notes are sent about 3 seconds after a change, on opening, when the app leaves the screen and when the internet returns.
- First read what is new, then send. The later change of the same record wins. A deleted record stays as an empty row, so other phones hear of it. A save is all or nothing; sending it twice changes nothing.
- Not sent: the unfinished plan (`draft`) and `lastBackup`.
- The account always comes from the login key. The phone also names the account it belongs to; if they differ, the server refuses both reading and saving.
- What comes in is checked like a backup (`fits`); a damaged record is left out.
- Limits: 1.9 MB per save, 40,000 records and 60 MB per person.

**Rules of the login**
- Google by page redirect only (state, nonce, PKCE); never a Google script. Only the email address is asked for.
- The first Google account that uses an invitation keeps it. Gmail dots and "+…" are ignored when matching.
- The owner is the address in the secret `OWNER_EMAIL`. The server checks this on every request; hiding People in the app is only tidiness.
- The login key is a `__Host-` cookie scripts cannot read; the database keeps only its hash. The invitation is checked on every request, so removing someone works at once. Changes are accepted only from the app's own address.
- Limits: 50 people, 10 phones per person. If the free daily limit is used up, signing in waits until 07:00 WIB; the app itself keeps working.
- Known gap: on iPhone, a login from the home screen may finish in another window. The app looks again when it returns to the front; if that is not enough, v5.3.x adds a confirm-the-number step.

## Security
- Content-Security-Policy in `index.html`: the app loads only its own files and cannot connect to other hosts. The only requests the app makes itself are to `api/` on its own address, and only on Cloudflare: who is signed in, sign out, the person's own training, and the owner's People list. On GitHub Pages it makes none.
- `main` is protected by the `protect-main` ruleset (no deletion, no force push, pull request required).
- A backup is checked before it is offered (`checkBackup`): ids, dates, numbers and photos must be what they claim to be. A file that fails is refused and nothing changes. Restore replaces everything in one step; if any part fails, all old data stays (v5.2; before, a damaged file could erase data).
- Everything that comes from stored data goes through `esc()` before it is drawn, ids and numbers too. The tests put HTML in every field and open every page.
- On Cloudflare the same Content-Security-Policy is also sent as a header, with `frame-ancestors 'none'` and a few more (`dist/_headers`, written by `cloud/build.mjs`).
- The app has no packages. The one tool that puts it on Cloudflare (`wrangler`) is locked to one version with fingerprints in `package-lock.json`, and install scripts are off (`.npmrc`). Choose a version that has been out for about two weeks; update it on purpose, never automatically.
- Owner account uses 2FA. Changes reach the phone only after the owner merges a pull request.

## Tech
Vanilla JS (ES modules), no build step, IndexedDB, service worker for offline use, hand-written SVG charts. Hosted on GitHub Pages from `main`, and on Cloudflare from the same branch while the move is tested.
