// Campaign v4: 160 levels paced for the player path, every number measured by the simulation.
// Chapter 1 keeps its hand-made opening (1-1..1-10) as text; the other hand-made levels are
// placed by name with H("..."); the rest is built from the archetypes in level_kit.js.
//
// Pacing. The player path rotates the biomes in blocks of 8 levels (game/levels/levels.lua:
// 1-1..1-8, 2-1..2-8, 3-1..3-8, 4-1..4-8, 1-9..1-16, ...), so "round" r = levels
// 8(r-1)+1..8r of every chapter is played together. Difficulty grows by round, and inside a
// block it is a saw tooth: warm-up, two steps up, a peak, a breather (jump / bounce / portal
// with few pieces), two steps up, the block exam. tests/test_curve.lua guards that shape.
//
// Reference bridges are tidied (tests/lean.lua): only the beams the truck needs stay, with peak
// stress under STRESS_LIMIT. The budget is that honest price * slack(level number), so the
// spare money shrinks slowly from ~x1.65 in round 1 to ~x1.3 in the last exams.
// Every reference bridge sits on the 1 m build grid, so a player can actually draw it.
//
//   node tools/gen/build_campaign.js            (validate only; needs Defold's LuaJIT)
//   node tools/gen/build_campaign.js --write    (write chapter files + game/levels/meta.lua)
// Results are cached per level in build/campaign_cache.json (keyed by the level and by the physics
// code), so only changed levels are simulated again; a cold run takes about a minute.
//
// game/levels/meta.lua holds what the game reads per level besides its geometry: archetype,
// medal price (par) and coins on the reference path.
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawn } = require("child_process");
const kit = require("./level_kit");
const { levelToLua } = require("./gen_campaign_40");
const { loadAllChapters } = require("../editor_server");
const native = require("../lua");

const ROOT = path.resolve(__dirname, "../..");
const BLOCK = 8;
const STRESS_LIMIT = 0.8;
// Levels of chapter 1 kept as text (comments, tutorial, brace_hint).
const TEXT_LEVELS = 10;

// budget = honest price * (ROUND_SLACK[round] + SLOT_SLACK[place in the block])
const ROUND_SLACK = [1.58, 1.52, 1.46, 1.41, 1.36];
const SLOT_SLACK = [0.08, 0.04, 0, -0.04, 0.15, 0.02, -0.02, -0.07];
const slack = (num) => ROUND_SLACK[Math.min(ROUND_SLACK.length, Math.ceil(num / BLOCK)) - 1] + SLOT_SLACK[(num - 1) % BLOCK];
// The medal asks for a bridge almost as cheap as the reference one.
const PAR = 1.06;

const M1R = ["road", "wood", "rope"];
const M1S = ["road", "wood", "rope", "steel"];
const M1SR = ["road", "wood", "rope", "steel", "steel_road"];
const M2S = ["road", "wood", "steel"];
const M2 = ["road", "wood", "steel", "cable", "steel_road"];
const M3 = ["road", "wood", "steel", "cable", "steel_road", "boost"];
const M4 = ["road", "wood", "steel", "cable", "steel_road", "boost", "bounce"];

const L = (type, en, ru, opts) => ({ type, en, ru, opts });
// Hand-made level taken from the chapter file by its English name. `opts` overrides fields.
const H = (type, en, opts) => ({ type, en, hand: true, opts: opts || {} });
const spikesUnder = (x0, x1, top) => [[x0, top - 0.8, x1, top]];
const gaps = (...list) => list.map(([x0, x1]) => ({ x0, x1 }));

const BUILD = {
  flat: kit.spanLevel, slope: kit.spanLevel, under: kit.spanLevel, arch: kit.archLevel, hump: kit.humpLevel,
  cave: kit.caveLevel, king: kit.kingpostLevel, susp: kit.suspensionLevel, islands: kit.islandsLevel,
  pillar: kit.pillarLevel, jump: kit.jumpLevel, bounce: kit.bounceLevel, leap: kit.leapLevel, hop: kit.hopLevel,
  vault: kit.portalVaultLevel, launch: kit.portalLaunchLevel, catch: kit.portalCatchLevel,
  chain2: kit.portalChain2Level, chain3: kit.portalChain3Level,
};

// Archetypes of the levels kept as text, 1-1 .. 1-10.
const TEXT_KINDS = ["flat", "flat", "under", "susp", "under", "launch", "flat", "islands", "arch", "cave"];

