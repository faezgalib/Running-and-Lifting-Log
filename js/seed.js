// Exercise library defaults and name-based classification.
import { uid } from './util.js';

// format: wr = weight + reps, r = reps only, hold = seconds, dist = metres,
//         carry = weight + distance or time (each entry uses one of the two; the last choice is kept in ex.by: 'm' | 'sec')
// kind:   lift (gets recommendations), core, mobility (show last session only)

const MOBILITY = {
  'Toe Tap': { format: 'r', perSide: true },
  'Hip Flexor Stretch': { format: 'hold', perSide: true },
  'Clamshell': { format: 'r', perSide: true },
  'Lateral Band Walks': { format: 'r', perSide: true },
  'A Skip': { format: 'dist' },
  'B Skip': { format: 'dist' },
  'Knee Raise with Bend': { format: 'r', perSide: true },
  'Single Leg Glute Bridge': { format: 'r', perSide: true },
  'Plank': { format: 'hold' },
  'Side Plank': { format: 'hold', perSide: true },
  'Copenhagen Plank': { format: 'hold', perSide: true },
  'Stretching': { format: 'hold' },
  'Fire Hydrants': { format: 'r', perSide: true },
  'High Knees': { format: 'r' },
  'Glute Bridge': { format: 'r' },
  'Wall Sit': { format: 'hold' },
  'Bird Dog': { format: 'r', perSide: true },
  'Knee Drive (Band)': { format: 'r', perSide: true },
};

const CORE = {
  'Lying Leg Raise': { format: 'r' },
  'Crunch': { format: 'r' },
  'Crunch (Weighted)': { format: 'wr' },
  'Flutter Kicks': { format: 'r' },
  'Elbow to Knee': { format: 'r' },
  'Bicycle Crunch': { format: 'r' },
  'Russian Twist (Bodyweight)': { format: 'r' },
  'Russian Twist (Weighted)': { format: 'wr' },
  'Hanging Leg Raise': { format: 'r' },
  'Dead Bug': { format: 'r' },
  'Mountain Climber': { format: 'r' },
  'Cable Woodchopper': { format: 'wr', perSide: true, equipment: 'cable' },
  'Ab Wheel Rollout': { format: 'r' },
  'Cable Crunch': { format: 'wr', equipment: 'cable' },
  'Pallof Press': { format: 'wr', perSide: true, equipment: 'cable' },
};

const UNILATERAL = [
  'Concentration Curl', 'Reverse Grip Concentration Curl', 'Single Arm Tricep Extension (Dumbbell)',
  'Single Leg Standing Calf Raise', 'Single Leg Standing Calf Raise (Dumbbell)', 'Bulgarian Split Squat',
  'Bulgarian Split Squat (Dumbbell)', 'Lunge (Dumbbell)', 'Reverse Lunge (Dumbbell)', 'Step Up',
  'Dumbbell Row', 'Bicep Curl (Dumbbell)', 'Shoulder Press (Dumbbell)', 'Lateral Raise (Cable)',
  'Single Arm Cable Row', 'Cable Glute Kickback', 'Single Leg Romanian Deadlift (Dumbbell)', 'Lateral Lunge (Dumbbell)', 'Step Up (Dumbbell)',
];

// Exercises recorded as the total of two dumbbells.
const TOTAL_LOAD = [
  'Standing Calf Raise (Dumbbell)', 'Squat (Dumbbell)', 'Lunge (Dumbbell)', 'Reverse Lunge (Dumbbell)',
  'Romanian Deadlift (Dumbbell)', 'Rear Delt Reverse Fly (Dumbbell)',
  'Bulgarian Split Squat (Dumbbell)', 'Sumo Squat (Dumbbell)', 'Step Up (Dumbbell)', 'Farmers Walk',
];

// Weight carried over a distance or for a time.
const CARRY = ['Farmers Walk'];

const BODYWEIGHT_LIFTS = ['Step Up', 'Squat (Bodyweight)', 'Single Leg Standing Calf Raise', 'Bulgarian Split Squat', 'Pull Up', 'Push Up',
  'Chin Up', 'Bench Dip', 'Tibialis Raise', 'Chest Dip', 'Inverted Row', 'Back Extension', 'Nordic Hamstring Curl'];

