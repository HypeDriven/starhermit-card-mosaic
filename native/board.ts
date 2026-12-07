import { localizedStyle as __l10nStyle } from "./l10n/font.ts";
// The mosaic board as the browser build's DOM felt panel drew it (index.html
// #board-container, js/ui.js, css/style.css): the felt panel (with the
// detailed table's sheen and inner shadow), the grid of cells and the tray
// below it (beside it on short landscape screens). Every cell and tray slot
// is a ui.widget button with the old button's accessible name ("Row 1 column
// 2, card with Wave north, …"), so Tab, the arrows, Enter/Space and a pad's
// D-pad and South move over and press them as they did the DOM buttons, and
// a tap or click on one does what it did. The look per cell: legal placement
// tint and border, the selection outline, the lockable double border, the
// mismatch tint, the green match bars on matched sides, the pulsing hint
// ring, the locked border and the lock seal; the cards with their four edge
// motifs and the centre medallion (motifs.ts), turned by a quarter turn with
// the old 0.18 s transition; the selected tray card lifting 6 px; the glow
// over the panel when a move matched more edges. Everything is drawn with
// starhermit:draw inside the widgets (no images), in logical pixels times
// the UI's scale.
import { frame } from "starhermit:engine";
import * as draw from "starhermit:draw";
import * as ui from "starhermit:ui";
import { analyzeBoard, effectiveEdges, cellXY, neighbors, directionBetween } from "../js/rules.js";
import { MOTIFS } from "../js/content.js";
import { tr, N } from "./i18n.ts";
import { drawMotif } from "./motifs.ts";
import { app, onCell, onTray, round, session, view } from "./main.ts";
import { currentPalette, mix, type Palette } from "./style.ts";

type State = NonNullable<typeof session>["state"];
type Card = State["cards"][string];

const GAP = 8;
const PAD = 12;
const BORDER = 3;
const TRAY_GAP = 12;
let detailed = true;
export function setDetailed(on: boolean): void { detailed = on; }

// --- per-card and per-slot animation -----------------------------------------------------
const turn = new Map<string, number>(); // displayed quarter turns (fractional while animating)
const studioTurnTarget = new Map<string, number>();
const lift = new Map<number, number>();  // tray slot lift 0–1
let analysis: { tick: number; links: Set<number>[]; badLinks: Set<number>[]; mismatch: Set<number> } | null = null;
let studioOfferCell: number | null = null;

/** A new round's board: cards at their turns, no lift. */
export function reset(state: State): void {
  turn.clear();
  studioTurnTarget.clear();
  lift.clear();
  analysis = null;
  studioOfferCell = null;
  for (const id of Object.keys(state.cards)) turn.set(id, state.cards[id]!.rot);
}
/** Session events (the DOM build animated only through its classes). */
export function playEvents(events: { type: string; card?: string; rot?: number; cell?: number }[], state: State): void {
  analysis = null;
  if (state.mechanics.studio) {
    if (events.some(event => event.type === "undo")) { reset(state); return; }
    for (const id of turn.keys()) {
      if (!state.cards[id]) turn.delete(id);
    }
    for (const id of studioTurnTarget.keys()) {
      if (!state.cards[id]) studioTurnTarget.delete(id);
    }
    for (const event of events) {
      if (event.type === "studioOffer") studioOfferCell = event.cell ?? null;
      else if (event.type === "place" || event.type === "recall") studioOfferCell = null;
      if (!event.card || event.rot === undefined) continue;
      const previous = studioTurnTarget.get(event.card) ?? turn.get(event.card) ?? event.rot;
      studioTurnTarget.set(event.card, previous + ((event.rot - previous % 4 + 4) % 4));
    }
  }
}

/** The widget to focus when the round starts or the arrows wake the board. */
export function firstFocus(): string {
  const s = session;
  if (s) {
    const slot = s.state.tray.findIndex((c: string | null) => c !== null);
    if (slot >= 0) return `tray-${slot}`;
  }
  return "cell-0";
}