// ----------------------------------------------------------------------------
// Chapter 1: Green Valley (road, wood, rope; steel from 1-16, steel road at 1-40)
// ----------------------------------------------------------------------------
const CH1 = [
  // round 2 (1-11..1-16)
  L("pillar", "Ridge Road", "Дорога на гребень", { x0: 0, rightX: 12, mid: 6, height: 2, materials: M1R, water: -6, tip: "tip_supports" }),
  L("launch", "Far Reach", "Дальний пролёт", { x1: 8, height: 2, trussMat: "wood", exitX: 18, exitY: 11, highY: 9, finish: 34, materials: M1R, tip: "tip_portal" }),
  L("king", "King's Post", "Королевский столб", { x0: 0, x1: 8, rise: 2, stayMat: "wood", materials: M1R, water: -4, tip: "tip_rope" }),
  L("under", "Under-Slung", "Подвесной настил", { x0: 0, x1: 10, height: 2, mode: "below", materials: M1R, water: -6, tip: "tip_supports" }),
  L("susp", "Rope Cradle", "Верёвочная люлька", { x0: 0, x1: 12, towerY: 6, towerInset: 2, cableMat: "rope", materials: M1R, water: -5, tip: "tip_rope" }),
  L("flat", "Iron Valley", "Железная долина", { x0: 0, x1: 12, height: 2, trussMat: "steel", materials: M1S, water: -5, tip: "tip_steel" }),
  // round 3 (1-17..1-24)
  L("islands", "River Bend", "Излучина реки", { gaps: gaps([0, 6], [9, 15]), mode: "above", height: 2, materials: M1S, water: -4, tip: "tip_triangles" }),
  L("king", "Steel Crown", "Стальная корона", { x0: 0, x1: 10, rise: 2, stayMat: "steel", materials: M1S, water: -5, tip: "tip_steel" }),
  L("catch", "Hanging Valley", "Висячая долина", { bridgeX0: -8, bridgeX1: 0, startY: 8, height: 2, trussMat: "wood", ledge: 4, portalX: 12, portalY: 1.3, exitX: 26, farX: 22, finish: 36, materials: M1S, tip: "tip_portal" }),
  L("hump", "Camel Back", "Верблюжий горб", { x0: 0, x1: 11, rise: 1, height: 2, trussMat: "steel", materials: M1S, water: -4, tip: "tip_triangles" }),
  L("chain2", "Twin Gorge", "Двойное ущелье", { b1x1: 6, highY: 5, b2x0: 22, b2x1: 28, b1mat: "wood", b2mat: "wood", height: 2, materials: M1S, tip: "tip_portal" }),
  L("pillar", "Rock Pillar", "Каменный столп", { x0: 0, rightX: 14, mid: 7, height: 2, trussMat: "steel", materials: M1S, water: -6, tip: "tip_supports" }),
  L("cave", "Echo Cave", "Пещера эха", { x0: 0, x1: 10, height: 2, trussMat: "steel", materials: M1S, water: -5, tip: "tip_supports" }),
  L("arch", "Sunrise Arch", "Арка рассвета", { x0: 0, x1: 12, rise: 2, height: 2, trussMat: "steel", materials: M1S, water: -5, tip: "tip_triangles" }),
  // round 4 (1-25..1-32)
  L("king", "Twin Crowns", "Двойная корона", { x0: 0, x1: 12, apexes: 2, rise: 2, stayMat: "steel", materials: M1S, water: -5, tip: "tip_steel" }),
  L("islands", "Three Brooks", "Три ручья", { gaps: gaps([0, 6], [9, 15], [18, 24]), ys: [0, 1, 2, 3], mode: "below", height: 2, trussMat: "steel", materials: M1S, water: -6, tip: "tip_supports" }),
  L("susp", "Cascade Crossing", "Каскадная переправа", { x0: 0, x1: 13, towerY: 6, towerInset: 2, cableMat: "rope", materials: M1S, water: -5, tip: "tip_rope" }),
  L("slope", "Highland Rise", "Подъём на плато", { x0: 0, x1: 12, y0: 0, y1: 3, height: 2, trussMat: "steel", materials: M1S, water: -6, tip: "tip_triangles" }),
  L("vault", "Needle Pass", "Игольный перевал", { x1: 8, y1: 3, height: 2, trussMat: "steel", plateau: 6, exitDX: 12, finishDX: 22, materials: M1S, tip: "tip_portal" }),
  L("cave", "Deep Grotto", "Глубокий грот", { x0: 0, x1: 12, height: 2, trussMat: "steel", materials: M1S, water: -6, tip: "tip_supports" }),
  L("launch", "Giant's Steps", "Шаги великана", { x1: 12, height: 2, trussMat: "steel", exitX: 22, exitY: 11, highY: 9, finish: 38, materials: M1S, tip: "tip_portal" }),
  L("arch", "Green Viaduct", "Зелёный виадук", { x0: 0, x1: 14, rise: 2, height: 2, trussMat: "steel", materials: M1S, water: -6, tip: "tip_steel" }),
  // round 5 (1-33..1-40)
  L("pillar", "Great Pier", "Великая опора", { x0: 0, rightX: 18, mid: 9, height: 2, trussMat: "steel", materials: M1S, water: -7, tip: "tip_steel" }),
  L("under", "River Pier", "Речная опора", { x0: 0, x1: 14, height: 2, mode: "below", trussMat: "steel", materials: M1S, water: -8, tip: "tip_supports" }),
  L("arch", "Grand Arch", "Большая арка", { x0: 0, x1: 15, rise: 2, height: 2, trussMat: "steel", materials: M1S, water: -6, tip: "tip_triangles" }),
  L("cave", "Bedrock Tunnel", "Тоннель в скале", { x0: 0, x1: 16, height: 2, trussMat: "steel", materials: M1S, water: -6, tip: "tip_supports" }),
  L("vault", "Flying Arch", "Летящая арка", { x1: 10, y1: 4, height: 2, trussMat: "steel", plateau: 7, exitDX: 14, finishDX: 24, materials: M1S, tip: "tip_portal" }),
  L("islands", "Rolling Hills", "Волнистые холмы", { gaps: gaps([0, 6], [9, 15], [18, 24]), ys: [0, 1, 0, 1], mode: "above", height: 2, trussMat: "steel", materials: M1S, water: -5, tip: "tip_triangles" }),
  L("under", "Valley Masterpiece", "Шедевр долины", { x0: 0, x1: 16, height: 2, mode: "below", trussMat: "steel", materials: M1S, water: -7, tip: "tip_stars" }),
  L("flat", "Valley Colossus", "Колосс долины", { x0: 0, x1: 19, height: 2, mode: "both", trussMat: "steel", materials: M1SR, water: -8, tip: "tip_stars" }),
];

