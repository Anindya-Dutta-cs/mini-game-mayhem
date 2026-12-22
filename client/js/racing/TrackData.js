// =============================================================================
// Original racing circuit definitions for the Grand Prix mode.
//
// These are ORIGINAL layouts (not copies of any real or licensed circuit),
// described as closed Catmull-Rom control point loops:
//   points: [x, z, elevation] in metres (z is north, elevation is up)
//   finishS: fraction of the loop length where the start/finish line sits
//   ramps:  launch ramps (rising wedge, then the ground falls away)
//   boosts: speed boost pad zones
//   checkpoints are generated evenly between finish-line crossings.
//
// Shared module (client + server): no platform specific imports.
// =============================================================================

export const TRACKS = [
  {
    id: 'aurora-bay',
    name: 'Aurora Bay Circuit',
    tagline: 'Flowing coastal sweepers with a summit hairpin',
    color: 0x37b2f5,
    width: 13,            // asphalt width [m]
    kerbWidth: 1.7,       // rumble strip width [m]
    barrierLateral: 12.0, // barrier distance from centreline [m]
    finishS: 0.235,
    points: [
      // start/finish straight (heading east)
      [-150, -83, 0],
      [-85, -86, 0],
      [-30, -87, 0],
      [40, -85, 0],
      // T1 fast left sweeper
      [85, -72, 0],
      [112, -48, 0.5],
      [120, -14, 1.0],
      // east side climb
      [118, 26, 2.0],
      [126, 62, 3.0],
      // summit hairpin (tight left fold)
      [112, 84, 3.5],
      [100, 92, 3.6],
      [86, 90, 3.5],
      [78, 78, 3.3],
      [80, 60, 2.9],
      [84, 40, 2.6],
      // mid-east return, descending
      [80, 5, 2.2],
      [70, -25, 1.8],
      // mid-south corridor, heading west
      [40, -48, 1.2],
      [0, -55, 1.0],
      // chicane flick
      [-30, -40, 1.4],
      [-60, -52, 1.8],
      // west side climb and corner back onto the straight
      [-108, -46, 2.2],
      [-122, -33, 3.0],
      [-136, -30, 3.2],
      [-148, -38, 3.0],
      [-156, -52, 2.2],
      [-160, -64, 1.2],
      [-157, -75, 0.5],
    ],
    ramps: [
      // small kicker on the start straight
      { s: 0.175, len: 22, height: 1.8, halfWidth: 4.2, lat: 0 },
      // main launch ramp on the mid-east descent
      { s: 0.53, len: 30, height: 3.2, halfWidth: 4.6, lat: 0 },
    ],
    boosts: [
      { s: 0.125, len: 9, halfWidth: 4.0, lat: 0 },
      { s: 0.40, len: 9, halfWidth: 4.0, lat: 0 },
      { s: 0.78, len: 9, halfWidth: 4.0, lat: 0 },
    ],
    decor: { trees: 60, stands: 4 },
  },
  {
    id: 'vulcan-ridge',
    name: 'Vulcan Ridge Loop',
    tagline: 'Technical esses, a ridge-line leap and a stadium hairpin',
    color: 0xff8c42,
    width: 13,
    kerbWidth: 1.7,
    barrierLateral: 12.0,
    finishS: 0.085,
    points: [
      // start/finish straight (heading east)
      [-138, -80, 0],
      [-78, -80, 0],
      [-15, -83, 0],
      [45, -80, 0.5],
      // T1 hairpin-tight (traced arc, r ~ 18 m)
      [74, -68, 1.0],
      [94, -50, 1.3],
      [96, -30, 1.7],
      [82, -12, 2.0],
      // east side esses (long sweeping S)
      [90, 6, 2.2],
      [84, 28, 2.5],
      [96, 50, 3.0],
      [86, 72, 3.4],
      // NE fast right onto the ridge
      [60, 88, 4.5],
      [25, 80, 5.0],
      // ridge straight (heading west, climbing)
      [-35, 84, 5.5],
      [-95, 80, 6.5],
      [-135, 72, 7.0],
      // stadium hairpin-tight left (westbound -> southbound)
      [-156, 66, 6.8],
      [-160, 48, 6.0],
      [-150, 26, 5.2],
      [-132, 12, 4.6],
      // west side downhill esses
      [-116, -4, 3.8],
      [-124, -22, 2.8],
      [-146, -42, 1.6],
      [-156, -60, 0.8],
      [-148, -78, 0],
    ],
    ramps: [
      // kicker on the esses exit
      { s: 0.34, len: 20, height: 1.6, halfWidth: 4.2, lat: 0 },
      // the big ridge-line leap
      { s: 0.585, len: 36, height: 3.0, halfWidth: 4.8, lat: 0 },
    ],
    boosts: [
      { s: 0.135, len: 9, halfWidth: 4.0, lat: 0 },
      { s: 0.50, len: 9, halfWidth: 4.0, lat: 0 },
      { s: 0.90, len: 9, halfWidth: 4.0, lat: 0 },
    ],
    decor: { trees: 80, stands: 5 },
  },
];

export function getTrackDef(id) {
  return TRACKS.find((t) => t.id === id) || TRACKS[0];
}

export function trackIds() {
  return TRACKS.map((t) => t.id);
}