function syncAnalysis(state: State): NonNullable<typeof analysis> {
  if (analysis && analysis.tick === state.tick) return analysis;
  const a = analyzeBoard(state);
  const links = state.cells.map(() => new Set<number>());
  const badLinks = state.cells.map(() => new Set<number>());
  const mismatch = new Set<number>();
  for (const p of a.pairs) {
    if (p.open) continue;
    if (p.matched) { links[p.a]!.add(p.dir); links[p.b]!.add((p.dir + 2) % 4); }
    else { badLinks[p.a]!.add(p.dir); badLinks[p.b]!.add((p.dir + 2) % 4); mismatch.add(p.a); mismatch.add(p.b); }
  }
  analysis = { tick: state.tick, links, badLinks, mismatch };
  return analysis;
}

// --- layout ------------------------------------------------------------------------------
export interface BoardLayout { panelW: number; panelH: number; cell: number; slotW: number; slotH: number; trayCols: number; trayRows: number; side: boolean; gap: number }
/**
 * The panel's size in `availW` × `availH` logical pixels, as the CSS sized it:
 * a definite width (at most 600 and 92 % of the shorter window side), the
 * grid filling it, the tray slots 52–84 px wide (12 % of the shorter side; up to
 * 120 px on boards of nine cells or fewer)
 * wrapping under it, everything shrunk to fit a short window; `side` puts the
 * tray in a column beside the grid (the landscape phone layout).
 */
export function layoutBoard(state: State, availW: number, availH: number, vmin: number, side: boolean): BoardLayout {
  const { w, h } = state.grid;
  const n = state.tray.length;
  const studio = !!state.mechanics.studio;
  const gap = studio ? (vmin < 500 ? 4 : 6) : GAP;
  const inset = (PAD + BORDER) * 2;
  let slotW = Math.max(44, Math.min(84, Math.max(52, vmin * 0.12)));
  // Small and medium boards hand the player large, easy-to-read tray cards.
  if (!side && w * h <= 9) slotW = Math.max(slotW, Math.min(120, vmin * 0.24));
  else if (!side && w * h <= 16) slotW = Math.max(slotW, Math.min(92, vmin * 0.16));
  if (side) slotW = Math.max(40, Math.min(64, availH * 0.11));
  let panelW = Math.min(availW, vmin * (studio ? 0.96 : 0.92), 600);
  for (let iter = 0; iter < 3; iter++) {
    if (side) {
      const trayCols = Math.max(1, Math.min(studio && availW < 560 ? 1 : 2, n));
      const trayW = trayCols * slotW + (trayCols - 1) * gap;
      const gridAvailW = Math.min(availW - inset - TRAY_GAP - trayW, 600);
      const cellW = (gridAvailW - gap * (w - 1)) / w;
      const cellH = (availH - inset - gap * (h - 1)) / h;
      const cell = Math.max(24, Math.floor(Math.min(cellW, cellH)));
      const gridW = cell * w + gap * (w - 1), gridH = cell * h + gap * (h - 1);
      const trayRows = Math.ceil(n / trayCols);
      const slotH = slotW / 0.86;
      const trayH = trayRows * slotH + (trayRows - 1) * gap;
      if (trayH > availH - inset && iter < 2) { slotW *= (availH - inset) / trayH; continue; }
      return { panelW: gridW + TRAY_GAP + trayW + inset, panelH: Math.max(gridH, trayH) + inset, cell, slotW, slotH, trayCols, trayRows, side, gap };
    }
    const gridW0 = panelW - inset;
    const trayCols = Math.max(1, Math.min(n, Math.floor((gridW0 + gap) / (slotW + gap))));
    const trayRows = Math.ceil(n / trayCols);
    const slotH = slotW / 0.86;
    const trayH = trayRows * slotH + (trayRows - 1) * gap + 18;
    const cellW = (gridW0 - gap * (w - 1)) / w;
    const cellH = (availH - inset - TRAY_GAP - trayH - gap * (h - 1)) / h;
    let cell = Math.floor(Math.min(cellW, cellH));
    if (cell < 30 && iter < 2) { slotW = Math.max(36, slotW * 0.75); continue; }
    cell = Math.max(24, cell);
    const gridW = cell * w + gap * (w - 1), gridH = cell * h + gap * (h - 1);
    if (gridW < gridW0) panelW = Math.max(gridW, Math.min(trayCols * (slotW + gap) + 20, gridW0)) + inset;
    return { panelW, panelH: gridH + TRAY_GAP + trayH + inset, cell, slotW, slotH, trayCols, trayRows, side, gap };
  }
  return { panelW, panelH: availH, cell: 24, slotW, slotH: slotW / 0.86, trayCols: 1, trayRows: n, side, gap };
}