// ----------------------------------------------------------------------------
// Chapter 2: Red Canyon (steel, cable from 2-3, steel road): the pure bridge-building biome
// ----------------------------------------------------------------------------
const CH2 = [
  // round 1
  H("under", "Steel Spine"),
  H("slope", "Uphill"),
  L("king", "Crown of Spires", "Корона шпилей", { x0: 0, x1: 10, rise: 3, stayMat: "cable", materials: M2, water: -6, tip: "tip_cable" }),
  H("susp", "Overhang"),
  L("vault", "Canyon Pier", "Опора каньона", { x1: 6, y1: 2, height: 2, trussMat: "steel", plateau: 6, exitDX: 12, finishDX: 22, materials: M2, tip: "tip_portal" }),
  H("king", "Downhill"),
  L("flat", "Canyon Spine", "Хребет каньона", { x0: 0, x1: 10, height: 2, trussMat: "steel", materials: M2, water: -6, tip: "tip_steel" }),
  H("pillar", "Heavy Duty"),
  // round 2 (2-9..2-16)
  L("susp", "Cable Cradle", "Тросовая люлька", { x0: 0, x1: 12, towerY: 7, towerInset: 2, cableMat: "cable", materials: M2, water: -6, tip: "tip_cable" }),
  L("pillar", "Needle Pillar", "Игла", { x0: 0, rightX: 13, mid: 6, height: 2, trussMat: "steel", materials: M2, water: -8, tip: "tip_steel" }),
  L("slope", "Mesa Climb", "Подъём на месу", { x0: 0, x1: 11, y0: 0, y1: 3, height: 2, trussMat: "steel", materials: M2, water: -7, tip: "tip_triangles" }),
  L("under", "Red Underpass", "Красный подлаз", { x0: 0, x1: 12, height: 2, mode: "below", trussMat: "steel", materials: M2, water: -8, tip: "tip_supports" }),
  L("cave", "Sand Grotto", "Песчаный грот", { x0: 0, x1: 9, height: 2, deckMat: "steel_road", trussMat: "steel", materials: M2, water: -7, tip: "tip_steel_road" }),
  L("chain2", "Twin Buttes", "Два холма", { b1x1: 6, highY: 4, b2x0: 22, b2x1: 29, b1mat: "wood", b2mat: "steel", height: 2, materials: M2, tip: "tip_portal" }),
  L("hump", "Dune Wave", "Дюнная волна", { x0: 0, x1: 10, rise: 2, height: 2, trussMat: "steel", materials: M2, water: -6, tip: "tip_triangles" }),
  H("pillar", "Stone Spire"),
  // round 3 (2-17..2-24)
  L("islands", "Spire Islands", "Острова шпилей", { gaps: gaps([0, 6], [9, 15]), ys: [0, 1, 2], mode: "above", height: 2, trussMat: "steel", materials: M2, water: -7, tip: "tip_steel" }),
  L("susp", "Wire Crossing", "Переправа на тросах", { x0: 0, x1: 14, towerY: 7, towerInset: 2, cableMat: "cable", materials: M2, water: -8, tip: "tip_cable" }),
  L("cave", "Cave of Echoes", "Пещера отзвуков", { x0: 0, x1: 11, height: 2, trussMat: "steel", materials: M2, water: -7, tip: "tip_supports" }),
  L("arch", "Red Arch", "Красная арка", { x0: 0, x1: 12, y1: 1, rise: 2, height: 2, trussMat: "steel", materials: M2, water: -7, tip: "tip_triangles" }),
  L("launch", "Iron Road", "Железная дорога", { x1: 11, height: 2, deckMat: "steel_road", trussMat: "steel", exitX: 21, exitY: 11, highY: 9, finish: 37, materials: M2, tip: "tip_steel_road" }),
  L("pillar", "Stone Needle", "Каменная игла", { x0: 0, rightX: 16, mid: 8, height: 2, trussMat: "steel", materials: M2, water: -9, tip: "tip_steel" }),
  L("under", "Under the Rim", "Под обрывом", { x0: 0, x1: 13, height: 2, mode: "below", trussMat: "steel", materials: M2, water: -9, tip: "tip_supports" }),
  L("islands", "Three Spires", "Три шпиля", { gaps: gaps([0, 8], [11, 17], [20, 28]), mode: "above", height: 2, trussMat: "steel", materials: M2, water: -8, tip: "tip_steel" }),
  // round 4 (2-25..2-32)
  L("king", "Twin Canyons", "Два каньона", { x0: 0, x1: 15, apexes: 2, rise: 3, stayMat: "cable", materials: M2, water: -7, tip: "tip_cable" }),
  L("susp", "Grand Cable", "Большой трос", { x0: 0, x1: 16, towerY: 8, towerInset: 2, cableMat: "cable", materials: M2, water: -8, tip: "tip_cable" }),
  L("cave", "Deep Cave", "Глубокая пещера", { x0: 0, x1: 14, height: 2, deckMat: "steel_road", trussMat: "steel", materials: M2, water: -8, tip: "tip_supports" }),
  L("slope", "Canyon Viaduct", "Виадук каньона", { x0: 0, x1: 11, y0: 0, y1: 4, height: 2, trussMat: "steel", materials: M2, water: -8, tip: "tip_triangles" }),
  L("catch", "Broken Mesa", "Расколотая меса", { bridgeX0: -10, bridgeX1: 0, startY: 8, height: 2, trussMat: "steel", ledge: 4, portalX: 12, portalY: 1.3, exitX: 26, farX: 22, finish: 36, materials: M2, tip: "tip_portal" }),
  L("arch", "Sunset Arch", "Арка заката", { x0: 0, x1: 16, rise: 2, height: 2, deckMat: "steel_road", trussMat: "steel", materials: M2, water: -8, tip: "tip_steel_road" }),
  L("flat", "Steel Highway", "Стальное шоссе", { x0: 0, x1: 16, height: 2, deckMat: "steel_road", trussMat: "steel", materials: M2, water: -8, tip: "tip_steel_road" }),
  L("hump", "Red Wave", "Красная волна", { x0: 0, x1: 15, rise: 2, height: 2, trussMat: "steel", materials: M2, water: -8, tip: "tip_triangles" }),
  // round 5 (2-33..2-40)
  L("islands", "Four Mesas", "Четыре месы", { gaps: gaps([0, 5], [8, 13], [16, 21], [24, 29]), ys: [0, 1, 0, 1, 2], mode: "below", height: 2, trussMat: "steel", materials: M2, water: -9, tip: "tip_steel" }),
  L("susp", "Sky Cable", "Небесный трос", { x0: 0, x1: 18, towerY: 9, towerInset: 2, cableMat: "cable", materials: M2, water: -9, tip: "tip_cable" }),
  L("arch", "Mesa Arch", "Арка месы", { x0: 0, x1: 17, rise: 2, height: 2, deckMat: "steel_road", trussMat: "steel", materials: M2, water: -9, tip: "tip_triangles" }),
  L("cave", "Canyon Tunnel", "Тоннель каньона", { x0: 0, x1: 17, height: 2, trussMat: "steel", materials: M2, water: -9, tip: "tip_supports" }),
  L("chain2", "Titan Pier", "Титан-опора", { b1x1: 8, highY: 6, b2x0: 24, b2x1: 32, b1mat: "steel", b2mat: "steel", height: 2, materials: M2, tip: "tip_portal" }),
  L("king", "Steel Colossus", "Стальной колосс", { x0: 0, x1: 18, apexes: 2, rise: 3, stayMat: "cable", deckMat: "steel_road", materials: M2, water: -9, tip: "tip_cable" }),
  L("pillar", "Red Pier", "Красная опора", { x0: 0, rightX: 24, mid: 12, height: 2, trussMat: "steel", materials: M2, water: -9, tip: "tip_steel" }),
  L("flat", "Red Canyon Master", "Мастер каньона", { x0: 0, x1: 20, height: 2, mode: "both", trussMat: "steel", materials: M2, water: -11, tip: "tip_stars" }),
];

