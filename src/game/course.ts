import { DESIGN_SIZE, FLIGHT } from './constants';
import type { FlamingoBalloon, Ring, RingKind } from './types';
import type { WorldMap } from './map';

// 40 widely spaced, sweeping waypoints spanning the entire 16384x16384 coastal metropolis!
// Tours Runway 36, Beach Surf, Outer Ocean, North Shore Lighthouse, Art Deco Hotel Strip,
// Harbor Cargo Cranes, South/Midtown/Harbor Causeways, all 4 Bay Islands, Palm Links Golf Links,
// International Airport ATC Tower, Downtown Financial Core & Solaris Spire!
export function createCourse(world: WorldMap): Ring[] {
  const S = world.size / DESIGN_SIZE; // 8.0
  const rx = world.runway.cx;
  const spireX = world.spireBuilding.x;
  const spireY = world.spireBuilding.y;
  const spireTop = world.spireBuilding.h + (world.spireBuilding.spireHeight ?? 96);

  const rawPoints: Array<{ x: number; y: number; z: number; zone: string }> = [
    // --- Leg 1: Beach Runway Departure & Outer Ocean Sweep (1-6) ---
    { x: rx, y: 1470 * S, z: 122, zone: 'RUNWAY' },
    { x: rx + 260, y: 1325 * S, z: 132, zone: 'BEACH SURF' },
    { x: rx + 620, y: 1175 * S, z: 140, zone: 'BEACH SURF' },
    { x: rx + 960, y: 1020 * S, z: 148, zone: 'OCEAN' },
    { x: rx + 1180, y: 860 * S, z: 144, zone: 'OCEAN' },
    { x: rx + 1240, y: 695 * S, z: 138, zone: 'OCEAN' },

    // --- Leg 2: Wide Smooth Arc past North Shore Lighthouse (7-12) ---
    { x: rx + 1100, y: 525 * S, z: 144, zone: 'OCEAN' },
    { x: rx + 820, y: 365 * S, z: 152, zone: 'PALM SHORE' },
    { x: rx + 420, y: 225 * S, z: 168, zone: 'LIGHTHOUSE' },
    { x: rx - 460, y: 165 * S, z: 178, zone: 'LIGHTHOUSE' },
    { x: rx - 1080, y: 280 * S, z: 168, zone: 'NORTH BEACH' },
    { x: rx - 1040, y: 455 * S, z: 158, zone: 'HOTEL STRIP' },

    // --- Leg 3: Art Deco Hotel Strip Southbound (13-18) ---
    { x: 1345 * S, y: 615 * S, z: 154, zone: 'HOTEL STRIP' },
    { x: 1385 * S, y: 785 * S, z: 150, zone: 'HOTEL STRIP' },
    { x: 1405 * S, y: 955 * S, z: 152, zone: 'HOTEL STRIP' },
    { x: 1400 * S, y: 1125 * S, z: 148, zone: 'HOTEL STRIP' },
    { x: 1365 * S, y: 1295 * S, z: 144, zone: 'HOTEL STRIP' },
    { x: 1285 * S, y: 1455 * S, z: 138, zone: 'SOUTH CAPE' },

    // --- Leg 4: Harbor Cargo Cranes & South Causeway Crossing (19-24) ---
    { x: 1140 * S, y: 1610 * S, z: 142, zone: 'SOUTH CAPE' },
    { x: 965 * S, y: 1715 * S, z: 156, zone: 'BAY ENTRY' },
    { x: 765 * S, y: 1745 * S, z: 178, zone: 'HARBOR PORT' },
    { x: 645 * S, y: 1625 * S, z: 215, zone: 'CARGO CRANES' },
    { x: 720 * S, y: 1485 * S, z: 170, zone: 'CORAL KEY' },
    { x: 895 * S, y: 1425 * S, z: 148, zone: 'SOUTH BRIDGE' },

    // --- Leg 5: Bay Islands & Causeway Slalom (25-30) ---
    { x: 1005 * S, y: 1285 * S, z: 144, zone: 'SOUTH BRIDGE' },
    { x: 1020 * S, y: 1125 * S, z: 146, zone: 'PALM KEY' },
    { x: 955 * S, y: 965 * S, z: 152, zone: 'MIDTOWN BRIDGE' },
    { x: 1040 * S, y: 805 * S, z: 154, zone: 'STAR KEY' },
    { x: 1065 * S, y: 635 * S, z: 152, zone: 'HARBOR BRIDGE' },
    { x: 945 * S, y: 500 * S, z: 160, zone: 'SOLARIS KEY' },

    // --- Leg 6: Airport ATC Tower & Palm Links Golf Resort (31-35) ---
    { x: 760 * S, y: 415 * S, z: 185, zone: 'HARBOR NORTH' },
    { x: 540 * S, y: 365 * S, z: 215, zone: 'AIRPORT' },
    { x: 335 * S, y: 375 * S, z: 268, zone: 'ATC TOWER' },
    { x: 260 * S, y: 545 * S, z: 220, zone: 'GOLF LINKS' },
    { x: 355 * S, y: 710 * S, z: 205, zone: 'GOLF LINKS' },

    // --- Leg 7: Dramatic Skyline Approach & Grand Spire Finale! (36-40) ---
    { x: 425 * S, y: 880 * S, z: 295, zone: 'DOWNTOWN' },
    { x: 370 * S, y: 1045 * S, z: 330, zone: 'SKYLINE EDGE' },
    { x: 470 * S, y: 1160 * S, z: 375, zone: 'TOWERS' },
    { x: 590 * S, y: 1040 * S, z: 420, zone: 'SKYLINE TOP' },
    { x: spireX, y: spireY, z: spireTop + 92, zone: 'SKYLINE TOP' },
  ];

  const kinds: RingKind[] = ['cyan', 'mixed', 'pink', 'mixed'];

  return rawPoints.map((pt, i) => {
    const isFinal = i === rawPoints.length - 1;
    const prev = i > 0 ? rawPoints[i - 1] : pt;
    const next = i < rawPoints.length - 1 ? rawPoints[i + 1] : pt;
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    const heading = Math.atan2(dx, -dy);

    const radius = isFinal ? 210 : i < 6 ? 136 : 124;
    const innerRadius = isFinal ? 88 : i < 6 ? 56 : 52;

    // Guarantee full outer-ring clearance above every nearby building, crane, lighthouse & ATC tower
    let z = pt.z;
    for (const b of world.buildings) {
      if (isFinal && b.id === world.spireBuilding.id) continue;
      const dxB = Math.max(0, Math.abs(pt.x - b.x) - b.w * 0.5);
      const dyB = Math.max(0, Math.abs(pt.y - b.y) - b.d * 0.5);
      if (Math.hypot(dxB, dyB) < radius + 42) {
        const roofTop = b.h + (b.stepTier ? (b.isHotel ? 15 : 34) : 0) + (b.hasSpire ? b.spireHeight ?? 48 : 0);
        z = Math.max(z, roofTop + radius + 24);
      }
    }
    for (const lh of world.lighthouses) {
      if (Math.hypot(pt.x - lh.x, pt.y - lh.y) < radius + lh.r + 48) {
        z = Math.max(z, lh.h + radius + 28);
      }
    }
    for (const cr of world.cranes) {
      if (Math.hypot(pt.x - cr.x, pt.y - cr.y) < radius + cr.boomLen * 0.5 + 32) {
        z = Math.max(z, cr.h + radius + 24);
      }
    }
    if (Math.hypot(pt.x - world.atcTower.x, pt.y - world.atcTower.y) < radius + world.atcTower.cabR + 48) {
      z = Math.max(z, world.atcTower.h + radius + 28);
    }
    z = Math.min(FLIGHT.MAX_ALT - 55, z);

    return {
      index: i,
      x: pt.x,
      y: pt.y,
      z,
      radius,
      innerRadius,
      heading,
      kind: isFinal ? 'mixed' : kinds[i % kinds.length],
      isFinal,
      passed: false,
      missed: false,
      zone: pt.zone,
    };
  });
}