// --- descriptions --------------------------------------------------------------------------
function cardDescription(card: Card): string {
  const eff = effectiveEdges(card) as number[];
  const dirs = [N("{motif} north"), N("{motif} east"), N("{motif} south"), N("{motif} west")];
  return tr("card with {edges}", { edges: eff.map((m, d) => tr(dirs[d]!, { motif: tr(MOTIFS[m]!.name) })).join(", ") });
}

// --- drawing helpers ---------------------------------------------------------------------
const HC = (): boolean => ui.preferences().highContrast;
function seal(cx: number, cy: number, k: number, color: string): void {
  const r = 9 * k;
  const ring: [number, number][] = [];
  for (let i = 0; i < 18; i++) { const a = (i / 18) * Math.PI * 2; ring.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); }
  draw.polygon(ring, color);
  const s = (14 / 16) * k;
  const pts: [number, number][] = [[-3, -1], [-3, -3]];
  for (let i = 1; i < 8; i++) { const a = Math.PI + (i / 8) * Math.PI; pts.push([Math.cos(a) * 3, -3 + Math.sin(a) * 3]); }
  pts.push([3, -3], [3, -1], [4, -1], [4, 5], [-4, 5], [-4, -1]);
  draw.polygon(pts.map(([x, y]) => [cx + x * s, cy + y * s] as [number, number]), "#ffffff");
}

/** A card filling (x, y, w, h) window pixels: face, border, connected mosaic channels, edge motifs and studio medallion, turned `q` quarter turns. */
function drawCard(x: number, y: number, w: number, h: number, card: Card, q: number, k: number, pal: Palette, alpha = 1): void {
  const t = pal.theme;
  const hc = HC();
  const bw = (hc ? 3 : 2);
  const faceColor = alpha < 1 ? mix(t.cardFace, alpha, "transparent") : t.cardFace;
  const bg: ui.Fill[] = detailed && !hc && alpha >= 1
    ? [{ type: "linear", angle: 145, stops: [{ color: "#ffffff8c", at: 0 }, { color: "#ffffff00", at: 0.38 }, { color: "#00000000", at: 0.7 }, { color: "#0000000d", at: 1 }] }, faceColor]
    : [faceColor];
  draw.box(x, y, w, h, {
    background: bg,
    border: { width: bw, color: hc ? t.text : alpha < 1 ? mix(t.cardEdge, alpha, "transparent") : t.cardEdge },
    radius: 7,
    shadow: alpha < 1 ? undefined : detailed ? [{ y: 1, blur: 1, color: "#0000002e" }, { y: 4, blur: 9, color: "#00000047" }, { y: 1, inset: true, color: "#ffffff99" }] : { y: 2, blur: 5, color: "#00000040" },
  });
  const f = Math.min(w, h) - bw * 2 * k;
  const cx = x + w / 2, cy = y + h / 2;
  const angle = (q * Math.PI) / 2;
  const ringD = f * 0.28;
  const rOut = f / 2 - 0.5 * k;
  const rIn = ringD / 2;
  const wOut = f * 0.26;
  const wIn = ringD * 0.28;
  const m = Math.min(f * 0.26, Math.max(11 * k, Math.min(40 * k, f * 0.22)));
  const edgeR = (rOut + rIn) / 2 + 1.5 * k;
  const colors = pal.motifs;
  for (let d = 0; d < 4; d++) {
    const a = -Math.PI / 2 + d * (Math.PI / 2) + angle;
    const ux = Math.cos(a), uy = Math.sin(a);
    const px = -uy, py = ux;
    const id = card.edges[d]!;
    const col = colors[id]!;
    // Tapered mosaic ribbon connecting each edge motif cleanly into the center medallion
    if (!hc) {
      const p1: [number, number] = [cx + ux * rOut + px * wOut, cy + uy * rOut + py * wOut];
      const p2: [number, number] = [cx + ux * rOut - px * wOut, cy + uy * rOut - py * wOut];
      const p3: [number, number] = [cx + ux * rIn - px * wIn, cy + uy * rIn - py * wIn];
      const p4: [number, number] = [cx + ux * rIn + px * wIn, cy + uy * rIn + py * wIn];
      const fill = alpha < 1 ? mix(mix(col, 0.22, t.cardFace), alpha, "transparent") : mix(col, 0.20, t.cardFace);
      const trim = alpha < 1 ? mix(mix(col, 0.42, t.cardFace), alpha, "transparent") : mix(col, 0.40, t.cardFace);
      draw.polygon([p1, p2, p3, p4], fill);
      draw.line(p1[0], p1[1], p4[0], p4[1], trim, 1.1 * k);
      draw.line(p2[0], p2[1], p3[0], p3[1], trim, 1.1 * k);
    }
    drawMotif(id, cx + ux * edgeR, cy + uy * edgeR, m, angle, alpha < 1 ? mix(col, alpha, "transparent") : col);
  }
  if (ringD > 12 * k) {
    draw.box(cx - ringD / 2, cy - ringD / 2, ringD, ringD, {
      background: faceColor,
      border: { width: 1.25, color: alpha < 1 ? mix(t.cardEdge, alpha, "transparent") : t.cardEdge },
      radius: ringD / k,
    });
    const dr = ringD * 0.22;
    draw.polygon([[cx, cy - dr], [cx + dr, cy], [cx, cy + dr], [cx - dr, cy]], alpha < 1 ? mix(t.cardEdge, alpha, "transparent") : t.cardEdge);
  }
  if (card.locked) seal(x + w - 3 * k, y + 3 * k, k, t.match);
}