// ----------------------------------------------------------------------------
// Chapter 3: Quantum Lab (portals, spikes, boost from 3-2; bounce from 3-19)
// ----------------------------------------------------------------------------
const CH3 = [
  // round 1
  H("launch", "Portal Gate"),
  H("jump", "Boost Jump"),
  H("under", "Warp Bridge"),
  H("chain2", "Double Warp"),
  L("jump", "Boost Leap", "Прыжок на ускорителе", { edge: 2, landing: 16, deckY: 0, landingY: -2, rampLen: 4, rampRise: 1.3, materials: M3, water: -8, tip: "tip_boost" }),
  L("vault", "Warp Gate", "Врата варпа", { x1: 9, y1: 3, height: 2, trussMat: "steel", plateau: 6, exitDX: 12, finishDX: 22, materials: M3, tip: "tip_portal" }),
  H("leap", "Launch Pad"),
  H("susp", "Spike Pit"),
  // round 2 (3-9..3-16)
  L("king", "Rope Gauntlet", "Верёвочная тропа", { x0: 0, x1: 8, rise: 2, stayMat: "wood", materials: M3, water: -5, spikes: spikesUnder(0, 8, -3), tip: "tip_spikes" }),
  L("susp", "Spike Suspension", "Подвесной над шипами", { x0: 0, x1: 11, towerY: 7, towerInset: 2, cableMat: "cable", materials: M3, water: -7, spikes: spikesUnder(0, 11, -5), tip: "tip_cable" }),
  L("catch", "Falling Gate", "Падающие врата", { bridgeX0: -9, bridgeX1: 0, startY: 8, height: 2, trussMat: "wood", ledge: 4, portalX: 12, portalY: 1.3, exitX: 26, farX: 22, finish: 36, materials: M3, tip: "tip_portal" }),
  L("cave", "Test Chamber", "Тестовая камера", { x0: 0, x1: 10, height: 2, trussMat: "steel", materials: M3, water: -6, spikes: spikesUnder(0, 10, -4), tip: "tip_supports" }),
  L("jump", "Momentum Gate", "Врата импульса", { edge: 2, landing: 14, deckY: 0, landingY: -2, rampLen: 4, rampRise: 1.3, materials: M3, water: -8, tip: "tip_boost" }),
  L("chain2", "Portal Pillar", "Портальная игла", { b1x1: 6, highY: 5, b2x0: 24, b2x1: 30, b1mat: "wood", b2mat: "wood", height: 2, materials: M3, tip: "tip_portal" }),
  L("flat", "Spike Run", "Шипованный пролёт", { x0: 0, x1: 11, height: 2, trussMat: "steel", materials: M3, water: -6, spikes: spikesUnder(0, 11, -3), tip: "tip_spikes" }),
  L("launch", "Portal Vault", "Портальное хранилище", { x1: 12, height: 2, trussMat: "steel", exitX: 22, exitY: 11, highY: 9, finish: 38, spikes: spikesUnder(0, 12, -3.4), materials: M3, tip: "tip_portal" }),
  // round 3 (3-17..3-24)
  L("leap", "Boost Chasm", "Ускорительная пропасть", { gap: 6, trussMat: "wood", jump: 11, materials: M3, spikes: spikesUnder(18, 25, -4), tip: "tip_boost" }),
  L("islands", "Island Lab", "Лаборатория островов", { gaps: gaps([0, 6], [9, 15]), ys: [0, 1, 0], mode: "above", height: 2, trussMat: "steel", materials: M3, water: -7, spikes: spikesUnder(0, 15, -4), tip: "tip_steel" }),
  L("bounce", "Quantum Bounce", "Квантовый батут", { edge: 4, landing: 16, deckY: 0, landingY: -2, materials: M4, water: -8, tip: "tip_bounce" }),
  L("arch", "Neon Arch", "Неоновый мост", { x0: 0, x1: 12, rise: 2, height: 2, trussMat: "steel", materials: M4, water: -6, spikes: spikesUnder(0, 12, -4), tip: "tip_triangles" }),
  L("chain2", "Portal Loop", "Петля портала", { b1x1: 6, highY: 6, b2x0: 22, b2x1: 30, b1mat: "wood", b2mat: "steel", height: 2, materials: M4, tip: "tip_portal" }),
  L("pillar", "Crystal Pillar", "Кристальный столп", { x0: 0, rightX: 16, mid: 8, height: 2, trussMat: "steel", materials: M4, water: -8, spikes: spikesUnder(0, 16, -4), tip: "tip_steel" }),
  L("flat", "Flux Highway", "Шоссе потока", { x0: 0, x1: 12, height: 2, deckMat: "boost", trussMat: "steel", materials: M4, water: -7, spikes: spikesUnder(0, 12, -5), tip: "tip_boost" }),
  L("vault", "High Portal", "Высокий портал", { x1: 11, y1: 4, height: 2, trussMat: "steel", plateau: 7, exitDX: 14, finishDX: 24, materials: M4, tip: "tip_portal" }),
  // round 4 (3-25..3-32)
  L("king", "Spike Crown", "Корона шипов", { x0: 0, x1: 12, apexes: 2, rise: 2, stayMat: "steel", materials: M4, water: -7, spikes: spikesUnder(0, 12, -3.2), tip: "tip_spikes" }),
  L("susp", "Hanging Wires", "Висячие тросы", { x0: 0, x1: 16, towerY: 8, towerInset: 2, cableMat: "cable", materials: M4, water: -8, spikes: spikesUnder(0, 16, -4), tip: "tip_cable" }),
  L("launch", "Mirror Gate", "Зеркальные врата", { x1: 13, height: 2, trussMat: "steel", exitX: 23, exitY: 11, highY: 9, finish: 39, materials: M4, tip: "tip_portal" }),
  L("chain3", "Quantum Leap", "Квантовый скачок", { b1x1: 8, highY: 6, b2x0: 24, b2x1: 32, b1mat: "wood", b2mat: "steel", height: 2, materials: M4, tip: "tip_portal" }),
  L("bounce", "Lab Trampoline", "Лабораторный батут", { edge: 4, landing: 20, deckY: 0, landingY: -3, materials: M4, water: -9, tip: "tip_bounce" }),
  L("leap", "Rocket Rail", "Ракетные рельсы", { gap: 9, trussMat: "steel", jump: 12, materials: M4, tip: "tip_boost" }),
  L("cave", "Needle Cave", "Пещера шипов", { x0: 0, x1: 13, height: 2, trussMat: "steel", materials: M4, water: -7, spikes: spikesUnder(0, 13, -3.4), tip: "tip_spikes" }),
  L("catch", "Photon Gate", "Фотонные врата", { bridgeX0: -15, bridgeX1: 0, startY: 8, height: 2, trussMat: "steel", ledge: 4, portalX: 14, portalY: 1.3, exitX: 28, farX: 24, finish: 38, materials: M4, tip: "tip_portal" }),
  // round 5 (3-33..3-40)
  L("pillar", "Graviton Needle", "Гравитонная игла", { x0: 0, rightX: 18, mid: 9, height: 2, trussMat: "steel", materials: M4, water: -9, spikes: spikesUnder(0, 18, -5), tip: "tip_steel_road" }),
  L("islands", "Reactors", "Реакторы", { gaps: gaps([0, 8], [11, 19], [22, 30]), mode: "below", height: 2, trussMat: "steel", materials: M4, water: -9, spikes: spikesUnder(0, 30, -5), tip: "tip_steel_road" }),
  L("flat", "Spike Bridge", "Мост над шипами", { x0: 0, x1: 16, height: 2, deckMat: "steel_road", trussMat: "steel", materials: M4, water: -6, spikes: spikesUnder(0, 16, -3.2), tip: "tip_spikes" }),
  L("arch", "Singularity Arch", "Арка сингулярности", { x0: 0, x1: 17, rise: 2, height: 2, deckMat: "steel_road", trussMat: "steel", materials: M4, water: -8, spikes: spikesUnder(0, 17, -4), tip: "tip_triangles" }),
  L("hop", "Bounce Reactor", "Батут-реактор", { jump: 18, gap: 8, trussMat: "wood", materials: M4, spikes: spikesUnder(7, 21, -5), tip: "tip_mix" }),
  L("chain2", "Twin Gates", "Двойные врата", { b1x1: 10, highY: 7, b2x0: 28, b2x1: 36, b1mat: "steel", b2mat: "steel", height: 2, materials: M4, tip: "tip_portal" }),
  L("cave", "Cave of Needles", "Пещера игл", { x0: 0, x1: 16, height: 2, trussMat: "steel", materials: M4, water: -8, spikes: spikesUnder(0, 16, -4), tip: "tip_spikes" }),
  L("chain3", "Final Chamber", "Финальная камера", { b1x1: 12, highY: 7, b2x0: 30, b2x1: 42, b1mat: "steel", b2mat: "steel", height: 2, materials: M4, tip: "tip_portal" }),
];

