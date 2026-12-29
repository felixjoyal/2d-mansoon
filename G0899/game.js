(() => {
  'use strict';

  const LOGICAL_W = 960;
  const LOGICAL_H = 540;
  const WORLD_W = 1280;
  const WORLD_H = 720;
  const WORLD_SCALE = LOGICAL_W / WORLD_W; // 0.75 exact 16:9 mapping
  const TOOTH_MODULE = 4.0;
  const SCOPE_LOCK_TOL = 4.0;
  const NOTCH_ALIGN_TOL = 18.0;
  const DETENT_TOL = 11.0;
  const reducedMotion = Boolean(
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  const canvas = document.getElementById('gameCanvas');
  const ctx = canvas.getContext('2d');

  // DOM References
  const topHud = document.getElementById('topHud');
  const bottomHud = document.getElementById('bottomHud');
  const stageTitleEl = document.getElementById('stageTitle');
  const stageTabs = Array.from(document.querySelectorAll('.stage-tab'));
  const hintBanner = document.getElementById('hintBanner');
  const clutchBtn = document.getElementById('clutchBtn');
  const notesBtn = document.getElementById('notesBtn');
  const closeNotesBtn = document.getElementById('closeNotesBtn');
  const notesOverlay = document.getElementById('notesOverlay');
  const muteBtn = document.getElementById('muteBtn');
  const restartBtn = document.getElementById('restartBtn');
  const startBtn = document.getElementById('startBtn');
  const titleOverlay = document.getElementById('titleOverlay');
  const resultOverlay = document.getElementById('resultOverlay');
  const resultEyebrow = document.getElementById('resultEyebrow');
  const resultTitle = document.getElementById('resultTitle');
  const resultText = document.getElementById('resultText');
  const resultStats = document.getElementById('resultStats');
  const retryResultBtn = document.getElementById('retryResultBtn');
  const nextResultBtn = document.getElementById('nextResultBtn');

  const readAzimuth = document.getElementById('readAzimuth');
  const readRatio = document.getElementById('readRatio');
  const readHead = document.getElementById('readHead');
  const readFlow = document.getElementById('readFlow');
  const readElapsed = document.getElementById('readElapsed');
  const readIntegrity = document.getElementById('readIntegrity');
  const readReservoir = document.getElementById('readReservoir');
  const integrityFill = document.getElementById('integrityFill');
  const reservoirFill = document.getElementById('reservoirFill');

  // Math Helpers
  const DEG = Math.PI / 180;
  const RAD = 180 / Math.PI;
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const normDeg = (a) => ((a % 360) + 360) % 360;
  const diffDeg = (a, b) => {
    let d = normDeg(a) - normDeg(b);
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    return d;
  };
  const angleBetween = (x1, y1, x2, y2) => Math.atan2(y2 - y1, x2 - x1) * RAD;
  const dist = (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1);

  function linkGearCenter(parent, teethChild, bearingDeg) {
    const rParent = parent.teeth * TOOTH_MODULE;
    const rChild = teethChild * TOOTH_MODULE;
    const d = rParent + rChild;
    return {
      x: parent.x + Math.cos(bearingDeg * DEG) * d,
      y: parent.y + Math.sin(bearingDeg * DEG) * d,
    };
  }

  // Synthesized Web Audio (safe fallback, unlocked on first user gesture)
  class SoundEngine {
    constructor() {
      this.ctx = null;
      this.muted = false;
      this.lastTickAt = 0;
    }

    unlock() {
      try {
        if (!this.ctx) {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (AC) this.ctx = new AC();
        }
        if (this.ctx && this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
      } catch {
        this.ctx = null;
      }
    }

    playTone(freq, dur, type = 'sine', vol = 0.06, slideTo = null) {
      if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
      try {
        const now = this.ctx.currentTime;
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now);
        if (slideTo !== null) {
          osc.frequency.exponentialRampToValueAtTime(Math.max(40, slideTo), now + dur);
        }
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(vol, now + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        osc.connect(gain);
        gain.connect(this.ctx.destination);
        osc.start(now);
        osc.stop(now + dur + 0.02);
      } catch {
        // Ignore audio errors
      }
    }

    gearTick(speedRatio = 1) {
      const now = performance.now();
      if (now - this.lastTickAt < 65) return;
      this.lastTickAt = now;
      this.playTone(170 + clamp(speedRatio, 0, 2) * 90, 0.045, 'triangle', 0.026, 95);
    }

    scopeLock() {
      this.playTone(587.33, 0.16, 'sine', 0.065);
      setTimeout(() => this.playTone(880, 0.28, 'sine', 0.06), 70);
    }

    notchAlign() {
      this.playTone(392, 0.18, 'triangle', 0.06, 523.25);
    }

    viaductOpen() {
      this.playTone(261.63, 0.28, 'sine', 0.06);
      setTimeout(() => this.playTone(329.63, 0.3, 'sine', 0.055), 80);
      setTimeout(() => this.playTone(523.25, 0.42, 'sine', 0.06), 160);
    }

    clutchFlip(engaged) {
      this.playTone(engaged ? 320 : 210, 0.12, 'square', 0.035, engaged ? 460 : 140);
    }

    stageClear() {
      const notes = [392, 493.88, 587.33, 783.99];
      notes.forEach((f, idx) => {
        setTimeout(() => this.playTone(f, 0.52, 'sine', 0.065), idx * 110);
      });
    }

    overflowPulse() {
      this.playTone(118, 0.22, 'sawtooth', 0.028, 76);
    }
  }

  const audio = new SoundEngine();

  // Handcrafted Stage Builders (100% mathematically guaranteed coupled solutions)
  function buildStage(index) {
    if (index === 0) {
      // Stage 1: Bamboo Mist Gorge — 2 coupled gears (18 -> 12), 1 chasm, 1 dramatic viaduct
      const g0 = {
        id: 'G0',
        label: 'West Sluice',
        x: 332,
        y: 288,
        teeth: 18,
        radius: 18 * TOOTH_MODULE,
        solvedAngle: 0,
        targetBearings: [14, 194], // Exit toward G1 & inlet from Basin A
        notchOffsets: [14, 194],
        toothPhase: 0,
      };
      const c1 = linkGearCenter(g0, 12, 14);
      const g1 = {
        id: 'G1',
        label: 'Rim Pinion',
        x: c1.x,
        y: c1.y,
        teeth: 12,
        radius: 12 * TOOTH_MODULE,
        solvedAngle: 0,
        targetBearings: [194, 10], // From G0 & toward Theodolite T0
        notchOffsets: [194, 10],
        toothPhase: 180 / 12,
      };

      const gears = [g0, g1];
      const links = [{ a: 0, b: 1, clutch: false }];

      // Apply exact backward gear-train rotation so solution is guaranteed
      const driveOffset = 72;
      g0.angle = normDeg(g0.solvedAngle + driveOffset);
      g1.angle = normDeg(g1.solvedAngle - driveOffset * (g0.teeth / g1.teeth));

      const t0x = 532;
      const t0y = 330;
      const p0x = 918;
      const p0y = 376;
      const targetB0 = angleBetween(t0x, t0y, p0x, p0y);

      return {
        index: 0,
        name: 'Monsoon Theodolite (Guided)',
        subtitle: 'Calm Starter · Sight T0 Across the Chasm',
        calmStarter: true,
        firstHintDone: false,
        headMeters: 64,
        rainRate: 0.9,
        squallPeriod: 30,
        squallStrength: 1.0,
        reservoirRateScale: 1.25,
        reservoirTarget: 100,
        hasClutch: false,
        clutchEngaged: true,
        chasmPolys: [
          [
            [565, 190], [888, 175], [902, 720], [545, 720],
          ],
        ],
        terraces: [
          // West hillside ridge
          {
            fill: '#1c443c',
            rim: '#366f5b',
            pts: [[-20, 170], [215, 165], [375, 198], [552, 232], [580, 412], [545, 720], [-20, 720]],
          },
          {
            fill: '#235547',
            rim: '#488d6e',
            pts: [[-20, 215], [185, 210], [340, 235], [532, 265], [548, 376], [492, 410], [-20, 392]],
          },
          {
            fill: '#173832',
            rim: '#2d5c4c',
            pts: [[-20, 395], [270, 420], [510, 404], [545, 560], [-20, 560]],
          },
          // East ridge
          {
            fill: '#1c423d',
            rim: '#39705f',
            pts: [[890, 290], [1075, 286], [1300, 260], [1300, 720], [862, 720]],
          },
          {
            fill: '#25554a',
            rim: '#4b8f71',
            pts: [[892, 338], [1055, 344], [1300, 315], [1300, 442], [902, 434]],
          },
        ],
        basins: [
          {
            id: 'A',
            label: 'Upper Paddy A',
            x: 68,
            y: 236,
            w: 158,
            h: 82,
            elevation: 64,
            level: 36,
            inflowScale: 1.0,
            overflowing: false,
          },
        ],
        reservoir: {
          x: 938,
          y: 446,
          w: 258,
          h: 138,
          inletX: 938,
          inletY: 468,
          level: 0,
        },
        gears,
        links,
        flumes: [
          // Static stone channels connecting basins -> gears -> scopes -> reservoir
          { x1: 222, y1: 274, x2: g0.x, y2: g0.y, gearId: 0 },
          { x1: g1.x, y1: g1.y, x2: t0x, y2: t0y, gearId: 1 },
          { x1: p0x, y1: p0y, x2: 966, y2: 462, gearId: null },
        ],
        scopes: [
          {
            id: 'T0',
            label: 'T0',
            x: t0x,
            y: t0y,
            prismX: p0x,
            prismY: p0y,
            angle: normDeg(targetB0 - 38),
            targetBearing: normDeg(targetB0),
            spanMeters: Math.round(dist(t0x, t0y, p0x, p0y) * 0.36),
            locked: false,
            wasLocked: false,
          },
        ],
        viaducts: [
          {
            id: 'V0',
            scopeIdx: 0,
            sourceBasinIdx: 0,
            destBasinIdx: -1, // -1 = reservoir
            requiredGears: [0, 1],
            flowCapacity: 15.5,
            active: false,
            wasActive: false,
            flowRate: 0,
          },
        ],
        riceClusters: [
          [75, 224], [118, 220], [320, 212], [440, 228], [160, 412], [290, 424], [412, 416],
          [980, 314], [1100, 312], [1190, 294],
        ],
      };
    }

    if (index === 1) {
      // Stage 2: Twin Saddle Spires — 3 coupled gears (12 -> 18 -> 12), 2 chasms, 2 basins
      const g0 = {
        id: 'G0',
        label: 'Upper Drive',
        x: 288,
        y: 256,
        teeth: 12,
        radius: 12 * TOOTH_MODULE,
        solvedAngle: 0,
        targetBearings: [198, 24],
        notchOffsets: [198, 24],
        toothPhase: 0,
      };
      const c1 = linkGearCenter(g0, 18, 24);
      const g1 = {
        id: 'G1',
        label: 'Crown Ring',
        x: c1.x,
        y: c1.y,
        teeth: 18,
        radius: 18 * TOOTH_MODULE,
        solvedAngle: 0,
        targetBearings: [204, 16],
        notchOffsets: [204, 16],
        toothPhase: 180 / 18,
      };
      const c2 = linkGearCenter(g1, 12, 16);
      const g2 = {
        id: 'G2',
        label: 'Saddle Gear',
        x: c2.x,
        y: c2.y,
        teeth: 12,
        radius: 12 * TOOTH_MODULE,
        solvedAngle: 0,
        targetBearings: [196, 8],
        notchOffsets: [196, 8],
        toothPhase: 0,
      };

      const gears = [g0, g1, g2];
      const links = [
        { a: 0, b: 1, clutch: false },
        { a: 1, b: 2, clutch: false },
      ];

      const driveOffset = -84;
      g0.angle = normDeg(g0.solvedAngle + driveOffset);
      g1.angle = normDeg(g1.solvedAngle - driveOffset * (g0.teeth / g1.teeth));
      g2.angle = normDeg(g2.solvedAngle + driveOffset * (g0.teeth / g1.teeth) * (g1.teeth / g2.teeth));

      const t0x = 568;
      const t0y = 342;
      const p0x = 766;
      const p0y = 318;

      const t1x = 890;
      const t1y = 352;
      const p1x = 1044;
      const p1y = 456;

      return {
        index: 1,
        name: 'Twin Saddle Spires',
        subtitle: '3 Coupled Gears (12:18:12) · Twin Chasms',
        level2Rules: {
          requireAllScopes: true,
          requireCoupledGears: true,
          allowOverflowBreach: true,
          timeLimitSec: 55,
          warningStartSec: 4,
          activeStartSec: 7,
          recoveryStartSec: 12,
          cyclePeriodSec: 16,
          squallSurgeMultiplier: 1.85,
          recoveryMultiplier: 0.65,
          integrityDrainPerSec: 8.5,
        },
        squallPhase: 'calm',
        headMeters: 92,
        rainRate: 5.4,
        squallPeriod: 16,
        squallStrength: 1.65,
        reservoirRateScale: 1.05,
        reservoirTarget: 100,
        hasClutch: false,
        clutchEngaged: true,
        chasmPolys: [
          [[590, 170], [744, 170], [746, 720], [575, 720]],
          [[910, 185], [1028, 185], [1038, 720], [902, 720]],
        ],
        terraces: [
          // West hillside
          {
            fill: '#1b433b',
            rim: '#38725d',
            pts: [[-20, 155], [220, 160], [420, 188], [588, 250], [602, 420], [575, 720], [-20, 720]],
          },
          {
            fill: '#245848',
            rim: '#4e9674',
            pts: [[-20, 200], [185, 196], [350, 224], [552, 286], [568, 396], [-20, 385]],
          },
          // Middle spire
          {
            fill: '#1e4a41',
            rim: '#3e7f69',
            pts: [[742, 254], [916, 260], [932, 420], [902, 720], [732, 720]],
          },
          {
            fill: '#275c4f',
            rim: '#519679',
            pts: [[748, 288], [905, 294], [914, 392], [744, 388]],
          },
          // East reservoir terrace
          {
            fill: '#1a403a',
            rim: '#366a59',
            pts: [[1024, 396], [1300, 355], [1300, 720], [1016, 720]],
          },
        ],
        basins: [
          {
            id: 'A',
            label: 'West Paddy A',
            x: 58,
            y: 214,
            w: 146,
            h: 74,
            elevation: 92,
            level: 34,
            inflowScale: 1.0,
            overflowing: false,
          },
          {
            id: 'B',
            label: 'Spire Basin B',
            x: 774,
            y: 300,
            w: 96,
            h: 62,
            elevation: 54,
            level: 28,
            inflowScale: 0.45,
            overflowing: false,
          },
        ],
        reservoir: {
          x: 1028,
          y: 468,
          w: 212,
          h: 122,
          inletX: 1044,
          inletY: 468,
          level: 0,
        },
        gears,
        links,
        flumes: [
          { x1: 202, y1: 250, x2: g0.x, y2: g0.y, gearId: 0 },
          { x1: g2.x, y1: g2.y, x2: t0x, y2: t0y, gearId: 2 },
          { x1: p0x, y1: p0y, x2: 794, y2: 326, gearId: null },
          { x1: 866, y1: 344, x2: t1x, y2: t1y, gearId: null },
        ],
        scopes: [
          {
            id: 'T0',
            label: 'T0',
            x: t0x,
            y: t0y,
            prismX: p0x,
            prismY: p0y,
            angle: normDeg(angleBetween(t0x, t0y, p0x, p0y) + 32),
            targetBearing: normDeg(angleBetween(t0x, t0y, p0x, p0y)),
            spanMeters: Math.round(dist(t0x, t0y, p0x, p0y) * 0.36),
            locked: false,
            wasLocked: false,
          },
          {
            id: 'T1',
            label: 'T1',
            x: t1x,
            y: t1y,
            prismX: p1x,
            prismY: p1y,
            angle: normDeg(angleBetween(t1x, t1y, p1x, p1y) - 36),
            targetBearing: normDeg(angleBetween(t1x, t1y, p1x, p1y)),
            spanMeters: Math.round(dist(t1x, t1y, p1x, p1y) * 0.36),
            locked: false,
            wasLocked: false,
          },
        ],
        viaducts: [
          {
            id: 'V0',
            scopeIdx: 0,
            sourceBasinIdx: 0,
            destBasinIdx: 1,
            requiredGears: [0, 1, 2],
            flowCapacity: 15.0,
            active: false,
            wasActive: false,
            flowRate: 0,
          },
          {
            id: 'V1',
            scopeIdx: 1,
            sourceBasinIdx: 1,
            destBasinIdx: -1,
            requiredGears: [],
            flowCapacity: 18.0,
            active: false,
            wasActive: false,
            flowRate: 0,
          },
        ],
        riceClusters: [
          [70, 210], [108, 206], [330, 205], [472, 232], [180, 405], [360, 412],
          [820, 272], [872, 274], [1110, 392], [1195, 382],
        ],
      };
    }

    // Stage 3: Monsoon Cascade Citadel — 4 coupled gears (16->12->18->12) with optional clutch!
    const g0 = {
      id: 'G0',
      label: 'Citadel A',
      x: 244,
      y: 282,
      teeth: 16,
      radius: 16 * TOOTH_MODULE,
      solvedAngle: 0,
      targetBearings: [196, 18],
      notchOffsets: [196, 18],
      toothPhase: 0,
    };
    const c1 = linkGearCenter(g0, 12, 18);
    const g1 = {
      id: 'G1',
      label: 'Bypass Gate',
      x: c1.x,
      y: c1.y,
      teeth: 12,
      radius: 12 * TOOTH_MODULE,
      solvedAngle: 0,
      targetBearings: [198, 92, -18],
      notchOffsets: [198, 92, -18],
      toothPhase: 180 / 12,
    };
    const c2 = linkGearCenter(g1, 18, -18);
    const g2 = {
      id: 'G2',
      label: 'Central Drum',
      x: c2.x,
      y: c2.y,
      teeth: 18,
      radius: 18 * TOOTH_MODULE,
      solvedAngle: 0,
      targetBearings: [-92, 162, 16],
      notchOffsets: [-92, 162, 16],
      toothPhase: 0,
    };
    const c3 = linkGearCenter(g2, 12, 16);
    const g3 = {
      id: 'G3',
      label: 'East Pinion',
      x: c3.x,
      y: c3.y,
      teeth: 12,
      radius: 12 * TOOTH_MODULE,
      solvedAngle: 0,
      targetBearings: [196, 4],
      notchOffsets: [196, 4],
      toothPhase: 180 / 12,
    };

    const gears = [g0, g1, g2, g3];
    const links = [
      { a: 0, b: 1, clutch: false },
      { a: 1, b: 2, clutch: true }, // Optional clutch pin!
      { a: 2, b: 3, clutch: false },
    ];

    const driveOffset = 63;
    g0.angle = normDeg(g0.solvedAngle + driveOffset);
    g1.angle = normDeg(g1.solvedAngle - driveOffset * (g0.teeth / g1.teeth));
    g2.angle = normDeg(g2.solvedAngle + driveOffset * (g0.teeth / g1.teeth) * (g1.teeth / g2.teeth));
    g3.angle = normDeg(
      g3.solvedAngle - driveOffset * (g0.teeth / g1.teeth) * (g1.teeth / g2.teeth) * (g2.teeth / g3.teeth),
    );

    const t0x = 356;
    const t0y = 408;
    const p0x = 958;
    const p0y = 516;

    const t1x = 634;
    const t1y = 318;
    const p1x = 856;
    const p1y = 264;

    const t2x = 928;
    const t2y = 296;
    const p2x = 1076;
    const p2y = 456;

    return {
      index: 2,
      name: 'Monsoon Cascade Citadel',
      subtitle: '4-Gear Train (16:12:18:12) · Optional Clutch',
      headMeters: 128,
      rainRate: 6.1,
      squallPeriod: 15,
      squallStrength: 1.75,
      reservoirRateScale: 0.94,
      reservoirTarget: 100,
      hasClutch: true,
      clutchEngaged: true,
      clutchPos: { x: (g1.x + g2.x) * 0.5, y: (g1.y + g2.y) * 0.5 - 52 },
      chasmPolys: [
        [[654, 150], [835, 150], [848, 720], [635, 720]],
        [[945, 165], [1048, 165], [1055, 720], [932, 720]],
      ],
      terraces: [
        // Main Citadel hillside
        {
          fill: '#1b413b',
          rim: '#38705e',
          pts: [[-20, 128], [320, 125], [648, 185], [662, 430], [635, 720], [-20, 720]],
        },
        {
          fill: '#235346',
          rim: '#4b9172',
          pts: [[-20, 180], [270, 186], [568, 224], [648, 275], [640, 392], [-20, 412]],
        },
        {
          fill: '#173832',
          rim: '#2d5c4c',
          pts: [[-20, 432], [290, 444], [450, 428], [638, 490], [635, 720], [-20, 720]],
        },
        // East Spire
        {
          fill: '#1f4941',
          rim: '#407e68',
          pts: [[834, 214], [954, 216], [964, 344], [938, 425], [826, 425]],
        },
        // Valley Reservoir shelf
        {
          fill: '#193d37',
          rim: '#336555',
          pts: [[956, 436], [1300, 386], [1300, 720], [946, 720]],
        },
      ],
      basins: [
        {
          id: 'A',
          label: 'West Paddy A',
          x: 34,
          y: 224,
          w: 126,
          h: 68,
          elevation: 112,
          level: 32,
          inflowScale: 0.92,
          overflowing: false,
        },
        {
          id: 'B',
          label: 'Crown Basin B',
          x: 398,
          y: 114,
          w: 138,
          h: 62,
          elevation: 128,
          level: 28,
          inflowScale: 0.85,
          overflowing: false,
        },
        {
          id: 'C',
          label: 'Spire C',
          x: 846,
          y: 312,
          w: 84,
          h: 58,
          elevation: 72,
          level: 22,
          inflowScale: 0.35,
          overflowing: false,
        },
      ],
      reservoir: {
        x: 966,
        y: 468,
        w: 256,
        h: 122,
        inletX: 1068,
        inletY: 468,
        level: 0,
      },
      gears,
      links,
      flumes: [
        { x1: 156, y1: 262, x2: g0.x, y2: g0.y, gearId: 0 },
        { x1: 466, y1: 170, x2: g2.x, y2: g2.y, gearId: 2 },
        { x1: g1.x, y1: g1.y, x2: t0x, y2: t0y, gearId: 1 },
        { x1: g3.x, y1: g3.y, x2: t1x, y2: t1y, gearId: 3 },
        { x1: p1x, y1: p1y, x2: 874, y2: 314, gearId: null },
        { x1: 912, y1: 314, x2: t2x, y2: t2y, gearId: null },
      ],
      scopes: [
        {
          id: 'T0',
          label: 'T0',
          x: t0x,
          y: t0y,
          prismX: p0x,
          prismY: p0y,
          angle: normDeg(angleBetween(t0x, t0y, p0x, p0y) - 28),
          targetBearing: normDeg(angleBetween(t0x, t0y, p0x, p0y)),
          spanMeters: Math.round(dist(t0x, t0y, p0x, p0y) * 0.36),
          locked: false,
          wasLocked: false,
        },
        {
          id: 'T1',
          label: 'T1',
          x: t1x,
          y: t1y,
          prismX: p1x,
          prismY: p1y,
          angle: normDeg(angleBetween(t1x, t1y, p1x, p1y) + 34),
          targetBearing: normDeg(angleBetween(t1x, t1y, p1x, p1y)),
          spanMeters: Math.round(dist(t1x, t1y, p1x, p1y) * 0.36),
          locked: false,
          wasLocked: false,
        },
        {
          id: 'T2',
          label: 'T2',
          x: t2x,
          y: t2y,
          prismX: p2x,
          prismY: p2y,
          angle: normDeg(angleBetween(t2x, t2y, p2x, p2y) - 32),
          targetBearing: normDeg(angleBetween(t2x, t2y, p2x, p2y)),
          spanMeters: Math.round(dist(t2x, t2y, p2x, p2y) * 0.36),
          locked: false,
          wasLocked: false,
        },
      ],
      viaducts: [
        {
          id: 'V0',
          scopeIdx: 0,
          sourceBasinIdx: 0,
          destBasinIdx: -1,
          requiredGears: [0, 1],
          flowCapacity: 13.5,
          active: false,
          wasActive: false,
          flowRate: 0,
        },
        {
          id: 'V1',
          scopeIdx: 1,
          sourceBasinIdx: 1,
          destBasinIdx: 2,
          requiredGears: [2, 3],
          flowCapacity: 14.5,
          active: false,
          wasActive: false,
          flowRate: 0,
        },
        {
          id: 'V2',
          scopeIdx: 2,
          sourceBasinIdx: 2,
          destBasinIdx: -1,
          requiredGears: [],
          flowCapacity: 18.5,
          active: false,
          wasActive: false,
          flowRate: 0,
        },
      ],
      riceClusters: [
        [45, 195], [148, 192], [320, 178], [585, 224], [85, 455], [220, 464],
        [478, 465], [888, 222], [1142, 412], [1222, 398],
      ],
    };
  }

  // Global Game State
  const state = {
    mode: 'title', // 'title' | 'playing' | 'clear' | 'breach'
    stageIndex: 0,
    clearedStages: [false, false, false],
    stage: null,
    integrity: 100,
    elapsed: 0,
    squallIntensity: 0,
    lastOverflowSound: 0,
    selectedScopeIdx: 0,
    selectedGearIdx: 0,
    usedClutch: false,
    drag: null, // { type: 'scope'|'gear', idx, lastAngle, prevTime }
    hover: null, // { type, idx }
    keys: new Set(),
    particles: [],
    rain: [],
    mist: [],
    time: 0,
  };

  // Ambient Atmosphere Setup
  function initAtmosphere() {
    state.rain = [];
    for (let i = 0; i < 150; i++) {
      state.rain.push({
        x: Math.random() * (LOGICAL_W + 240) - 120,
        y: Math.random() * LOGICAL_H,
        len: 14 + Math.random() * 22,
        speed: 480 + Math.random() * 280,
        alpha: 0.14 + Math.random() * 0.22,
      });
    }
    state.mist = [];
    for (let i = 0; i < 10; i++) {
      state.mist.push({
        x: Math.random() * LOGICAL_W,
        y: 260 + Math.random() * 340,
        rx: 130 + Math.random() * 190,
        ry: 34 + Math.random() * 44,
        speed: 8 + Math.random() * 14,
        alpha: 0.05 + Math.random() * 0.06,
      });
    }
  }

  // Attach explicit position, shape, state, and reset snapshot to every interactive part
  function attachInteractiveMeta(st) {
    for (const g of st.gears) {
      g.pos = { x: g.x, y: g.y };
      g.shape = { kind: 'gear-ring', radius: g.radius, outerR: g.radius + 7, teeth: g.teeth };
      g.state = 'idle';
      g.reset = { angle: g.angle, vel: 0, aligned: false, wasAligned: false, flash: 0, state: 'idle' };
    }
    for (const s of st.scopes) {
      s.pos = { x: s.x, y: s.y };
      s.prismPos = { x: s.prismX, y: s.prismY };
      s.shape = { kind: 'theodolite-scope', radius: 38, barrelLen: 34, prismRadius: 18 };
      s.state = 'unlocked';
      s.reset = { angle: s.angle, locked: false, wasLocked: false, state: 'unlocked' };
    }
    for (const b of st.basins) {
      b.pos = { x: b.x, y: b.y };
      b.shape = { kind: 'paddy-basin', w: b.w, h: b.h };
      b.state = 'filling';
      b.reset = { level: b.level, overflowing: false, state: 'filling' };
    }
    for (const v of st.viaducts) {
      const s = st.scopes[v.scopeIdx];
      v.pos = { x1: s.x, y1: s.y, x2: s.prismX, y2: s.prismY };
      v.shape = { kind: 'laser-viaduct', width: 20, spanMeters: s.spanMeters };
      v.state = 'standby';
      v.reset = { active: false, wasActive: false, flowRate: 0, state: 'standby' };
    }
    st.reservoir.pos = { x: st.reservoir.x, y: st.reservoir.y };
    st.reservoir.shape = { kind: 'valley-reservoir', w: st.reservoir.w, h: st.reservoir.h };
    st.reservoir.state = 'collecting';
    st.reservoir.reset = { level: 0, state: 'collecting' };
    if (st.hasClutch && st.clutchPos) {
      st.clutch = {
        id: 'CLUTCH',
        pos: { x: st.clutchPos.x, y: st.clutchPos.y },
        shape: { kind: 'clutch-lever', radius: 28 },
        state: 'engaged',
        reset: { engaged: true, state: 'engaged' },
      };
    }
    return st;
  }

  function resetInteractiveParts(st) {
    for (const g of st.gears) {
      g.angle = g.reset.angle;
      g.vel = g.reset.vel;
      g.aligned = g.reset.aligned;
      g.wasAligned = g.reset.wasAligned;
      g.flash = g.reset.flash;
      g.state = g.reset.state;
    }
    for (const s of st.scopes) {
      s.angle = s.reset.angle;
      s.locked = s.reset.locked;
      s.wasLocked = s.reset.wasLocked;
      s.state = s.reset.state;
    }
    for (const b of st.basins) {
      b.level = b.reset.level;
      b.overflowing = b.reset.overflowing;
      b.state = b.reset.state;
    }
    for (const v of st.viaducts) {
      v.active = v.reset.active;
      v.wasActive = v.reset.wasActive;
      v.flowRate = v.reset.flowRate;
      v.state = v.reset.state;
    }
    st.reservoir.level = st.reservoir.reset.level;
    st.reservoir.state = st.reservoir.reset.state;
    if (st.clutch) {
      st.clutchEngaged = st.clutch.reset.engaged;
      st.clutch.state = st.clutch.reset.state;
    }
    if (typeof st.firstHintDone === 'boolean') st.firstHintDone = false;
    if (st.level2Rules) st.squallPhase = 'calm';
  }

  function loadStage(index) {
    state.stageIndex = clamp(index, 0, 2);
    state.stage = attachInteractiveMeta(buildStage(state.stageIndex));
    state.stage.gears.forEach((g) => {
      g.vel = 0;
      g.aligned = false;
      g.wasAligned = false;
      g.flash = 0;
    });
    state.integrity = 100;
    state.elapsed = 0;
    state.squallIntensity = 0;
    state.selectedScopeIdx = 0;
    state.selectedGearIdx = 0;
    state.usedClutch = false;
    state.drag = null;
    state.keys.clear();
    state.particles = [];

    stageTitleEl.textContent = state.stage.name;
    stageTabs.forEach((tab, i) => {
      tab.classList.toggle('active', i === state.stageIndex);
      tab.classList.toggle('cleared', state.clearedStages[i]);
    });

    clutchBtn.classList.toggle('hidden', !state.stage.hasClutch);
    updateClutchButton();
    evaluateMechanisms(false);
    updateHud();
  }

  function updateClutchButton() {
    if (!state.stage || !state.stage.hasClutch) return;
    const on = state.stage.clutchEngaged;
    clutchBtn.textContent = on ? 'CLUTCH: ON' : 'CLUTCH: OFF';
    clutchBtn.classList.toggle('engaged', on);
    clutchBtn.classList.toggle('disengaged', !on);
    clutchBtn.setAttribute('aria-pressed', String(on));
  }

  function toggleClutch() {
    if (!state.stage || !state.stage.hasClutch || state.mode !== 'playing') return;
    state.stage.clutchEngaged = !state.stage.clutchEngaged;
    if (state.stage.clutch) {
      state.stage.clutch.state = state.stage.clutchEngaged ? 'engaged' : 'disengaged';
    }
    if (!state.stage.clutchEngaged) state.usedClutch = true;
    updateClutchButton();
    audio.clutchFlip(state.stage.clutchEngaged);
    spawnSparkBurst(state.stage.clutchPos.x, state.stage.clutchPos.y, '#f4ca6c', 12);
  }

  // Coupled Gear Propagation via Graph Traversal
  function getGearComponent(startIdx) {
    const visited = new Set([startIdx]);
    const queue = [{ idx: startIdx, ratio: 1 }];
    const result = [];
    while (queue.length > 0) {
      const curr = queue.shift();
      result.push(curr);
      const gCurr = state.stage.gears[curr.idx];
      for (const link of state.stage.links) {
        if (link.clutch && !state.stage.clutchEngaged) continue;
        let nextIdx = -1;
        if (link.a === curr.idx) nextIdx = link.b;
        else if (link.b === curr.idx) nextIdx = link.a;
        if (nextIdx !== -1 && !visited.has(nextIdx)) {
          visited.add(nextIdx);
          const gNext = state.stage.gears[nextIdx];
          queue.push({
            idx: nextIdx,
            ratio: -curr.ratio * (gCurr.teeth / gNext.teeth),
          });
        }
      }
    }
    return result;
  }

  function applyGearDelta(driverIdx, deltaDeg, instVel = null) {
    const comp = getGearComponent(driverIdx);
    const gears = state.stage.gears;
    for (const item of comp) {
      const g = gears[item.idx];
      g.angle = normDeg(g.angle + deltaDeg * item.ratio);
      if (instVel !== null) {
        g.vel = clamp(instVel * item.ratio, -240, 240);
      }
    }
    // Emit subtle meshing sparks when turning briskly
    if (Math.abs(deltaDeg) > 1.2) {
      audio.gearTick(Math.abs(deltaDeg) * 0.16);
      for (const link of state.stage.links) {
        if (link.clutch && !state.stage.clutchEngaged) continue;
        if (comp.some((c) => c.idx === link.a)) {
          const ga = gears[link.a];
          const gb = gears[link.b];
          const mx = (ga.x * gb.radius + gb.x * ga.radius) / (ga.radius + gb.radius);
          const my = (ga.y * gb.radius + gb.y * ga.radius) / (ga.radius + gb.radius);
          if (Math.random() < 0.35) {
            state.particles.push({
              x: mx + (Math.random() - 0.5) * 6,
              y: my + (Math.random() - 0.5) * 6,
              vx: (Math.random() - 0.5) * 55,
              vy: (Math.random() - 0.5) * 55 - 12,
              life: 0.32,
              maxLife: 0.32,
              r: 2.2,
              color: '#ffe08a',
            });
          }
        }
      }
    }
  }

  function isGearAligned(gear) {
    return gear.targetBearings.every((tb) =>
      gear.notchOffsets.some((no) => Math.abs(diffDeg(gear.angle + no, tb)) <= NOTCH_ALIGN_TOL),
    );
  }

  function spawnSparkBurst(x, y, color, count = 14) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = 45 + Math.random() * 115;
      state.particles.push({
        x,
        y,
        vx: Math.cos(a) * spd,
        vy: Math.sin(a) * spd,
        life: 0.45 + Math.random() * 0.25,
        maxLife: 0.7,
        r: 2 + Math.random() * 2.5,
        color,
      });
    }
  }

  function evaluateMechanisms(allowAudio = true) {
    const st = state.stage;
    // Scopes
    for (let i = 0; i < st.scopes.length; i++) {
      const s = st.scopes[i];
      s.locked = Math.abs(diffDeg(s.angle, s.targetBearing)) <= SCOPE_LOCK_TOL;
      s.state = s.locked ? 'locked' : 'unlocked';
      if (s.locked && !s.wasLocked && allowAudio) {
        s.angle = s.targetBearing;
        audio.scopeLock();
        spawnSparkBurst(s.prismX, s.prismY, '#f8d884', 18);
      }
      if (i === 0 && s.locked && st.calmStarter) {
        st.firstHintDone = true;
      }
      s.wasLocked = s.locked;
    }
    // Gears
    for (const g of st.gears) {
      g.aligned = isGearAligned(g);
      g.state = g.aligned ? 'aligned' : Math.abs(g.vel) > 0.5 ? 'spinning' : 'idle';
      if (g.aligned && !g.wasAligned && allowAudio) {
        g.flash = 1;
        audio.notchAlign();
        spawnSparkBurst(g.x, g.y, '#36d09d', 12);
      }
      g.wasAligned = g.aligned;
    }
    // Viaducts
    for (const v of st.viaducts) {
      const scope = st.scopes[v.scopeIdx];
      const gearsOk = st.calmStarter ? true : v.requiredGears.every((gi) => st.gears[gi].aligned);
      v.active = scope.locked && gearsOk;
      v.state = v.active ? 'flowing' : scope.locked ? 'laser-locked' : 'standby';
      if (v.active && !v.wasActive && allowAudio) {
        audio.viaductOpen();
        spawnSparkBurst((scope.x + scope.prismX) * 0.5, (scope.y + scope.prismY) * 0.5, '#4cc9f0', 22);
      }
      v.wasActive = v.active;
    }
  }

  // Coordinate Conversion: map pointer through canvas bounding rect -> 960x540 logical -> world coords
  function clientToLogical(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const lx = ((clientX - rect.left) / rect.width) * LOGICAL_W;
    const ly = ((clientY - rect.top) / rect.height) * LOGICAL_H;
    return {
      x: lx / WORLD_SCALE,
      y: ly / WORLD_SCALE,
    };
  }

  function hitTest(x, y) {
    const st = state.stage;
    // Check clutch button first on Stage 3
    if (st.hasClutch && st.clutchPos && dist(x, y, st.clutchPos.x, st.clutchPos.y) <= 28) {
      return { type: 'clutch', idx: 0 };
    }
    // Scopes (generous hit area including barrel)
    for (let i = st.scopes.length - 1; i >= 0; i--) {
      const s = st.scopes[i];
      if (dist(x, y, s.x, s.y) <= 38) {
        return { type: 'scope', idx: i };
      }
    }
    // Gears
    for (let i = st.gears.length - 1; i >= 0; i--) {
      const g = st.gears[i];
      if (dist(x, y, g.x, g.y) <= g.radius + 14) {
        return { type: 'gear', idx: i };
      }
    }
    return null;
  }

  // Shared action: set theodolite transit angle from a survey point (used by both pointer & keyboard)
  function setTheodoliteAngle(scopeIdx, angleDeg) {
    const st = state.stage;
    if (!st || !st.scopes[scopeIdx]) return;
    const s = st.scopes[scopeIdx];
    const next = normDeg(angleDeg);
    s.angle = Math.abs(diffDeg(next, s.targetBearing)) <= SCOPE_LOCK_TOL ? s.targetBearing : next;
    evaluateMechanisms(true);
  }

  function clearHeldInput() {
    state.keys.clear();
    if (state.drag) endDrag();
  }

  // Pointer Events
  canvas.addEventListener('pointerdown', (e) => {
    audio.unlock();
    if (state.mode !== 'playing') return;
    const p = clientToLogical(e.clientX, e.clientY);
    const hit = hitTest(p.x, p.y);
    if (!hit) return;

    if (hit.type === 'clutch') {
      toggleClutch();
      return;
    }

    canvas.setPointerCapture(e.pointerId);
    if (hit.type === 'scope') {
      state.selectedScopeIdx = hit.idx;
      const s = state.stage.scopes[hit.idx];
      state.drag = { type: 'scope', idx: hit.idx };
      // Immediate aim through shared action if user grabs outside tiny center
      if (dist(p.x, p.y, s.x, s.y) > 8) {
        setTheodoliteAngle(hit.idx, angleBetween(s.x, s.y, p.x, p.y));
      }
      canvas.style.cursor = 'grabbing';
    } else if (hit.type === 'gear') {
      state.selectedGearIdx = hit.idx;
      const g = state.stage.gears[hit.idx];
      g.vel = 0;
      state.drag = {
        type: 'gear',
        idx: hit.idx,
        lastAngle: angleBetween(g.x, g.y, p.x, p.y),
        lastX: p.x,
        lastTime: performance.now(),
        smoothVel: 0,
      };
      canvas.style.cursor = 'grabbing';
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = clientToLogical(e.clientX, e.clientY);
    if (!state.drag) {
      if (state.mode === 'playing') {
        state.hover = hitTest(p.x, p.y);
        canvas.style.cursor = state.hover ? (state.hover.type === 'clutch' ? 'pointer' : 'grab') : 'default';
      } else {
        state.hover = null;
        canvas.style.cursor = 'default';
      }
      return;
    }

    if (state.drag.type === 'scope') {
      const s = state.stage.scopes[state.drag.idx];
      setTheodoliteAngle(state.drag.idx, angleBetween(s.x, s.y, p.x, p.y));
    } else if (state.drag.type === 'gear') {
      const g = state.stage.gears[state.drag.idx];
      const curAngle = angleBetween(g.x, g.y, p.x, p.y);
      let dAng = diffDeg(curAngle, state.drag.lastAngle);
      // Fallback for dragging straight across center
      if (dist(p.x, p.y, g.x, g.y) < 12) {
        dAng = (p.x - state.drag.lastX) * 1.1;
      }
      const now = performance.now();
      const dt = Math.max(0.008, (now - state.drag.lastTime) / 1000);
      state.drag.smoothVel = state.drag.smoothVel * 0.55 + (dAng / dt) * 0.45;
      state.drag.lastAngle = curAngle;
      state.drag.lastX = p.x;
      state.drag.lastTime = now;
      applyGearDelta(state.drag.idx, dAng, 0);
      evaluateMechanisms(true);
    }
  });

  function endDrag() {
    if (state.drag && state.drag.type === 'gear') {
      const releaseVel = clamp(state.drag.smoothVel || 0, -210, 210);
      applyGearDelta(state.drag.idx, 0, releaseVel);
    }
    state.drag = null;
    canvas.style.cursor = state.hover ? 'grab' : 'default';
  }

  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  canvas.addEventListener(
    'wheel',
    (e) => {
      if (state.mode !== 'playing') return;
      audio.unlock();
      const p = clientToLogical(e.clientX, e.clientY);
      const hit = hitTest(p.x, p.y);
      if (!hit) return;
      e.preventDefault();
      const dir = Math.sign(e.deltaY);
      if (hit.type === 'scope') {
        state.selectedScopeIdx = hit.idx;
        const s = state.stage.scopes[hit.idx];
        setTheodoliteAngle(hit.idx, s.angle + dir * 2.2);
      } else if (hit.type === 'gear') {
        state.selectedGearIdx = hit.idx;
        applyGearDelta(hit.idx, dir * 10, dir * 48);
        evaluateMechanisms(true);
      }
    },
    { passive: false },
  );

  // Keyboard Events
  window.addEventListener('keydown', (e) => {
    const key = e.key.toLowerCase();
    if (['arrowleft', 'arrowright', 'tab', ' '].includes(key)) {
      e.preventDefault();
    }
    state.keys.add(key);

    if (key === 'enter' || key === ' ') {
      if (state.mode === 'title') {
        startGame();
        return;
      }
      if (state.mode === 'clear') {
        advanceAfterClear();
        return;
      }
      if (state.mode === 'breach') {
        restartStage();
        return;
      }
    }

    if (key === 'm') {
      toggleMute();
    } else if (key === 'h' || key === '?') {
      toggleNotes();
    } else if (key === 'r' && state.mode !== 'title') {
      restartStage();
    } else if (key === 'c' && state.mode === 'playing') {
      toggleClutch();
    } else if (key === 'tab' && state.mode === 'playing') {
      state.selectedScopeIdx = (state.selectedScopeIdx + 1) % state.stage.scopes.length;
      state.selectedGearIdx = (state.selectedGearIdx + 1) % state.stage.gears.length;
    } else if ((key === '1' || key === '2' || key === '3') && state.mode === 'playing') {
      const idx = Number(key) - 1;
      if (idx < state.stage.scopes.length) state.selectedScopeIdx = idx;
      if (idx < state.stage.gears.length) state.selectedGearIdx = idx;
    }
  });

  window.addEventListener('keyup', (e) => {
    state.keys.delete(e.key.toLowerCase());
  });

  window.addEventListener('blur', clearHeldInput);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearHeldInput();
  });

  // UI Button Listeners
  function startGame() {
    audio.unlock();
    titleOverlay.classList.add('hidden');
    resultOverlay.classList.add('hidden');
    notesOverlay.classList.add('hidden');
    topHud.classList.remove('hidden');
    bottomHud.classList.remove('hidden');
    state.mode = 'playing';
    loadStage(state.stageIndex);
    audio.playTone(440, 0.22, 'sine', 0.05, 587.33);
  }

  function restartStage() {
    audio.unlock();
    resultOverlay.classList.add('hidden');
    state.mode = 'playing';
    resetInteractiveParts(state.stage);
    state.integrity = 100;
    state.elapsed = 0;
    state.squallIntensity = 0;
    state.selectedScopeIdx = 0;
    state.selectedGearIdx = 0;
    state.usedClutch = false;
    state.drag = null;
    state.keys.clear();
    state.particles = [];
    updateClutchButton();
    evaluateMechanisms(false);
    updateHud();
  }

  function advanceAfterClear() {
    audio.unlock();
    resultOverlay.classList.add('hidden');
    const bothCleared = state.clearedStages[0] && state.clearedStages[1];
    if ((bothCleared && state.stageIndex === 1) || state.stageIndex === 2) {
      // Play Again restores the Level 1 tutorial cleanly
      state.clearedStages = [false, false, false];
      state.mode = 'playing';
      loadStage(0);
      return;
    }
    const next = (state.stageIndex + 1) % 3;
    state.mode = 'playing';
    loadStage(next);
  }

  function toggleMute() {
    audio.unlock();
    audio.muted = !audio.muted;
    muteBtn.textContent = audio.muted ? '✕' : '♪';
    muteBtn.setAttribute('aria-pressed', String(audio.muted));
  }

  function toggleNotes(forceState) {
    const show = typeof forceState === 'boolean' ? forceState : notesOverlay.classList.contains('hidden');
    notesOverlay.classList.toggle('hidden', !show);
    notesBtn.setAttribute('aria-expanded', String(show));
  }

  startBtn.addEventListener('click', startGame);
  restartBtn.addEventListener('click', restartStage);
  retryResultBtn.addEventListener('click', restartStage);
  nextResultBtn.addEventListener('click', advanceAfterClear);
  muteBtn.addEventListener('click', toggleMute);
  clutchBtn.addEventListener('click', toggleClutch);
  notesBtn.addEventListener('click', () => toggleNotes());
  closeNotesBtn.addEventListener('click', () => toggleNotes(false));

  stageTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      audio.unlock();
      const idx = Number(tab.dataset.stage);
      resultOverlay.classList.add('hidden');
      state.mode = 'playing';
      loadStage(idx);
    });
  });

  // Responsive HiDPI Canvas Sizing (960x540 logical backing scaled into world 1280x720)
  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(LOGICAL_W * dpr);
    canvas.height = Math.round(LOGICAL_H * dpr);
    ctx.setTransform(dpr * WORLD_SCALE, 0, 0, dpr * WORLD_SCALE, 0, 0);
  }
  window.addEventListener('resize', resizeCanvas);
  resizeCanvas();

  // Simulation Update
  function update(dt) {
    state.time += dt;
    const st = state.stage;

    // Atmosphere (rain + chasm mist) always animates for lush live background
    const rainFactor = state.mode === 'playing' ? 1 + state.squallIntensity * 0.85 : 0.72;
    for (const r of state.rain) {
      r.x -= r.speed * 0.24 * dt * rainFactor;
      r.y += r.speed * dt * rainFactor;
      if (r.y > LOGICAL_H + 30 || r.x < -140) {
        r.x = Math.random() * (LOGICAL_W + 280) - 40;
        r.y = -20 - Math.random() * 60;
      }
    }
    for (const m of state.mist) {
      m.x += m.speed * dt;
      if (m.x - m.rx > LOGICAL_W + 80) m.x = -m.rx - 40;
    }

    // Gentle idle animation on title screen
    if (state.mode === 'title') {
      for (const g of st.gears) {
        g.flash = Math.max(0, g.flash - dt * 2.2);
      }
      const idleVel = Math.sin(state.time * 0.55) * 14;
      applyGearDelta(0, idleVel * dt, null);
      return;
    }

    if (state.mode !== 'playing') {
      updateParticles(dt);
      return;
    }

    state.elapsed += dt;

    // Keyboard controls (same shared theodolite action as pointer)
    const scope = st.scopes[state.selectedScopeIdx];
    const aimSpeed = 48;
    if (state.keys.has('arrowleft') || state.keys.has('a')) {
      setTheodoliteAngle(state.selectedScopeIdx, scope.angle - aimSpeed * dt);
    }
    if (state.keys.has('arrowright') || state.keys.has('d')) {
      setTheodoliteAngle(state.selectedScopeIdx, scope.angle + aimSpeed * dt);
    }
    if (state.keys.has('q')) {
      applyGearDelta(state.selectedGearIdx, -92 * dt, -92);
      evaluateMechanisms(true);
    } else if (state.keys.has('e')) {
      applyGearDelta(state.selectedGearIdx, 92 * dt, 92);
      evaluateMechanisms(true);
    }

    // Coupled gear angular momentum & damping + gentle detent snap
    if (!state.drag || state.drag.type !== 'gear') {
      const processed = new Set();
      for (let i = 0; i < st.gears.length; i++) {
        if (processed.has(i)) continue;
        const comp = getGearComponent(i);
        comp.forEach((c) => processed.add(c.idx));
        const driver = st.gears[i];
        if (Math.abs(driver.vel) > 0.25) {
          applyGearDelta(i, driver.vel * dt, null);
          const damping = Math.exp(-3.4 * dt);
          for (const c of comp) {
            st.gears[c.idx].vel *= damping;
            if (Math.abs(st.gears[c.idx].vel) < 0.35) st.gears[c.idx].vel = 0;
          }
        } else {
          // Soft magnetic detent toward exact alignment when nearly stopped
          const err = diffDeg(driver.angle, driver.solvedAngle);
          if (Math.abs(err) > 0.15 && Math.abs(err) <= DETENT_TOL) {
            applyGearDelta(i, -err * Math.min(1, dt * 8.5), null);
          }
        }
      }
      evaluateMechanisms(true);
    }

    for (const g of st.gears) {
      g.flash = Math.max(0, g.flash - dt * 2.2);
    }

    // Level 1 mechanic inside update(): project line from first survey point across the gap
    // and test perpendicular offset at both bridge anchors (only tutorial constraint on Stage I).
    if (st.calmStarter && st.scopes.length > 0) {
      const s0 = st.scopes[0];
      const rad = s0.angle * DEG;
      const dirX = Math.cos(rad);
      const dirY = Math.sin(rad);
      // Two bridge anchors: near chasm abutment & far prism pier
      const anchorA = { x: s0.x + (s0.prismX - s0.x) * 0.08, y: s0.y + (s0.prismY - s0.y) * 0.08 };
      const anchorB = { x: s0.prismX, y: s0.prismY };
      const projT = (anchorB.x - s0.x) * dirX + (anchorB.y - s0.y) * dirY;
      const offsetA = Math.abs((anchorA.x - s0.x) * -dirY + (anchorA.y - s0.y) * dirX);
      const offsetB = Math.abs((anchorB.x - s0.x) * -dirY + (anchorB.y - s0.y) * dirX);
      const anchorTol = 18;
      const aligned = projT > 0 && offsetA <= anchorTol && offsetB <= anchorTol;
      s0.proj = { anchorA, anchorB, projT, offsetA, offsetB, aligned };
      s0.locked = aligned;
      s0.state = aligned ? 'locked' : 'unlocked';
      if (aligned) {
        s0.angle = s0.targetBearing;
        st.firstHintDone = true;
      }
      const v0 = st.viaducts[0];
      if (v0) {
        v0.active = s0.locked;
        v0.state = v0.active ? 'flowing' : 'standby';
      }
    }

    // Monsoon squall wave (kept inactive on calm guided starter stage)
    let rainMultiplier = 1;
    if (st.calmStarter) {
      state.squallIntensity = 0;
    } else if (st.level2Rules) {
      const r = st.level2Rules;
      const t = state.elapsed % r.cyclePeriodSec;
      if (t < r.warningStartSec) {
        st.squallPhase = 'calm';
        state.squallIntensity = 0;
        rainMultiplier = 1;
      } else if (t < r.activeStartSec) {
        st.squallPhase = 'warning';
        state.squallIntensity = 0.25;
        rainMultiplier = 1;
      } else if (t < r.recoveryStartSec) {
        st.squallPhase = 'active';
        state.squallIntensity = 1;
        rainMultiplier = r.allowOverflowBreach ? r.squallSurgeMultiplier : 1;
      } else {
        st.squallPhase = 'recovery';
        state.squallIntensity = 0;
        rainMultiplier = r.recoveryMultiplier;
      }
    } else {
      const wave = Math.sin((state.elapsed / st.squallPeriod) * Math.PI * 2 - Math.PI * 0.5);
      state.squallIntensity = wave > 0.45 ? (wave - 0.45) / 0.55 : 0;
      rainMultiplier = 1 + state.squallIntensity * (st.squallStrength - 1);
    }

    // Rain inflow into terrace basins
    for (const b of st.basins) {
      b.level += st.rainRate * b.inflowScale * rainMultiplier * dt;
    }

    // Viaduct water transport
    let totalFlow = 0;
    for (const v of st.viaducts) {
      v.flowRate = 0;
      if (!v.active) continue;
      const src = st.basins[v.sourceBasinIdx];
      if (src.level <= 0.4) continue;
      const headBoost = 0.72 + (src.level / 100) * 0.65;
      const flow = Math.min(src.level * 1.4, v.flowCapacity * headBoost);
      const moved = flow * dt;
      src.level = Math.max(0, src.level - moved);
      v.flowRate = flow;
      totalFlow += flow;
      if (v.destBasinIdx === -1) {
        st.reservoir.level = clamp(st.reservoir.level + moved * st.reservoirRateScale, 0, 100);
        if (Math.random() < 0.45) {
          const s = st.scopes[v.scopeIdx];
          state.particles.push({
            x: s.prismX + (Math.random() - 0.5) * 18,
            y: s.prismY + 6,
            vx: (Math.random() - 0.5) * 38,
            vy: -24 - Math.random() * 44,
            life: 0.45,
            maxLife: 0.45,
            r: 2.2 + Math.random() * 2,
            color: '#9ee8ff',
          });
        }
      } else {
        st.basins[v.destBasinIdx].level += moved * 0.96;
      }
    }

    // Overflow & Integrity check (later hazard kept inactive on calm guided starter stage)
    let anyOverflow = false;
    for (const b of st.basins) {
      if (st.calmStarter) {
        b.level = Math.min(b.level, 92);
        b.overflowing = false;
        continue;
      }
      if (b.level >= 100) {
        b.level = 100;
        b.overflowing = true;
        anyOverflow = true;
        state.integrity = Math.max(0, state.integrity - (st.level2Rules ? st.level2Rules.integrityDrainPerSec : 8.5) * dt);
        if (Math.random() < 0.75) {
          state.particles.push({
            x: b.x + b.w * (0.2 + Math.random() * 0.6),
            y: b.y + b.h,
            vx: (Math.random() - 0.5) * 32,
            vy: 60 + Math.random() * 75,
            life: 0.55,
            maxLife: 0.55,
            r: 2.5 + Math.random() * 2.5,
            color: '#d8f6ff',
          });
        }
      } else {
        b.overflowing = false;
      }
    }

    if (anyOverflow && state.time - state.lastOverflowSound > 0.85) {
      state.lastOverflowSound = state.time;
      audio.overflowPulse();
    }

    updateParticles(dt);

    // Win / Loss Checks (require every mandatory condition on Level 2; freeze readout on completion/breach)
    const allMandatoryMet = st.level2Rules
      ? st.reservoir.level >= st.reservoirTarget &&
        state.integrity > 0 &&
        state.elapsed <= st.level2Rules.timeLimitSec &&
        st.scopes.every((s) => s.locked) &&
        st.gears.every((g) => g.aligned) &&
        st.viaducts.every((v) => v.active)
      : st.reservoir.level >= st.reservoirTarget;

    if (allMandatoryMet) {
      st.reservoir.level = st.reservoirTarget;
      state.clearedStages[state.stageIndex] = true;
      stageTabs[state.stageIndex].classList.add('cleared');
      state.mode = 'clear';
      updateHud(totalFlow, anyOverflow);
      audio.stageClear();
      showResult(true);
      return;
    } else if (st.level2Rules && state.elapsed >= st.level2Rules.timeLimitSec) {
      state.mode = 'breach';
      updateHud(totalFlow, anyOverflow);
      showResult(false);
      return;
    } else if (state.integrity <= 0) {
      state.integrity = 0;
      state.mode = 'breach';
      updateHud(totalFlow, anyOverflow);
      showResult(false);
      return;
    }

    updateHud(totalFlow, anyOverflow);
  }

  function updateParticles(dt) {
    for (let i = state.particles.length - 1; i >= 0; i--) {
      const p = state.particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 120 * dt;
      p.life -= dt;
      if (p.life <= 0) state.particles.splice(i, 1);
    }
  }

  function showResult(cleared) {
    resultOverlay.classList.remove('hidden');
    if (cleared) {
      const bothCleared = state.clearedStages[0] && state.clearedStages[1];
      resultEyebrow.textContent =
        bothCleared
          ? 'FINAL VICTORY · BOTH STAGES CLEARED'
          : state.stageIndex === 2
            ? 'ALL HILLSIDE TERRACES STABILIZED'
            : 'VALLEY RESERVOIR STABILIZED';
      resultTitle.textContent = bothCleared && state.stageIndex === 1 ? 'FINAL VICTORY' : state.stageIndex === 2 ? 'MONSOON MASTERED' : 'TERRACE CLEARED';
      resultTitle.className = 'result-title clear';
      const coupledNote =
        state.stage.hasClutch && !state.usedClutch
          ? ' Solved in pure coupled harmonic resonance!'
          : ' Straight transit viaducts carried storm runoff safely down the hydraulic head.';
      resultText.textContent = `${state.stage.name} drained cleanly with ${Math.round(state.integrity)}% embankment integrity.${coupledNote}`;
      resultStats.innerHTML = `
        <div class="stat-box"><span class="k">TIME</span><span class="v">${state.elapsed.toFixed(1)}s</span></div>
        <div class="stat-box"><span class="k">INTEGRITY</span><span class="v">${Math.round(state.integrity)}%</span></div>
        <div class="stat-box"><span class="k">HEAD Δh</span><span class="v">${state.stage.headMeters} m</span></div>
      `;
      nextResultBtn.textContent =
        (bothCleared && state.stageIndex === 1) || state.stageIndex === 2
          ? 'PLAY AGAIN →'
          : 'NEXT TERRACE →';
      nextResultBtn.classList.remove('hidden');
    } else {
      resultEyebrow.textContent = 'EMBANKMENT OVERFLOW BREACH';
      resultTitle.textContent = 'TERRACE BREACHED';
      resultTitle.className = 'result-title breach';
      resultText.textContent =
        'Monsoon runoff crested over a paddy basin before the laser viaduct and coupled sluice gears aligned. Lock the transit scope onto the far prism and match the emerald gear ticks to drain early.';
      resultStats.innerHTML = `
        <div class="stat-box"><span class="k">RESERVOIR</span><span class="v">${Math.round(state.stage.reservoir.level)}%</span></div>
        <div class="stat-box"><span class="k">TIME</span><span class="v">${state.elapsed.toFixed(1)}s</span></div>
        <div class="stat-box"><span class="k">SCOPES</span><span class="v">${state.stage.scopes.filter((s) => s.locked).length}/${state.stage.scopes.length}</span></div>
      `;
      nextResultBtn.classList.add('hidden');
    }
  }

  function updateHud(totalFlow = 0, anyOverflow = false) {
    const st = state.stage;
    const scope = st.scopes[state.selectedScopeIdx] || st.scopes[0];
    readAzimuth.textContent = `${normDeg(scope.angle).toFixed(1).padStart(5, '0')}°`;

    // Show gear ratio between selected gear and its first coupled neighbor
    const g = st.gears[state.selectedGearIdx] || st.gears[0];
    let ratioText = `z=${g.teeth}`;
    for (const l of st.links) {
      if (l.a === state.selectedGearIdx || l.b === state.selectedGearIdx) {
        if (l.clutch && !st.clutchEngaged) {
          ratioText = 'DECOUPLED';
          break;
        }
        const other = st.gears[l.a === state.selectedGearIdx ? l.b : l.a];
        const r = -(g.teeth / other.teeth);
        ratioText = `${g.teeth}:${other.teeth} (${r.toFixed(2)}×)`;
        break;
      }
    }
    readRatio.textContent = ratioText;
    readHead.textContent = `${st.headMeters} m`;
    readFlow.textContent = `${totalFlow.toFixed(1)} m³/s`;
    readElapsed.textContent = `${state.elapsed.toFixed(1)}s`;
    readIntegrity.textContent = `${Math.round(state.integrity)}%`;
    readReservoir.textContent = `${Math.round(st.reservoir.level)}%`;
    integrityFill.style.width = `${clamp(state.integrity, 0, 100)}%`;
    reservoirFill.style.width = `${clamp(st.reservoir.level, 0, 100)}%`;

    // Contextual hint banner
    if (anyOverflow) {
      hintBanner.textContent = '⚠ Overflowing paddy! Lock the transit laser and align emerald gear ticks now';
    } else if (st.level2Rules && st.squallPhase === 'warning') {
      hintBanner.textContent = '⚠ SQUALL WARNING: Surge incoming — lock both scopes & align gears!';
    } else if (st.level2Rules && st.squallPhase === 'active') {
      hintBanner.textContent = '⚠ SQUALL ACTIVE: Heavy monsoon runoff — keep viaducts flowing!';
    } else if (st.level2Rules && st.squallPhase === 'recovery') {
      hintBanner.textContent = '✓ RECOVERY WINDOW: Rainfall eased — drain excess runoff';
    } else if (state.squallIntensity > 0.25) {
      hintBanner.textContent = 'Monsoon squall intensifying — keep viaducts locked to sustain runoff drainage';
    } else {
      const unlockedScope = st.scopes.find((s) => !s.locked);
      const unalignedGear = st.gears.find((gr) => !gr.aligned);
      if (unlockedScope && unalignedGear) {
        hintBanner.textContent = `Aim ${unlockedScope.label}: Drag or A/D (←/→) · Spin gear: Drag or Q/E · Retry: R`;
      } else if (unlockedScope) {
        hintBanner.textContent = `Sight ${unlockedScope.label} to prism: Drag scope or A/D (←/→)`;
      } else if (unalignedGear) {
        hintBanner.textContent = `Align sluice notches: Drag gear ring or Q/E`;
      } else {
        hintBanner.textContent = 'All laser viaducts active — draining runoff · R: Retry';
      }
    }
  }

  // Rendering Functions
  function drawSkyAndMountains() {
    const g = ctx.createLinearGradient(0, 0, 0, LOGICAL_H);
    const squallDark = state.squallIntensity * 0.12;
    g.addColorStop(0, `rgb(${Math.round(14 - squallDark * 40)}, ${Math.round(36 - squallDark * 50)}, ${Math.round(46 - squallDark * 40)})`);
    g.addColorStop(0.32, '#224a4c');
    g.addColorStop(0.56, '#3a665a');
    g.addColorStop(0.76, '#233b3c');
    g.addColorStop(1, '#0b181b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

    // Subtle warm monsoon break glow behind ridges
    const sunGrad = ctx.createRadialGradient(840, 170, 20, 840, 170, 390);
    sunGrad.addColorStop(0, 'rgba(244, 202, 108, 0.24)');
    sunGrad.addColorStop(0.45, 'rgba(217, 164, 65, 0.08)');
    sunGrad.addColorStop(1, 'rgba(217, 164, 65, 0)');
    ctx.fillStyle = sunGrad;
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);

    // Atmosphere: soften and dim background behind usable objects for crisp figure-ground contrast
    ctx.save();
    ctx.fillStyle = 'rgba(7, 17, 21, 0.24)';
    ctx.fillRect(0, 0, LOGICAL_W, LOGICAL_H);
    ctx.restore();

    // Distant silhouette mountain range 1 (muted slate-teal)
    ctx.fillStyle = 'rgba(18, 38, 42, 0.78)';
    ctx.beginPath();
    ctx.moveTo(0, 340);
    ctx.lineTo(140, 210);
    ctx.lineTo(290, 240);
    ctx.lineTo(460, 130);
    ctx.lineTo(665, 225);
    ctx.lineTo(845, 118);
    ctx.lineTo(1040, 208);
    ctx.lineTo(1190, 150);
    ctx.lineTo(LOGICAL_W, 196);
    ctx.lineTo(LOGICAL_W, LOGICAL_H);
    ctx.lineTo(0, LOGICAL_H);
    ctx.closePath();
    ctx.fill();

    // Mid-distance misty range 2 (soft low contrast)
    ctx.fillStyle = 'rgba(15, 34, 34, 0.88)';
    ctx.beginPath();
    ctx.moveTo(0, 380);
    ctx.lineTo(210, 240);
    ctx.lineTo(430, 268);
    ctx.lineTo(690, 190);
    ctx.lineTo(930, 250);
    ctx.lineTo(1135, 212);
    ctx.lineTo(LOGICAL_W, 252);
    ctx.lineTo(LOGICAL_W, LOGICAL_H);
    ctx.lineTo(0, LOGICAL_H);
    ctx.closePath();
    ctx.fill();
  }

  function drawChasms(st) {
    for (const poly of st.chasmPolys) {
      ctx.save();
      ctx.beginPath();
      poly.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.closePath();
      const cg = ctx.createLinearGradient(0, 180, 0, LOGICAL_H);
      cg.addColorStop(0, 'rgba(10, 24, 29, 0.55)');
      cg.addColorStop(0.55, 'rgba(7, 17, 21, 0.85)');
      cg.addColorStop(1, 'rgba(4, 10, 13, 0.98)');
      ctx.fillStyle = cg;
      ctx.fill();

      // Subtle vertical mist columns inside chasm
      ctx.clip();
      for (const m of state.mist) {
        const mg = ctx.createRadialGradient(m.x, m.y, 8, m.x, m.y, m.rx);
        mg.addColorStop(0, `rgba(176, 224, 220, ${m.alpha * 1.4})`);
        mg.addColorStop(1, 'rgba(176, 224, 220, 0)');
        ctx.fillStyle = mg;
        ctx.beginPath();
        ctx.ellipse(m.x, m.y, m.rx, m.ry, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawTerraces(st) {
    for (const t of st.terraces) {
      ctx.beginPath();
      t.pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.closePath();
      ctx.fillStyle = t.fill;
      ctx.fill();

      // Subtle carved stone terrace top rim highlight
      ctx.strokeStyle = t.rim;
      ctx.lineWidth = 3;
      ctx.stroke();

      // Contour band lines
      ctx.save();
      ctx.clip();
      ctx.strokeStyle = 'rgba(12, 30, 26, 0.34)';
      ctx.lineWidth = 2;
      for (let y = 210; y < LOGICAL_H; y += 34) {
        ctx.beginPath();
        ctx.moveTo(-20, y + Math.sin(y * 0.05) * 8);
        ctx.quadraticCurveTo(LOGICAL_W * 0.5, y + Math.cos(y * 0.04) * 14, LOGICAL_W + 20, y - 6);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Swaying stylized rice stalk clusters
    ctx.lineWidth = 1.6;
    for (const [cx, cy] of st.riceClusters) {
      const sway = Math.sin(state.time * 2.2 + cx * 0.04) * (3 + state.squallIntensity * 5);
      for (let i = -2; i <= 2; i++) {
        ctx.strokeStyle = i % 2 === 0 ? '#5ec27e' : '#85d68a';
        ctx.beginPath();
        ctx.moveTo(cx + i * 5, cy + 12);
        ctx.quadraticCurveTo(cx + i * 5 + sway * 0.5, cy + 2, cx + i * 5 + sway, cy - 8 - (Math.abs(i) % 2) * 3);
        ctx.stroke();
      }
    }
  }

  function drawStaticFlumes(st) {
    for (const f of st.flumes) {
      // Stone trough base
      ctx.lineCap = 'round';
      ctx.strokeStyle = '#33484a';
      ctx.lineWidth = 20;
      ctx.beginPath();
      ctx.moveTo(f.x1, f.y1);
      ctx.lineTo(f.x2, f.y2);
      ctx.stroke();

      ctx.strokeStyle = '#5c7375';
      ctx.lineWidth = 14;
      ctx.beginPath();
      ctx.moveTo(f.x1, f.y1);
      ctx.lineTo(f.x2, f.y2);
      ctx.stroke();

      // Inner water channel glows when attached gear is aligned (or always for static inlet)
      const active = f.gearId === null || st.gears[f.gearId].aligned;
      ctx.strokeStyle = active ? 'rgba(76, 201, 240, 0.9)' : 'rgba(26, 62, 74, 0.85)';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.moveTo(f.x1, f.y1);
      ctx.lineTo(f.x2, f.y2);
      ctx.stroke();

      if (active) {
        ctx.save();
        ctx.strokeStyle = 'rgba(218, 250, 255, 0.72)';
        ctx.lineWidth = 3;
        ctx.setLineDash([8, 12]);
        ctx.lineDashOffset = -state.time * 48;
        ctx.beginPath();
        ctx.moveTo(f.x1, f.y1);
        ctx.lineTo(f.x2, f.y2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  function drawBasin(b) {
    const pct = clamp(b.level / 100, 0, 1);
    const danger = pct > 0.82;

    // Stone wall enclosure
    ctx.fillStyle = '#203235';
    roundRect(b.x - 5, b.y - 5, b.w + 10, b.h + 10, 10);
    ctx.fill();
    ctx.strokeStyle = danger ? (Math.sin(state.time * 12) > 0 ? '#f06449' : '#f4ca6c') : '#5d7c7a';
    ctx.lineWidth = danger ? 3 : 2;
    ctx.stroke();

    // Inner recessed basin
    ctx.save();
    roundRect(b.x, b.y, b.w, b.h, 7);
    ctx.clip();
    ctx.fillStyle = '#112224';
    ctx.fillRect(b.x, b.y, b.w, b.h);

    // Rising water
    const waterTop = b.y + b.h * (1 - pct);
    const wg = ctx.createLinearGradient(0, waterTop, 0, b.y + b.h);
    if (b.overflowing) {
      wg.addColorStop(0, '#ff8e72');
      wg.addColorStop(1, '#c84b31');
    } else if (danger) {
      wg.addColorStop(0, '#ffd166');
      wg.addColorStop(1, '#2a9d8f');
    } else {
      wg.addColorStop(0, '#62d9f7');
      wg.addColorStop(1, '#186a87');
    }
    ctx.fillStyle = wg;
    ctx.beginPath();
    ctx.moveTo(b.x, b.y + b.h);
    for (let x = 0; x <= b.w; x += 8) {
      const wy = waterTop + Math.sin(state.time * 4.5 + x * 0.08 + b.x) * 2.5;
      ctx.lineTo(b.x + x, wy);
    }
    ctx.lineTo(b.x + b.w, b.y + b.h);
    ctx.closePath();
    ctx.fill();

    // Surface shimmer line
    ctx.strokeStyle = 'rgba(235, 252, 255, 0.72)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x <= b.w; x += 8) {
      const wy = waterTop + Math.sin(state.time * 4.5 + x * 0.08 + b.x) * 2.5;
      if (x === 0) ctx.moveTo(b.x + x, wy);
      else ctx.lineTo(b.x + x, wy);
    }
    ctx.stroke();

    // Raindrop ripple inside water
    if (pct > 0.15) {
      const rx = ((state.time * 38 + b.x) % (b.w - 24)) + b.x + 12;
      const rr = ((state.time * 18) % 14) + 2;
      ctx.strokeStyle = `rgba(255, 255, 255, ${0.35 * (1 - rr / 16)})`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.ellipse(rx, waterTop + 5, rr, rr * 0.35, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // Label & live fill badge
    ctx.font = '700 11px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f4edd8';
    ctx.fillText(`${b.label} · ${Math.round(pct * 100)}%`, b.x + b.w * 0.5, b.y - 11);

    if (b.overflowing) {
      ctx.fillStyle = '#ff8e72';
      ctx.font = '700 11px Consolas, monospace';
      ctx.fillText('OVERFLOW!', b.x + b.w * 0.5, b.y + b.h * 0.5 + 4);
    }
  }

  function drawReservoir(res) {
    const pct = clamp(res.level / 100, 0, 1);
    ctx.fillStyle = '#1b2c2f';
    roundRect(res.x - 8, res.y - 8, res.w + 16, res.h + 16, 12);
    ctx.fill();
    ctx.strokeStyle = '#d9a441';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.save();
    roundRect(res.x, res.y, res.w, res.h, 8);
    ctx.clip();
    ctx.fillStyle = '#0c1c20';
    ctx.fillRect(res.x, res.y, res.w, res.h);

    const waterTop = res.y + res.h * (1 - pct);
    const rg = ctx.createLinearGradient(0, waterTop, 0, res.y + res.h);
    rg.addColorStop(0, '#5de0ff');
    rg.addColorStop(0.55, '#219ebc');
    rg.addColorStop(1, '#10495e');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.moveTo(res.x, res.y + res.h);
    for (let x = 0; x <= res.w; x += 8) {
      const wy = waterTop + Math.sin(state.time * 3.4 + x * 0.06) * 2.8;
      ctx.lineTo(res.x + x, wy);
    }
    ctx.lineTo(res.x + res.w, res.y + res.h);
    ctx.closePath();
    ctx.fill();

    // Graduation depth lines
    ctx.strokeStyle = 'rgba(244, 237, 216, 0.25)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 3; i++) {
      const gy = res.y + (res.h * i) / 4;
      ctx.beginPath();
      ctx.moveTo(res.x + 10, gy);
      ctx.lineTo(res.x + 28, gy);
      ctx.stroke();
    }
    ctx.restore();

    ctx.font = '700 12px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#f4ca6c';
    ctx.fillText(`VALLEY RESERVOIR · ${Math.round(pct * 100)}%`, res.x + res.w * 0.5, res.y + res.h + 24);
  }

  function drawGear(g, idx) {
    const selected = state.selectedGearIdx === idx && state.mode === 'playing';
    const hovered = state.hover && state.hover.type === 'gear' && state.hover.idx === idx;
    const outerR = g.radius + 7;
    const innerR = g.radius - 7;

    ctx.save();
    ctx.translate(g.x, g.y);

    // Draw fixed emerald target alignment chevron markers OUTSIDE gear rim
    for (const tb of g.targetBearings) {
      const rad = tb * DEG;
      const distOut = outerR + 12;
      const tx = Math.cos(rad) * distOut;
      const ty = Math.sin(rad) * distOut;
      const matched = g.notchOffsets.some((no) => Math.abs(diffDeg(g.angle + no, tb)) <= NOTCH_ALIGN_TOL);
      ctx.save();
      ctx.translate(tx, ty);
      ctx.rotate(rad + Math.PI);
      ctx.beginPath();
      ctx.moveTo(6, 0);
      ctx.lineTo(-5, -5.5);
      ctx.lineTo(-5, 5.5);
      ctx.closePath();
      ctx.fillStyle = matched ? '#36d09d' : 'rgba(244, 202, 108, 0.72)';
      ctx.fill();
      if (matched) {
        ctx.strokeStyle = '#d9fff1';
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
      ctx.restore();
    }

    // Selection/hover halo
    if (selected || hovered || g.aligned) {
      ctx.beginPath();
      ctx.arc(0, 0, outerR + 6, 0, Math.PI * 2);
      ctx.strokeStyle = g.aligned
        ? 'rgba(54, 208, 157, 0.72)'
        : selected
          ? 'rgba(244, 202, 108, 0.65)'
          : 'rgba(255, 255, 255, 0.32)';
      ctx.lineWidth = g.aligned ? 3 : 2;
      ctx.setLineDash(g.aligned ? [] : [5, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Rotating toothed gear body
    ctx.rotate((g.angle + g.toothPhase) * DEG);

    // Shadow
    ctx.beginPath();
    ctx.arc(2, 4, outerR, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
    ctx.fill();

    // Teeth polygon
    const step = (Math.PI * 2) / g.teeth;
    ctx.beginPath();
    for (let i = 0; i < g.teeth; i++) {
      const a0 = i * step;
      const a1 = a0 + step * 0.2;
      const a2 = a0 + step * 0.32;
      const a3 = a0 + step * 0.62;
      const a4 = a0 + step * 0.74;
      if (i === 0) ctx.moveTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
      else ctx.lineTo(Math.cos(a0) * innerR, Math.sin(a0) * innerR);
      ctx.lineTo(Math.cos(a1) * innerR, Math.sin(a1) * innerR);
      ctx.lineTo(Math.cos(a2) * outerR, Math.sin(a2) * outerR);
      ctx.lineTo(Math.cos(a3) * outerR, Math.sin(a3) * outerR);
      ctx.lineTo(Math.cos(a4) * innerR, Math.sin(a4) * innerR);
    }
    ctx.closePath();

    const gg = ctx.createRadialGradient(-8, -8, 10, 0, 0, outerR);
    if (g.aligned) {
      gg.addColorStop(0, '#c6f5df');
      gg.addColorStop(0.55, '#59b898');
      gg.addColorStop(1, '#295f4f');
    } else {
      gg.addColorStop(0, '#f3d082');
      gg.addColorStop(0.58, '#b68032');
      gg.addColorStop(1, '#634319');
    }
    ctx.fillStyle = gg;
    ctx.fill();
    ctx.strokeStyle = '#2f200c';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Inner recessed stone ring
    ctx.beginPath();
    ctx.arc(0, 0, innerR - 8, 0, Math.PI * 2);
    ctx.fillStyle = '#182b2e';
    ctx.fill();
    ctx.strokeStyle = 'rgba(244, 202, 108, 0.45)';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    // Spokes
    ctx.strokeStyle = g.aligned ? '#36d09d' : '#a87c32';
    ctx.lineWidth = 5;
    for (let s = 0; s < 4; s++) {
      const sa = s * (Math.PI / 2);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(sa) * (innerR - 9), Math.sin(sa) * (innerR - 9));
      ctx.stroke();
    }

    // Undo toothPhase for exact sluice notch angles
    ctx.rotate(-g.toothPhase * DEG);

    // Carved teal Sluice Gate Notches
    for (const no of g.notchOffsets) {
      const nr = no * DEG;
      ctx.save();
      ctx.rotate(nr);
      ctx.fillStyle = g.aligned ? '#5fffe0' : '#4cc9f0';
      ctx.strokeStyle = '#0d262c';
      ctx.lineWidth = 1.5;
      roundRect(14, -7, outerR - 12, 14, 4);
      ctx.fill();
      ctx.stroke();

      // Tiny arrow inside notch pointing outward
      ctx.fillStyle = '#082026';
      ctx.beginPath();
      ctx.moveTo(outerR - 6, 0);
      ctx.lineTo(outerR - 14, -4);
      ctx.lineTo(outerR - 14, 4);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Center hub badge
    ctx.rotate(-g.angle * DEG);
    ctx.beginPath();
    ctx.arc(0, 0, 18, 0, Math.PI * 2);
    ctx.fillStyle = '#122427';
    ctx.fill();
    ctx.strokeStyle = g.aligned ? '#36d09d' : '#d9a441';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#f4edd8';
    ctx.font = '700 10px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`z=${g.teeth}`, 0, 0.5);

    ctx.restore();

    // Flash ring on lock
    if (g.flash > 0) {
      ctx.beginPath();
      ctx.arc(g.x, g.y, outerR + (1 - g.flash) * 24, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(54, 208, 157, ${g.flash * 0.8})`;
      ctx.lineWidth = 3;
      ctx.stroke();
    }
  }

  function drawClutchControl(st) {
    if (!st.hasClutch || !st.clutchPos) return;
    const { x, y } = st.clutchPos;
    const on = st.clutchEngaged;

    ctx.save();
    ctx.strokeStyle = on ? '#36d09d' : '#f06449';
    ctx.lineWidth = 2;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x, y + 14);
    ctx.lineTo(x, y + 52);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.beginPath();
    ctx.arc(x, y, 20, 0, Math.PI * 2);
    ctx.fillStyle = on ? '#173f36' : '#4a201b';
    ctx.fill();
    ctx.strokeStyle = on ? '#36d09d' : '#f06449';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.fillStyle = '#f4edd8';
    ctx.font = '700 9px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(on ? 'LINK' : 'FREE', x, y + 0.5);
    ctx.restore();
  }

  function drawViaductsAndLasers(st) {
    for (const v of st.viaducts) {
      const s = st.scopes[v.scopeIdx];
      const rad = s.angle * DEG;
      const beamLen = s.locked ? dist(s.x, s.y, s.prismX, s.prismY) : 520;
      const ex = s.locked ? s.prismX : s.x + Math.cos(rad) * beamLen;
      const ey = s.locked ? s.prismY : s.y + Math.sin(rad) * beamLen;

      if (v.active) {
        // Luminous Stone & Light Viaduct Bridge carrying rushing monsoon runoff!
        ctx.save();
        ctx.lineCap = 'round';
        // Outer golden surveying truss glow
        ctx.strokeStyle = 'rgba(244, 202, 108, 0.28)';
        ctx.lineWidth = 34;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Dark aqueduct frame
        ctx.strokeStyle = '#2d4748';
        ctx.lineWidth = 20;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Golden laser rails
        const nx = -Math.sin(rad) * 10;
        const ny = Math.cos(rad) * 10;
        ctx.strokeStyle = '#f4ca6c';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(s.x + nx, s.y + ny);
        ctx.lineTo(ex + nx, ey + ny);
        ctx.moveTo(s.x - nx, s.y - ny);
        ctx.lineTo(ex - nx, ey - ny);
        ctx.stroke();

        // Flowing blue water core
        ctx.strokeStyle = '#4cc9f0';
        ctx.lineWidth = 11;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Animated water surge chevrons (respects reduced motion)
        ctx.strokeStyle = 'rgba(232, 252, 255, 0.9)';
        ctx.lineWidth = 3.5;
        ctx.setLineDash([12, 14]);
        ctx.lineDashOffset = reducedMotion ? 0 : -state.time * (95 + v.flowRate * 4);
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Clear emerald success outline around active viaduct
        ctx.setLineDash([]);
        ctx.strokeStyle = 'rgba(54, 208, 157, 0.85)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(s.x + nx, s.y + ny);
        ctx.lineTo(ex + nx, ey + ny);
        ctx.moveTo(s.x - nx, s.y - ny);
        ctx.lineTo(ex - nx, ey - ny);
        ctx.stroke();
        ctx.restore();
      } else if (s.locked) {
        // Locked laser transit beam awaiting sluice gear alignment
        ctx.save();
        ctx.strokeStyle = 'rgba(244, 202, 108, 0.25)';
        ctx.lineWidth = 12;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        ctx.strokeStyle = '#f8d884';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Surveying tick marks along span
        const mx = (s.x + ex) * 0.5;
        const my = (s.y + ey) * 0.5;
        ctx.font = '700 10.5px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#ffe59c';
        ctx.fillText(`SPAN ${s.spanMeters}m · LOCKED`, mx, my - 10);
        ctx.restore();
      } else {
        // Aiming laser ray from first survey point (respects reduced motion)
        const err = Math.abs(diffDeg(s.angle, s.targetBearing));
        const isInvalid = err > 12;
        ctx.save();
        const lg = ctx.createLinearGradient(s.x, s.y, ex, ey);
        lg.addColorStop(0, isInvalid ? 'rgba(240, 100, 73, 0.82)' : 'rgba(244, 202, 108, 0.78)');
        lg.addColorStop(1, isInvalid ? 'rgba(240, 100, 73, 0.08)' : 'rgba(244, 202, 108, 0.04)');
        ctx.strokeStyle = lg;
        ctx.lineWidth = isInvalid ? 2.4 : 2;
        ctx.setLineDash(isInvalid ? [5, 7] : [8, 8]);
        ctx.lineDashOffset = reducedMotion ? 0 : -state.time * 40;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(ex, ey);
        ctx.stroke();

        // Draw bridge anchor markers from Level 1 projection test
        if (s.proj) {
          ctx.setLineDash([]);
          const anchors = [
            { pt: s.proj.anchorA, ok: s.proj.offsetA <= 18 },
            { pt: s.proj.anchorB, ok: s.proj.offsetB <= 18 },
          ];
          for (const a of anchors) {
            ctx.beginPath();
            ctx.arc(a.pt.x, a.pt.y, 9, 0, Math.PI * 2);
            ctx.strokeStyle = a.ok ? '#36d09d' : '#f06449';
            ctx.lineWidth = 2;
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }
  }

  function drawScopeAndPrism(s, idx) {
    const selected = state.selectedScopeIdx === idx && state.mode === 'playing';
    const hovered = state.hover && state.hover.type === 'scope' && state.hover.idx === idx;

    // Far Prism Target Beacon (respects reduced motion)
    const pulse = reducedMotion ? 0.35 : (Math.sin(state.time * 4 + idx) + 1) * 0.5;
    ctx.save();
    ctx.translate(s.prismX, s.prismY);
    ctx.beginPath();
    ctx.arc(0, 0, s.locked ? 18 : 16 + pulse * 8, 0, Math.PI * 2);
    ctx.strokeStyle = s.locked ? 'rgba(54, 208, 157, 0.92)' : 'rgba(248, 216, 132, 0.55)';
    ctx.lineWidth = s.locked ? 2.8 : 2;
    ctx.stroke();

    // Diamond crystal prism
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(11, 0);
    ctx.lineTo(0, 13);
    ctx.lineTo(-11, 0);
    ctx.closePath();
    ctx.fillStyle = s.locked ? '#6effdc' : '#f8d884';
    ctx.fill();
    ctx.strokeStyle = '#182b2e';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();

    // Theodolite Stone Plinth & Brass Tripod Scope
    ctx.save();
    ctx.translate(s.x, s.y);

    // Subtle azimuth protractor ring
    ctx.beginPath();
    ctx.arc(0, 0, 28, 0, Math.PI * 2);
    ctx.strokeStyle = s.locked
      ? 'rgba(54, 208, 157, 0.72)'
      : selected || hovered
        ? 'rgba(248, 216, 132, 0.78)'
        : 'rgba(244, 237, 216, 0.25)';
    ctx.lineWidth = selected ? 2.2 : 1.4;
    ctx.stroke();

    // Tripod shadow base
    ctx.beginPath();
    ctx.arc(0, 0, 17, 0, Math.PI * 2);
    ctx.fillStyle = '#1c2f33';
    ctx.fill();
    ctx.strokeStyle = '#8b6a2c';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Rotating telescope barrel
    ctx.rotate(s.angle * DEG);
    ctx.fillStyle = s.locked ? '#42deb0' : '#f4ca6c';
    ctx.strokeStyle = '#241809';
    ctx.lineWidth = 1.5;
    roundRect(-12, -5.5, 34, 11, 3);
    ctx.fill();
    ctx.stroke();

    // Objective lens glint
    ctx.beginPath();
    ctx.arc(22, 0, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = s.locked ? '#d9fff1' : '#fff3c4';
    ctx.fill();
    ctx.restore();

    // Scope badge & azimuth delta (distinct invalid cue vs success outline)
    const err = Math.abs(diffDeg(s.angle, s.targetBearing));
    const isInvalid = !s.locked && err > 12;
    if (isInvalid) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(s.x, s.y, 33, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(240, 100, 73, 0.72)';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.restore();
    }
    ctx.font = '700 10px Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = s.locked ? '#6effdc' : isInvalid ? '#ff8e72' : '#f4edd8';
    ctx.fillText(s.locked ? `${s.label} OK` : `${s.label} Δ${err.toFixed(0)}°`, s.x, s.y - 35);

    // Diegetic short hint on the first interaction (Stage I T0 scope) — removed permanently after success
    if (state.mode === 'playing' && state.stage.calmStarter && !state.stage.firstHintDone && idx === 0 && !s.locked) {
      const bob = reducedMotion ? 0 : Math.sin(state.time * 4.2) * 3;
      const hx = s.x;
      const hy = s.y - 68 + bob;
      ctx.save();
      ctx.fillStyle = 'rgba(11, 26, 30, 0.92)';
      ctx.strokeStyle = '#f4ca6c';
      ctx.lineWidth = 1.8;
      roundRect(hx - 62, hy - 14, 124, 24, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ffe59c';
      ctx.font = '700 11px Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Drag to prism →', hx, hy - 2);

      // Gentle dashed guide line from scope toward prism
      ctx.strokeStyle = 'rgba(244, 202, 108, 0.42)';
      ctx.lineWidth = 1.8;
      ctx.setLineDash([6, 7]);
      ctx.beginPath();
      ctx.moveTo(s.x + 28, s.y + 3);
      ctx.lineTo(s.prismX - 22, s.prismY - 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  function drawRainAndParticles() {
    // Monsoon rain streaks
    ctx.save();
    const rainAlphaBoost = 1 + state.squallIntensity * 0.6;
    ctx.lineWidth = 1.2;
    for (const r of state.rain) {
      ctx.strokeStyle = `rgba(198, 232, 240, ${Math.min(0.65, r.alpha * rainAlphaBoost)})`;
      ctx.beginPath();
      ctx.moveTo(r.x, r.y);
      ctx.lineTo(r.x - r.len * 0.24, r.y + r.len);
      ctx.stroke();
    }
    ctx.restore();

    // Dynamic splashes & sparks
    for (const p of state.particles) {
      ctx.globalAlpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function render() {
    const st = state.stage;
    drawSkyAndMountains();
    drawChasms(st);
    drawTerraces(st);
    drawStaticFlumes(st);
    drawReservoir(st.reservoir);
    for (const b of st.basins) drawBasin(b);
    drawViaductsAndLasers(st);
    for (let i = 0; i < st.gears.length; i++) drawGear(st.gears[i], i);
    drawClutchControl(st);
    for (let i = 0; i < st.scopes.length; i++) drawScopeAndPrism(st.scopes[i], i);
    drawRainAndParticles();

    // Visible Level 2 squall phase badge on canvas
    if (state.mode === 'playing' && st.level2Rules && st.squallPhase !== 'calm') {
      const isWarn = st.squallPhase === 'warning';
      const isActive = st.squallPhase === 'active';
      const label = isWarn
        ? '⚠ SQUALL SURGE INCOMING'
        : isActive
          ? '⚠ SQUALL ACTIVE · HEAVY RUNOFF'
          : '✓ RECOVERY WINDOW';
      const border = isWarn ? '#f4ca6c' : isActive ? '#f06449' : '#36d09d';
      ctx.save();
      ctx.fillStyle = 'rgba(11, 25, 29, 0.88)';
      ctx.strokeStyle = border;
      ctx.lineWidth = 2;
      roundRect(LOGICAL_W * 0.5 - 140, 18, 280, 28, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = border;
      ctx.font = '700 12px Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, LOGICAL_W * 0.5, 32);
      ctx.restore();
    }
  }

  // Single requestAnimationFrame Game Loop
  let lastFrame = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, Math.max(0.001, (now - lastFrame) / 1000));
    lastFrame = now;
    update(dt);
    render();
    requestAnimationFrame(frame);
  }

  // Initialize & Boot
  initAtmosphere();
  loadStage(0);
  requestAnimationFrame(frame);
})();