function pulse(): number { return 0.5 - 0.5 * Math.cos(frame().time * Math.PI * 2); }

// --- the panel ---------------------------------------------------------------------------
/** Builds the panel at the current place in the UI (`L` from layoutBoard). */
export function buildBoard(L: BoardLayout): void {
  const s = session;
  if (!s) return;
  const state = s.state;
  const v = view();
  const pal = currentPalette();
  const t = pal.theme;
  const an = syncAnalysis(state);
  const busy = app.phase !== "active" || app.overlays.length > 0;
  const legal = new Set(v.legalCells);
  const lockable = new Set(v.lockableCells);
  const dt = Math.min(0.1, frame().delta);
  const rm = ui.preferences().reducedMotion;
  // the quarter turns ease toward the state's (0.18 s ease-out)
  for (const id of Object.keys(state.cards)) {
    const target = studioTurnTarget.get(id) ?? state.cards[id]!.rot;
    let cur: number = turn.get(id) ?? target;
    if (rm) cur = target;
    // turn forward the short way (rotations only add quarter turns)
    if (cur > target) cur = target;
    cur += (target - cur) * Math.min(1, dt * 18);
    if (Math.abs(target - cur) < 0.01) cur = target;
    turn.set(id, cur);
  }
  const flourish = Math.max(0, 1 - (frame().time - app.flourishAt) / 0.7);
  const glow = flourish > 0 && !rm ? Math.sin(Math.min(1, (1 - flourish) / 0.4) * Math.PI / 2) * (flourish < 0.6 ? flourish / 0.6 : 1) : 0;
  const panelStyle: ui.Style = {
    width: L.panelW, height: L.panelH,
    ...(detailed ? {
      background: [{ type: "radial", center: { x: 0.5, y: 0.35 }, stops: ["#ffffff12", "#ffffff00"] }, pal.feltPanel],
      shadow: [
        { y: 14, blur: 34, color: "#00000080" }, { y: 3, blur: 8, color: "#00000040" },
        { spread: 2, inset: true, color: pal.feltRim }, { blur: 40, inset: true, color: "#00000047" },
        ...(glow > 0 ? [{ blur: 20, spread: 2, color: mix(t.match, glow, "transparent") }] : []),
      ],
    } : glow > 0 ? { shadow: [{ y: 10, blur: 30, color: "#00000073" }, { spread: 2, inset: true, color: pal.feltRim }, { blur: 20, spread: 2, color: mix(t.match, glow, "transparent") }] } : {}),
  };
  const { w } = state.grid;
  const gridBlock = (): void => {
    ui.grid("board-grid", () => {
      for (let i = 0; i < state.cells.length; i++) cellWidget(i, state, L.cell, legal, lockable, an, busy, pal);
    }, { columns: Array.from({ length: w }, () => L.cell), gap: L.gap });
  };
  const trayWell: ui.Style = {
    background: mix(t.feltLine, 0.88, "#000000"),
    radius: 12,
    border: { width: 1.5, color: mix(pal.feltRim, 0.45, "transparent") },
    ...(detailed ? { shadow: { y: 2, blur: 8, inset: true, color: "#00000045" } } : {}),
  };
  const trayBlock = (): void => {
    ui.style(__l10nStyle(trayWell)).column("tray", () => {
      for (let r = 0; r < L.trayRows; r++) {
        ui.row(`tray-r${r}`, () => {
          for (let c = 0; c < L.trayCols; c++) {
            const i = r * L.trayCols + c;
            if (i < state.tray.length) trayWidget(i, state, L, busy, pal);
          }
        }, { spacing: L.gap });
      }
    }, { spacing: L.gap, align: "center", padding: { top: 8, bottom: 8, start: 10, end: 10 } });
  };
  ui.style(__l10nStyle("felt-panel"), __l10nStyle(panelStyle)).id("board").column("board", () => {
    if (L.side) ui.row("board-row", () => { gridBlock(); trayBlock(); }, { spacing: TRAY_GAP, align: "center" });
    else { gridBlock(); trayBlock(); }
  }, { spacing: TRAY_GAP, align: "center", justify: "center" });
}