// ----------------------------------------------------------------------------
// Chapter 4: Frozen Mountains (everything incl. bounce)
// ----------------------------------------------------------------------------
const CH4 = [
  // round 1
  H("bounce", "Trampoline"),
  H("hop", "Leap of Faith"),
  L("susp", "Frozen Wires", "Мёрзлые тросы", { x0: 0, x1: 13, y1: -1, towerY: 7, towerInset: 2, cableMat: "cable", materials: M4, water: -8, tip: "tip_cable" }),
  L("cave", "Ice Cave", "Ледяная пещера", { x0: 0, x1: 8, height: 2, trussMat: "steel", materials: M4, water: -8, tip: "tip_supports" }),
  H("bounce", "Portal Pinball"),
  H("leap", "Grand Finale"),
  L("flat", "Glacier Span", "Ледниковый пролёт", { x0: 0, x1: 11, height: 2, trussMat: "steel", materials: M4, water: -8, tip: "tip_steel" }),
  H("susp", "Suspension"),
  // round 2 (4-9..4-16)
  L("king", "Frozen Crown", "Мёрзлая корона", { x0: 0, x1: 11, rise: 3, stayMat: "cable", materials: M4, water: -8, tip: "tip_cable" }),
  L("launch", "Ice Portal", "Ледяной портал", { x1: 10, height: 2, trussMat: "steel", exitX: 20, exitY: 11, highY: 9, finish: 36, materials: M4, tip: "tip_portal" }),
  L("pillar", "Frozen Needle", "Ледяная игла", { x0: 0, rightX: 14, mid: 7, height: 2, trussMat: "steel", materials: M4, water: -10, spikes: spikesUnder(0, 14, -5), tip: "tip_steel" }),
  L("hump", "Snowdrift Wave", "Сугробная волна", { x0: 0, x1: 11, y1: 1, rise: 1, height: 2, trussMat: "steel", materials: M4, water: -8, tip: "tip_triangles" }),
  L("jump", "Snow Leap", "Снежный прыжок", { edge: 2, landing: 14, deckY: 0, landingY: -2, rampLen: 4, rampRise: 1.3, materials: M4, water: -8, spikes: spikesUnder(7, 14, -4), tip: "tip_boost" }),
  L("bounce", "Ice Trampoline", "Ледяной батут", { edge: 4, landing: 18, deckY: 0, landingY: -2, materials: M4, water: -8, tip: "tip_bounce" }),
  L("vault", "Frozen Gate", "Мёрзлые врата", { x1: 11, y1: 3, height: 2, trussMat: "steel", plateau: 7, exitDX: 14, finishDX: 24, materials: M4, tip: "tip_portal" }),
  H("flat", "Mad Span"),
  // round 3 (4-17..4-24)
  L("islands", "Ice Floes", "Ледяные поля", { gaps: gaps([0, 6], [9, 15]), ys: [1, 0, 2], mode: "above", height: 2, trussMat: "steel", materials: M4, water: -9, tip: "tip_steel" }),
  L("susp", "Blizzard Cables", "Тросы метели", { x0: 0, x1: 14, towerY: 7, towerInset: 2, cableMat: "cable", materials: M4, water: -9, spikes: spikesUnder(0, 14, -5), tip: "tip_cable" }),
  L("chain2", "Avalanche Gate", "Врата лавины", { b1x1: 8, highY: 7, b2x0: 25, b2x1: 34, b1mat: "steel", b2mat: "steel", height: 2, materials: M4, tip: "tip_portal" }),
  L("slope", "Summit Climb", "Подъём на вершину", { x0: 0, x1: 12, y0: 0, y1: 4, height: 2, trussMat: "steel", materials: M4, water: -9, tip: "tip_triangles" }),
  L("bounce", "Spike Bounce", "Батут над шипами", { edge: 4, landing: 20, deckY: 0, landingY: -3, materials: M4, water: -9, spikes: spikesUnder(10, 20, -4), tip: "tip_bounce" }),
  L("leap", "Ice Launch", "Ледяной запуск", { gap: 8, trussMat: "steel", jump: 12, landingY: -3, materials: M4, spikes: spikesUnder(20, 28, -5), tip: "tip_boost" }),
  L("under", "Under the Ice", "Подо льдом", { x0: 0, x1: 15, height: 2, mode: "below", trussMat: "steel", materials: M4, water: -10, tip: "tip_supports" }),
  L("arch", "Snowbow Arch", "Снежная арка", { x0: 0, x1: 13, y1: 1, rise: 2, height: 2, trussMat: "steel", materials: M4, water: -8, tip: "tip_triangles" }),
  // round 4 (4-25..4-32)
  L("king", "Crown of Peaks", "Корона вершин", { x0: 0, x1: 16, apexes: 2, rise: 3, stayMat: "cable", deckMat: "steel_road", materials: M4, water: -9, tip: "tip_cable" }),
  L("susp", "Summit Cableway", "Тросовый пик", { x0: 0, x1: 16, towerY: 9, towerInset: 2, cableMat: "cable", materials: M4, water: -9, tip: "tip_cable" }),
  L("catch", "Glacier Gate", "Ледниковые врата", { bridgeX0: -12, bridgeX1: 0, startY: 8, height: 2, trussMat: "steel", ledge: 4, portalX: 14, portalY: 1.3, exitX: 28, farX: 24, finish: 38, materials: M4, tip: "tip_portal" }),
  L("islands", "Frozen Islands", "Мёрзлые острова", { gaps: gaps([0, 7], [10, 16], [19, 26]), ys: [0, 1, 1, 0], mode: "below", height: 2, trussMat: "steel", materials: M4, water: -10, spikes: spikesUnder(0, 26, -6), tip: "tip_supports" }),
  L("bounce", "Summit Catapult", "Катапульта вершины", { edge: 4, landing: 28, deckY: 0, landingY: -5, materials: M4, water: -11, spikes: spikesUnder(12, 28, -6), tip: "tip_mix" }),
  L("hop", "Avalanche Launch", "Лавинный запуск", { jump: 18, gap: 10, landingY: -3, trussMat: "steel", materials: M4, tip: "tip_mix" }),
  L("flat", "Frozen Highway", "Ледяное шоссе", { x0: 0, x1: 15, height: 2, deckMat: "steel_road", trussMat: "steel", materials: M4, water: -8, spikes: spikesUnder(0, 15, -5), tip: "tip_spikes" }),
  L("cave", "Glacier Tunnel", "Ледниковый тоннель", { x0: 0, x1: 15, height: 2, trussMat: "steel", materials: M4, water: -9, spikes: spikesUnder(0, 15, -5), tip: "tip_spikes" }),
  // round 5 (4-33..4-40)
  L("pillar", "Titan Pylon", "Титан-пилон", { x0: 0, rightX: 19, mid: 9, height: 2, deckMat: "steel_road", trussMat: "steel", materials: M4, water: -10, tip: "tip_steel_road" }),
  L("islands", "Four Floes", "Четыре льдины", { gaps: gaps([0, 6], [9, 15], [18, 24], [27, 33]), ys: [0, 1, 2, 1, 0], mode: "above", height: 2, trussMat: "steel", materials: M4, water: -10, tip: "tip_steel" }),
  L("king", "Colossus Pier", "Опора колосса", { x0: 0, x1: 17, apexes: 2, rise: 3, stayMat: "cable", deckMat: "steel_road", materials: M4, water: -10, tip: "tip_cable" }),
  L("arch", "Aurora Arch", "Арка сияния", { x0: 0, x1: 18, rise: 2, height: 2, deckMat: "steel_road", trussMat: "steel", materials: M4, water: -9, tip: "tip_triangles" }),
  L("hop", "Snow Catapult", "Снежная катапульта", { jump: 20, gap: 9, landingY: -4, trussMat: "steel", materials: M4, tip: "tip_mix" }),
  L("chain3", "Polar Crossing", "Полярный переход", { b1x1: 10, highY: 7, b2x0: 28, b2x1: 38, b1mat: "steel", b2mat: "steel", height: 2, materials: M4, tip: "tip_portal" }),
  L("pillar", "Frozen Pylon", "Замёрзший пилон", { x0: 0, rightX: 22, mid: 11, height: 2, trussMat: "steel", materials: M4, water: -10, tip: "tip_steel_road" }),
  L("flat", "Ultimate Summit", "Абсолютная вершина", { x0: 0, x1: 22, height: 2, mode: "both", deckMat: "steel_road", trussMat: "steel", materials: M4, water: -10, tip: "tip_stars" }),
];