// 22 well-spaced pink Coco flamingo balloons tucked slightly off scenic ring-mode arcs
// (Disabled completely in Free Explore; every balloon checks building clearance!)
export function createBalloons(world: WorldMap): FlamingoBalloon[] {
  const course = createCourse(world);
  const specs: Array<{ ringA: number; ringB: number; lateral: number; dz: number; targetZ: number }> = [
    { ringA: 0, ringB: 1, lateral: 175, dz: 6, targetZ: 136 },
    { ringA: 2, ringB: 3, lateral: -185, dz: 6, targetZ: 148 },
    { ringA: 4, ringB: 5, lateral: 195, dz: 8, targetZ: 152 },
    { ringA: 6, ringB: 7, lateral: -175, dz: 8, targetZ: 158 },
    { ringA: 7, ringB: 8, lateral: 210, dz: 10, targetZ: 164 },
    { ringA: 9, ringB: 10, lateral: -190, dz: 8, targetZ: 160 },
    { ringA: 11, ringB: 12, lateral: 185, dz: 8, targetZ: 156 },
    { ringA: 13, ringB: 14, lateral: -195, dz: 8, targetZ: 156 },
    { ringA: 15, ringB: 16, lateral: 205, dz: 10, targetZ: 166 },
    { ringA: 17, ringB: 18, lateral: -185, dz: 8, targetZ: 162 },
    { ringA: 19, ringB: 20, lateral: 210, dz: 10, targetZ: 168 },
    { ringA: 21, ringB: 22, lateral: -195, dz: 8, targetZ: 164 },
    { ringA: 23, ringB: 24, lateral: 190, dz: 10, targetZ: 170 },
    { ringA: 25, ringB: 26, lateral: -185, dz: 8, targetZ: 160 },
    { ringA: 26, ringB: 27, lateral: 205, dz: 8, targetZ: 156 },
    { ringA: 28, ringB: 29, lateral: -195, dz: 10, targetZ: 168 },
    { ringA: 30, ringB: 31, lateral: 185, dz: 10, targetZ: 174 },
    { ringA: 32, ringB: 33, lateral: -190, dz: 10, targetZ: 188 },
    { ringA: 33, ringB: 34, lateral: 190, dz: 12, targetZ: 212 },
    { ringA: 35, ringB: 36, lateral: -180, dz: 10, targetZ: 196 },
    { ringA: 37, ringB: 38, lateral: 175, dz: 8, targetZ: 182 },
    { ringA: 38, ringB: 39, lateral: -165, dz: 8, targetZ: 176 },
  ];

  const balloons: FlamingoBalloon[] = [];
  for (let i = 0; i < specs.length; i++) {
    const sp = specs[i];
    const a = course[sp.ringA];
    const b = course[sp.ringB];
    if (!a || !b) continue;

    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    // Perpendicular unit vector pointing sideways off the main flight line
    const px = -dy / len;
    const py = dx / len;

    const bx = mx + px * sp.lateral;
    const by = my + py * sp.lateral;
    let targetZ = Math.max(sp.targetZ, (a.z + b.z) * 0.5 + sp.dz);

    // Ensure clean altitude clearance above any nearby building or landmark
    for (const bld of world.buildings) {
      const dxB = Math.max(0, Math.abs(bx - bld.x) - bld.w * 0.5);
      const dyB = Math.max(0, Math.abs(by - bld.y) - bld.d * 0.5);
      if (Math.hypot(dxB, dyB) < 120) {
        const roofTop = bld.h + (bld.stepTier ? (bld.isHotel ? 15 : 34) : 0) + (bld.hasSpire ? bld.spireHeight ?? 48 : 0);
        targetZ = Math.max(targetZ, roofTop + 88);
      }
    }
    targetZ = Math.min(FLIGHT.MAX_ALT - 70, targetZ);

    balloons.push({
      id: i + 1,
      hotelId: -(i + 1),
      x: bx,
      y: by,
      baseZ: Math.max(68, targetZ - 26),
      targetZ,
      z: targetZ,
      radius: 66,
      phase: i * 1.15,
      riseDelay: 0,
      riseSpeed: 18,
      active: true,
      collected: false,
    });
  }

  return balloons;
}