function cellWidget(i: number, state: State, size: number, legal: Set<number>, lockable: Set<number>, an: NonNullable<typeof analysis>, busy: boolean, pal: Palette): void {
  const cardId = state.cells[i];
  const card = cardId !== null && cardId !== undefined ? state.cards[cardId]! : null;
  const { x, y } = cellXY(state, i);
  let label = tr("Row {r} column {c}", { r: y + 1, c: x + 1 }) + ", ";
  if (!card) label += legal.has(i) ? tr("empty, legal placement") : tr("empty");
  else {
    label += cardDescription(card);
    if (card.locked) label += tr(", locked");
    else if (an.mismatch.has(i)) label += tr(", has mismatched edges");
  }
  const selected = round.selectedCell === i || (round.selectedTray !== null && studioOfferCell === i);
  const indirectHint = !!round.hint && round.hint.cell == null && round.hint.tray == null;
  const isHint = round.hint?.cell === i || (indirectHint && !card);
  const res = ui.id(`cell-${i}`).widget(label, {
    role: "button", size: { width: size, height: size }, disabled: busy,
    draw: (r, st) => {
      const k = st.scale;
      const t = pal.theme;
      const hc = st.highContrast;
      const rad = 10;
      const isLegal = !card && legal.has(i);
      if (isHint && !st.reducedMotion) draw.box(r.x, r.y, r.width, r.height, { radius: rad, shadow: { spread: (2.5 + 5 * pulse()), color: pal.hintGlow } });
      const fill = an.mismatch.has(i) ? pal.cellMismatch : isLegal ? pal.cellLegal : pal.cell;
      const borderColor = hc ? (isLegal ? t.select : t.text) : isLegal ? t.select : (card?.locked || lockable.has(i)) ? t.match : pal.cellBorder;
      draw.box(r.x, r.y, r.width, r.height, {
        background: fill, radius: rad,
        border: { width: hc ? 3 : 2, color: borderColor, ...(lockable.has(i) && !hc ? { style: "double" as const } : {}) },
        ...(detailed ? { shadow: { y: 2, blur: 6, inset: true, color: "#00000038" } } : {}),
      });
      const clip = { clip: { x: r.x, y: r.y, width: r.width, height: r.height } };
      const b = 4.5 * k;
      const spanW = (r.width - 10 * k) * 0.56;
      const spanH = (r.height - 10 * k) * 0.56;
      const drawEdgeBar = (dir: number, color: string): void => {
        if (dir === 0) draw.roundRect(r.x + (r.width - spanW) / 2, r.y + 1.5 * k, spanW, b, b / 2, color, clip);
        else if (dir === 1) draw.roundRect(r.x + r.width - 1.5 * k - b, r.y + (r.height - spanH) / 2, b, spanH, b / 2, color, clip);
        else if (dir === 2) draw.roundRect(r.x + (r.width - spanW) / 2, r.y + r.height - 1.5 * k - b, spanW, b, b / 2, color, clip);
        else draw.roundRect(r.x + 1.5 * k, r.y + (r.height - spanH) / 2, b, spanH, b / 2, color, clip);
      };
      if (card) {
        drawCard(r.x + 3 * k, r.y + 3 * k, r.width - 6 * k, r.height - 6 * k, card, turn.get(card.id) ?? card.rot, k, pal);
        // matched (green) and mismatched (coral) edge bars drawn over the card rim so connections read at a glance
        for (const d of an.links[i]!) drawEdgeBar(d, t.match);
        for (const d of an.badLinks[i]!) drawEdgeBar(d, t.invalid);
      } else if (isLegal && !busy && round.selectedTray !== null && (st.hovered || st.focused)) {
        // Live hover/focus preview of the held tray card with green/coral edge-compatibility bars
        const heldId = state.tray[round.selectedTray];
        const held = heldId ? state.cards[heldId] : null;
        if (held) {
          drawCard(r.x + 3 * k, r.y + 3 * k, r.width - 6 * k, r.height - 6 * k, held, turn.get(held.id) ?? held.rot, k, pal, 0.72);
          const eff = effectiveEdges(held) as number[];
          for (const nb of neighbors(state, i) as number[]) {
            const nid = state.cells[nb];
            if (!nid) continue;
            const dir = directionBetween(state, i, nb) as number;
            const nEff = effectiveEdges(state.cards[nid]!) as number[];
            drawEdgeBar(dir, eff[dir] === nEff[(dir + 2) % 4] ? t.match : t.invalid);
          }
        }
      }
      if (selected) draw.strokeRoundRect(r.x - 4 * k, r.y - 4 * k, r.width + 8 * k, r.height + 8 * k, (rad + 4) * k, t.select, 3 * k);
      if (isHint) draw.strokeRoundRect(r.x - 3 * k, r.y - 3 * k, r.width + 6 * k, r.height + 6 * k, (rad + 3) * k, t.select, 2.5 * k);
    },
  });
  if (res.activated && !busy) onCell(i);
}