const CHAPTERS = { 1: CH1, 2: CH2, 3: CH3, 4: CH4 };

// What the player sees before building: two levels with equal terrain feel like the same level.
function signature(lvl) {
  const far = (v) => Math.max(-20, Math.min(lvl.finish + 5, v)); // ground beyond the screen does not count
  return JSON.stringify({
    g: (lvl.ground || []).map((g) => [far(g[0]), far(g[1]), g[2]]), r: lvl.ramps || [], b: lvl.blocks || [], a: lvl.anchors || [],
    p: lvl.portals || [], s: lvl.spikes || [], st: lvl.start, f: lvl.finish,
  });
}

// Text of a chapter file up to its first generated level.
function keptText(chNum, kept) {
  const file = path.join(ROOT, `game/levels/chapter${chNum}.lua`);
  const src = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const firstGen = src.indexOf(`id = "${chNum}-${kept + 1}"`);
  if (firstGen < 0) throw new Error(`chapter ${chNum}: level ${chNum}-${kept + 1} not found`);
  return src.slice(0, src.lastIndexOf("\n\t\t{", firstGen) + 1);
}

// Updates budget and reference bridge of a level kept as text; everything else stays as written.
function patchText(text, lvl) {
  const at = text.indexOf(`id = "${lvl.id}"`);
  if (at < 0) throw new Error(`${lvl.id} not found in the kept text`);
  let end = text.indexOf("\n\t\t},", at);
  let block = text.slice(at, end);
  block = block.replace(/budget = \d+/, `budget = ${lvl.budget}`);
  const sol = lvl.solution.map((s) => `\t\t\t\t{ "${s[0]}", ${s.slice(1).join(", ")} },`).join("\n");
  block = block.replace(/solution = \{\n[\s\S]*?\n\t\t\t\},/, `solution = {\n${sol}\n\t\t\t},`);
  return text.slice(0, at) + block + text.slice(end);
}