// Muscle group where the name alone doesn't tell.
const GROUP_OVERRIDE = {
  'Face Pull (Cable)': 'back', 'Shrug (Dumbbell)': 'back', 'Dumbbell Pullover': 'chest', 'Back Extension': 'back',
  'Arnold Press (Dumbbell)': 'shoulders', 'Skull Crusher (Dumbbell)': 'arms', 'Bench Dip': 'arms',
  'Hip Thrust (Dumbbell)': 'legs', 'Hip Abduction (Machine)': 'legs', 'Hip Adduction (Machine)': 'legs',
  'Cable Glute Kickback': 'legs', 'Tibialis Raise': 'legs', 'Chest Fly (Cable)': 'chest',
  'Overhead Triceps Extension (Cable)': 'arms',
  'Hip Thrust (Smith Machine)': 'legs', 'Shrug (Smith Machine)': 'back', 'Calf Raise (Smith Machine)': 'legs',
};

// Common exercises added in v2.4 (cable, machine, dumbbell, bodyweight), on top of the starter list.
export const ADDED_V24 = [
  'Seated Cable Row', 'Single Arm Cable Row', 'Face Pull (Cable)', 'Straight-Arm Pulldown (Cable)', 'Cable Curl',
  'Overhead Triceps Extension (Cable)', 'Chest Fly (Cable)', 'Cable Woodchopper', 'Cable Glute Kickback',
  'Leg Extension (Machine)', 'Seated Leg Curl (Machine)', 'Hip Abduction (Machine)', 'Hip Adduction (Machine)',
  'Seated Calf Raise (Machine)',
  'Arnold Press (Dumbbell)', 'Hip Thrust (Dumbbell)', 'Single Leg Romanian Deadlift (Dumbbell)', 'Lateral Lunge (Dumbbell)',
  'Shrug (Dumbbell)', 'Skull Crusher (Dumbbell)', 'Dumbbell Pullover', 'Incline Curl (Dumbbell)',
  'Chin Up', 'Bench Dip', 'Hanging Leg Raise', 'Dead Bug', 'Bird Dog', 'Mountain Climber', 'Tibialis Raise',
];

// Smith machine exercises added in v2.13 (weight = plates only, 5 kg per side → 10 kg steps).
export const ADDED_V213 = [
  'Bench Press (Smith Machine)', 'Incline Bench Press (Smith Machine)', 'Shoulder Press (Smith Machine)',
  'Squat (Smith Machine)', 'Split Squat (Smith Machine)', 'Romanian Deadlift (Smith Machine)', 'Hip Thrust (Smith Machine)',
  'Calf Raise (Smith Machine)', 'Bent Over Row (Smith Machine)', 'Shrug (Smith Machine)',
];

// Exercises the training program can choose (v3.0). Each has its own muscle map.
export const ADDED_V30 = [
  'Goblet Squat', 'Squat (Dumbbell)', 'Reverse Lunge (Dumbbell)', 'Squat (Barbell)', 'Bulgarian Split Squat', 'Squat (Bodyweight)',
  'Romanian Deadlift (Barbell)', 'Incline Bench Press (Dumbbell)', 'Chest Fly (Dumbbell)', 'Push Up', 'Lat Pulldown (Cable)',
  'Bent Over Row (Dumbbell)', 'Rear Delt Reverse Fly (Machine)', 'Rear Delt Reverse Fly (Dumbbell)', 'Hammer Curl (Dumbbell)',
  'Triceps Extension (Dumbbell)', 'Triceps Pushdown', 'Standing Calf Raise (Dumbbell)', 'Single Leg Standing Calf Raise',
];

// Running drill added in v4.4 (mobility, reps per side).
export const ADDED_V44 = ['Knee Drive (Band)'];

// Common exercises that were still missing (v5.7). They can be picked, logged and chosen in Replace; the program does not
// choose them by itself. The weight of an assisted pull-up is help, not load, so it is logged as reps.
export const ADDED_V57 = [
  'Farmers Walk', 'Bench Press (Barbell)', 'Deadlift (Barbell)', 'Overhead Press (Barbell)', 'Bent Over Row (Barbell)', 'Hip Thrust (Barbell)',
  'Bicep Curl (Barbell)', 'Seated Row (Machine)', 'Lat Pulldown (Machine)', 'Hack Squat (Machine)', 'Pull Up (Assisted)',
  'Preacher Curl (Machine)', 'Lateral Raise (Machine)', 'Lunge (Dumbbell)', 'Step Up (Dumbbell)', 'Chest Supported Row (Dumbbell)',
  'Front Raise (Dumbbell)', 'Chest Dip', 'Inverted Row', 'Back Extension', 'Nordic Hamstring Curl', 'Ab Wheel Rollout', 'Cable Crunch', 'Pallof Press',
];