function trayWidget(i: number, state: State, L: BoardLayout, busy: boolean, pal: Palette): void {
  const cardId = state.tray[i];
  const card = cardId !== null && cardId !== undefined ? state.cards[cardId]! : null;
  const selected = round.selectedTray === i;
  const indirectHint = !!round.hint && round.hint.cell == null && round.hint.tray == null;
  const isHint = round.hint?.tray === i || (indirectHint && !!card);
  const rm = ui.preferences().reducedMotion;
  let l = lift.get(i) ?? 0;
  const want = selected ? 1 : 0;
  l = rm ? want : l + (want - l) * Math.min(1, Math.min(0.1, frame().delta) * 22);
  lift.set(i, l);
  const label = tr("Tray slot {n}", { n: i + 1 }) + ", " + (card ? cardDescription(card) : tr("empty"));
  const res = ui.id(`tray-${i}`).widget(label, {
    role: "button", size: { width: L.slotW, height: L.slotH }, disabled: busy || !card,
    draw: (r, st) => {
      const k = st.scale;
      const t = pal.theme;
      const dy = -6 * k * l;
      const x = r.x, y = r.y + dy, w = r.width, h = r.height;
      if (isHint && !st.reducedMotion) draw.box(x, y, w, h, { radius: 10, shadow: { spread: (2.5 + 5 * pulse()), color: pal.hintGlow } });
      draw.box(x, y, w, h, {
        background: card ? pal.traySlotBg : mix(pal.traySlotBg, 0.4, "transparent"), radius: 10,
        border: { width: st.highContrast ? 3 : 2, color: selected ? t.select : card ? pal.traySlotBorder : mix(pal.traySlotBorder, 0.4, "transparent") },
        ...(selected ? { shadow: { y: 4, blur: 10, color: "#0000004d" } } : {}),
      });
      if (card) {
        drawCard(x + 3 * k, y + 3 * k, w - 6 * k, h - 6 * k, card, turn.get(card.id) ?? card.rot, k, pal);
        // Subtle 1–9 keyboard quick-select corner badge on spacious desktop tray slots
        if (!L.side && i < 9 && w >= 104 * k) {
          const bs = 16 * k;
          draw.roundRect(x + 6 * k, y + 6 * k, bs, bs, 4 * k, mix(t.bg, 0.85, "transparent"));
          draw.text(String(i + 1), x + 10.5 * k, y + 7.5 * k, { size: 11 * k, color: t.textSoft, weight: "600" });
        }
      }
      if (isHint) draw.strokeRoundRect(x - 3 * k, y - 3 * k, w + 6 * k, h + 6 * k, 13 * k, t.select, 2.5 * k);
    },
  });
  if (res.activated && !busy && card) onTray(i);
}