function collect() {
  const loaded = loadAllChapters();
  const byName = {};
  for (const ch of loaded) for (const l of ch.levels) byName[`${ch.chapterIndex}:${l.name.en}`] = l;
  const jobs = [];
  for (const chNum of [1, 2, 3, 4]) {
    const kept = chNum === 1 ? TEXT_LEVELS : 0;
    if (kept + CHAPTERS[chNum].length !== 40) throw new Error(`chapter ${chNum}: ${kept + CHAPTERS[chNum].length} levels`);
    for (let i = 0; i < kept; i++) {
      jobs.push({ ch: chNum, num: i + 1, kind: TEXT_KINDS[i], text: true, lvl: loaded[0].levels[i] });
    }
    CHAPTERS[chNum].forEach((spec, i) => {
      const num = kept + i + 1;
      const id = `${chNum}-${num}`;
      let lvl;
      if (spec.hand) {
        lvl = byName[`${chNum}:${spec.en}`];
        if (!lvl) throw new Error(`${id}: no level named "${spec.en}" in chapter ${chNum}`);
        lvl = { ...lvl, ...spec.opts, id };
      } else {
        lvl = BUILD[spec.type]({ grid: true, ...spec.opts, id, name: { en: spec.en, ru: spec.ru } });
        lvl.tip = spec.opts.tip;
      }
      jobs.push({ ch: chNum, num, kind: spec.type, lvl });
    });
  }
  return jobs;
}

// Everything a measurement depends on besides the level itself.
function codeHash() {
  const h = crypto.createHash("sha1");
  const add = (dir) => {
    for (const f of fs.readdirSync(path.join(ROOT, dir)).sort()) {
      if (f.endsWith(".lua")) h.update(fs.readFileSync(path.join(ROOT, dir, f)));
    }
  };
  ["game/physics", "game/bridge"].forEach(add);
  for (const f of ["game/core/run.lua", "game/config/materials.lua", "game/config/vehicles.lua", "game/config/tuning.lua",
    "tests/lean.lua", "tests/level_check.lua", "tools/gen/level_batch.lua"]) h.update(fs.readFileSync(path.join(ROOT, f)));
  return h.digest("hex");
}