// Names the owner typed for an exercise that now exists under its standard name.
export const ALIASES = { 'row cable': 'Seated Cable Row' };

const GROUP_RULES = [
  [/calf|squat|lunge|leg press|leg curl|deadlift|step up|split|hamstring|leg extension/i, 'legs'],
  [/row|pulldown|pull up|\bchin\b|rear delt/i, 'back'], // \bchin\b: "machine" contains "chin"
  [/hip thrust|glute/i, 'legs'],
  [/bench|chest|pec|push up/i, 'chest'],
  [/shoulder|lateral raise|front raise|overhead|plate front/i, 'shoulders'],
  [/curl|tricep|pushdown|wrist|extension/i, 'arms'],
  [/crunch|plank|leg raise|twist|flutter|elbow to knee/i, 'core'],
];

export const GROUPS = ['legs', 'chest', 'back', 'shoulders', 'arms', 'core', 'full body', 'mobility'];

export function equipmentOf(name) {
  if (/smith/i.test(name)) return 'smith';
  if (/\bmachine\b/i.test(name)) return 'machine';
  if (/cable|pushdown|pulldown/i.test(name)) return 'cable';
  if (/\(barbell\)/i.test(name)) return 'barbell';
  if (BODYWEIGHT_LIFTS.includes(name) || /\(bodyweight\)/i.test(name) || /pull up|push up|chin up/i.test(name)) return 'bodyweight';
  return 'dumbbell';
}

// Gym weight steps: machines and cables go up 5 kg; Smith machine 10 kg (smallest plate 5 kg, both sides).
export const defaultStep = equip => (equip === 'smith' ? 10 : equip === 'machine' || equip === 'cable' ? 5 : equip === 'bodyweight' ? 0 : 1.5);

export function classify(name) {
  const base = {
    id: uid(), name, kind: 'lift', format: 'wr', equipment: 'dumbbell', step: 1.5,
    load: 'single', unilateral: false, perSide: false, group: 'full body', repMin: 8, repMax: 12, archived: false,
  };
  if (MOBILITY[name]) {
    const m = MOBILITY[name];
    return { ...base, kind: 'mobility', format: m.format, perSide: !!m.perSide, unilateral: !!m.perSide, equipment: 'bodyweight', step: 0, group: 'mobility' };
  }
  if (CORE[name]) {
    const c = CORE[name];
    const equipment = c.equipment || (c.format === 'wr' ? 'dumbbell' : 'bodyweight');
    return { ...base, kind: 'core', format: c.format, equipment, step: c.format === 'wr' ? defaultStep(equipment) : 0, group: 'core', unilateral: !!c.perSide };
  }
  const equipment = equipmentOf(name);
  const group = GROUP_OVERRIDE[name] || (GROUP_RULES.find(([re]) => re.test(name)) || [, 'full body'])[1];
  return {
    ...base,
    equipment,
    format: CARRY.includes(name) ? 'carry' : equipment === 'bodyweight' ? 'r' : 'wr',
    step: defaultStep(equipment),
    load: TOTAL_LOAD.includes(name) ? 'total' : 'single',
    unilateral: UNILATERAL.includes(name),
    group,
  };
}

// Starter library: everything the user has mentioned, beyond what a Hevy import brings.
export const STARTER = [...new Set([
  ...Object.keys(MOBILITY), ...Object.keys(CORE),
  'Pull Up', 'Bicep Curl (Dumbbell)', 'Concentration Curl', 'Shoulder Press (Dumbbell)', 'Lateral Raise (Dumbbell)',
  'Bench Press (Dumbbell)', 'Dumbbell Row', 'Romanian Deadlift (Dumbbell)', 'Bulgarian Split Squat (Dumbbell)',
  'Lying Leg Curl (Machine)', 'Squat (Machine)', 'Chest Fly (Machine)', 'Leg Press (Machine)',
  'Seated Shoulder Press (Machine)', 'Chest Press (Machine)', 'Lateral Raise (Cable)',
  ...ADDED_V24, ...ADDED_V213, ...ADDED_V30, ...ADDED_V44, ...ADDED_V57,
])];

// Effective weight step for a recommendation (doubles when load is the total of 2 dumbbells).
export const effStep = ex => (ex.step || 0) * (ex.load === 'total' ? 2 : 1);