async function measureCached(jobs) {
  const file = path.join(ROOT, "build/campaign_cache.json");
  const code = codeHash();
  let cache = {};
  try { cache = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { /* first run */ }
  if (cache.code !== code) cache = { code, levels: {} };
  const key = (j) => crypto.createHash("sha1").update(STRESS_LIMIT + levelToLua({ ...j.lvl, budget: 0, tip: "", name: { en: "", ru: "" } })).digest("hex");
  for (const j of jobs) { j.key = key(j); j.res = cache.levels[j.key]; }
  const todo = jobs.filter((j) => !j.res);
  if (todo.length) await measure(todo);
  for (const j of todo) if (j.res) cache.levels[j.key] = j.res;
  fs.writeFileSync(file, JSON.stringify(cache));
  console.log(`${jobs.length - todo.length} levels from cache, ${todo.length} simulated`);
}

// Runs level_batch.lua over the levels in parallel processes.
function measure(jobs) {
  const file = path.join(ROOT, "build/campaign_batch.lua");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "return {\n" + jobs.map((j) => `{ limit = ${STRESS_LIMIT}, lvl = ${levelToLua({ ...j.lvl, budget: 99999 })} },`).join("\n") + "\n}\n");
  const n = Math.max(1, Math.floor(os.cpus().length / 2));
  const worker = path.join(__dirname, "level_batch.lua").replace(/\\/g, "/");
  const runs = [];
  for (let i = 1; i <= n; i++) {
    runs.push(new Promise((resolve, reject) => {
      const p = spawn(native.luajit(), [native.BOOT, ROOT.replace(/\\/g, "/"), worker, file.replace(/\\/g, "/")], { cwd: ROOT, env: { ...process.env, SHARD: `${i}/${n}` } });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (out += d));
      p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(out.slice(-2000)))));
    }));
  }
  return Promise.all(runs).then((outs) => {
    for (const line of outs.join("").split(/\r?\n/)) {
      if (!line.startsWith("LVL|")) continue;
      const [, i, ok, msg, cost, stress, time, leanCost, leanBeams, sol, coins] = line.split("|");
      const list = (s) => (s ? s.split(";").map((b) => b.split(",").map((v, k) => (isNaN(v) ? v : Number(v)))) : []);
      jobs[i - 1].res = { ok: ok === "1", msg, cost: +cost, stress: +stress, time: +time, leanCost: +leanCost, leanBeams: +leanBeams, solution: list(sol), coins: list(coins) };
    }
  });
}

const up50 = (v) => Math.ceil(v / 50) * 50;

async function main() {
  const write = process.argv.includes("--write");
  if (!native.luajit()) throw new Error("Defold (with its LuaJIT) is required to build the campaign, see tools/lua.js");
  const jobs = collect();
  await measureCached(jobs);
  let failed = false;
  const sigs = new Map();
  for (const j of jobs) {
    const { lvl, res } = j;
    if (!res || !res.ok) {
      failed = true;
      console.log(`FAIL ${lvl.id} ${lvl.name.en}: ${res ? res.msg : "no result"}`);
      continue;
    }
    lvl.solution = res.solution;
    // 1-1 is the tutorial: its tiny budget is part of the lesson
    if (lvl.id !== "1-1") lvl.budget = up50(res.cost * slack(j.num));
    j.par = Math.min(lvl.budget, up50(res.cost * PAR));
    const sig = signature(lvl);
    if (sigs.has(sig)) { failed = true; console.log(`FAIL ${lvl.id}: same geometry as ${sigs.get(sig)}`); }
    sigs.set(sig, lvl.id);
  }
  // player path order for reading the curve
  const path_ = [];
  for (let b = 0; b < 5; b++) for (let c = 1; c <= 4; c++) for (let n = 1; n <= BLOCK; n++) path_.push(jobs.find((j) => j.ch === c && j.num === b * BLOCK + n));
  for (const j of path_) {
    if (!j.res || !j.res.ok) continue;
    const r = j.res;
    console.log(`${j.lvl.id.padEnd(5)} ${j.kind.padEnd(7)} ${"#".repeat(r.solution.length).padEnd(30)} ${String(r.solution.length).padStart(2)} pcs $${r.cost}/${j.lvl.budget} (${(r.cost / j.lvl.budget).toFixed(2)}, least ${(r.leanCost / j.lvl.budget).toFixed(2)}) stress ${r.stress.toFixed(2)} t=${r.time} coins ${r.coins.length} ${r.msg === "ok" ? "" : "[" + r.msg + "] "}${j.lvl.name.en}`);
  }
  if (failed) { process.exitCode = 1; console.log("nothing written: fix the failures first"); return; }
  if (!write) { console.log("dry run: pass --write to update game/levels"); return; }
  for (const chNum of [1, 2, 3, 4]) {
    const mine = jobs.filter((j) => j.ch === chNum);
    let out = keptText(chNum, chNum === 1 ? TEXT_LEVELS : 0);
    for (const j of mine) if (j.text) out = patchText(out, j.lvl);
    out += mine.filter((j) => !j.text).map((j) => levelToLua(j.lvl) + ",").join("\n") + "\n\t},\n}\n";
    fs.writeFileSync(path.join(ROOT, `game/levels/chapter${chNum}.lua`), out, "utf8");
  }
  const meta = jobs.map((j) => `\t["${j.lvl.id}"] = { kind = "${j.kind}", par = ${j.par}, coins = { ${j.res.coins.map((c) => `{ ${c.join(", ")} }`).join(", ")} } },`);
  fs.writeFileSync(path.join(ROOT, "game/levels/meta.lua"), `-- Generated by tools/gen/build_campaign.js --write. Per level: archetype, medal price (build for
-- this much or less to earn the thrift medal) and coins on the path of the reference run.
return {
${meta.join("\n")}
}
`, "utf8");
  console.log("saved game/levels/chapter1..4.lua and meta.lua");
}

main().catch((e) => { console.error(e.message); process.exit(1); });
