import type { SlideElement } from '@shared/deck.js';

/**
 * The Trace build, as Keynote draws it: a quick hand sketching an object in
 * with a pen. Thin strokes race round the outlines of the object's pieces,
 * each with a crisp leading edge and a soft tail, so the line fades away
 * behind the pen rather than staying as an outline. A few sketchy accents
 * go with them: a small circle near the first character of text, short
 * lines flicked off along the pieces' longest edges, and short lines along
 * the object's top and bottom. Each piece's real content fades in from 30%
 * of the way through its own stroke, while the strokes move on and go.
 *
 * The pieces are what an object is made of:
 *
 * - **Text**, a word at a time. A browser will not hand over the outline of
 *   a glyph in an arbitrary or system font as a path, so a canvas or SVG
 *   approximation would trace shapes that are not the letters. Instead a
 *   copy of the text is drawn with its letters stroked and unfilled (the
 *   real glyph outlines, `-webkit-text-stroke`), and each word of it is seen
 *   only through a soft band that sweeps across the word: the pen.
 * - **A shape**, its own outline.
 * - **A picture**, its frame and the edges between its main colour regions:
 *   the picture is shrunk to a small grid, its colours grouped (k-means),
 *   and the borders between the groups followed (marching squares). A
 *   picture the page may not read (another origin) is traced by its frame.
 *
 * Pieces overlap in time: with two, each takes the whole build; with fifty,
 * each takes 30% of it, staggered across the rest (Keynote's chunk timing).
 *
 * Everything the trace adds is removed when it ends, and the words it split
 * are joined again, so the resting slide is exactly what the renderer made.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
/** The pen's width, in canvas px. */
const PEN_WIDTH = 2;
/** Stacked copies of each pen stroke, staggered in length, that make its soft tail. */
const PEN_LAYERS = 5;
/** Where in a piece's time its real content starts to fade in. */
const OBJECT_FADE_START = 0.3;
/** How crisp each end of the pen is (Keynote's Stroke Fade Hardness): leading, trailing. */
const TEXT_HARDNESS = [80, 40] as const;
const OTHER_HARDNESS = [200, 5] as const;
/** About one circle per this many characters of text. */
const CIRCLE_SPACING = 19;
/** The most colour-region edges a picture is traced by. */
const MAX_REGION_EDGES = 8;

interface Box { x: number; y: number; w: number; h: number }

/** One line the pen draws: a path in element px, or a copy of a shape's own drawing. */
interface Stroke {
  d?: string;
  source?: SVGElement;
  /** For a copied drawing: how it maps into element px, and by about how much it scales. */
  transform?: string;
  scale?: number;
  /** A clip path to draw it within (a picture's edges, inside its crop window). */
  clip?: string;
  length: number;
  /** A closed outline, which the pen goes round twice rather than off the end of. */
  closed?: boolean;
  /** For an open line: where it ends and which way it is heading there. */
  end?: { x: number; y: number; dx: number; dy: number };
}

interface Piece {
  box: Box;
  color: string;
  strokes: Stroke[];
  /** A word of text: the real word, which fades in, and its stroked copy, which the pen sweeps. */
  word?: { real: HTMLElement; copy: HTMLElement };
}

/** Start a trace on a rendered element; the returned function jumps it to its end. */
export function traceIn(node: HTMLElement, el: SlideElement, duration: number): (() => void) | null {
  if (duration <= 0 || node.style.visibility === 'hidden') return null;
  const animations: Animation[] = [];
  const animate = (target: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions): void => {
    const animation = target.animate?.(keyframes, options);
    if (animation) animations.push(animation);
  };
  const cleanups: Array<() => void> = [];

  const overlay = document.createElement('div');
  overlay.className = 'build-trace';
  overlay.setAttribute('aria-hidden', 'true');
  for (const property of ['left', 'top', 'width', 'height', 'transform'] as const) {
    overlay.style[property] = node.style[property];
  }
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${el.w} ${el.h}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  overlay.appendChild(svg);

  const pieces = el.type === 'text' ? textPieces(node, cleanups)
    : el.type === 'shape' ? shapePieces(node, el)
      : picturePieces(node, el, svg);
  node.after(overlay);
  cleanups.push(() => overlay.remove());
  if (pieces.length === 0) {
    for (const cleanup of cleanups) cleanup();
    return null;
  }
  if (pieces[0].word) {
    const copy = pieces[0].word.copy.closest<HTMLElement>('.build-trace-text');
    if (copy) node.after(copy);
  }

  // Keynote's chunk timing: 1.0 of the build each for two pieces, 0.3 for fifty.
  const n = pieces.length;
  const chunk = n <= 2 ? 1 : n >= 50 ? 0.3 : 1 - (0.7 * (n - 2)) / 48;
  const startOf = (i: number): number => (n > 1 ? (i * (1 - chunk)) / (n - 1) : 0);
  const hardness = el.type === 'text' ? TEXT_HARDNESS : OTHER_HARDNESS;
  // How far the soft end reaches into the head: 0 is a crisp head, all tail.
  const headSoftness = hardness[1] / (hardness[0] + hardness[1]);
  const pen = (stroke: Stroke, color: string, from: number, span: number): void => {
    drawPen(svg, stroke, color, from * duration, span * duration, headSoftness, animate);
  };

  pieces.forEach((piece, i) => {
    const from = startOf(i);
    for (const stroke of piece.strokes) pen(stroke, piece.color, from, chunk);
    if (piece.word) {
      // The pen: a band sweeping the stroked word from left to right, twice
      // over, as a hand goes back over what it has sketched.
      animate(piece.word.copy, [{ maskPosition: '100% 0' }, { maskPosition: '0% 0' }], {
        delay: from * duration, duration: (chunk * duration) / 2, iterations: 2, fill: 'both',
        easing: 'cubic-bezier(.4,0,.6,1)',
      });
      animate(piece.word.real, [
        { opacity: '0', offset: 0 },
        { opacity: '0', offset: OBJECT_FADE_START, easing: 'ease-in-out' },
        { opacity: '1' },
      ], { delay: from * duration, duration: chunk * duration, fill: 'backwards' });
    }
    // Every other piece flicks a line off: an open line carries on past its
    // end, the way it was heading; anything else, along its longest edge,
    // half as long again as the edge.
    const flick = piece.strokes.find((stroke) => stroke.end)?.end;
    if (flick && i % 2 === 1) {
      const length = Math.min(120, Math.max(20, piece.strokes[0].length * 0.3));
      pen(lineStroke(flick.x, flick.y, flick.x + flick.dx * length, flick.y + flick.dy * length), piece.color, from + chunk * 0.6, chunk * 0.4);
    } else if (!flick && (i % 2 === 1 || n === 1)) {
      const { x, y, w, h } = piece.box;
      const tilt = (i % 4 === 1 ? 1 : -1) * Math.min(w, h) * 0.04;
      // Under a word, on its baseline; just outside anything else.
      const below = piece.word ? y + h * 0.96 : y + h + 6;
      const line = w >= h
        ? lineStroke(x - w * 0.25, below, x + w * 1.25, below + tilt)
        : lineStroke(x + w + 6, y - h * 0.25, x + w + 6 + tilt, y + h * 1.25);
      pen(line, piece.color, from + chunk * 0.2, chunk * 0.8);
    }
    // Every third, a short random-looking stroke near its top corner.
    if (i % 3 === 2) {
      const { x, y, w } = piece.box;
      const length = w * 0.4;
      pen(lineStroke(x + w * 0.7, y, x + w * 0.7 + length * 0.9, y - length * 0.42), piece.color, from + chunk * 0.3, chunk * 0.6);
    }
  });

  // Short lines along the top and the bottom of the whole, about 15% of its width.
  const all = union(pieces.map((piece) => piece.box));
  const color = pieces[0].color;
  const span = Math.min(0.5, chunk);
  pen(lineStroke(all.x + all.w * 0.12, all.y - 4, all.x + all.w * 0.27, all.y - 6), color, 0.1, span);
  pen(lineStroke(all.x + all.w * 0.58, all.y + all.h + 4, all.x + all.w * 0.73, all.y + all.h + 6), color, 0.35, span);

  if (el.type === 'text') {
    // A small circle, about a character across, near the first character,
    // and another every so many characters after it.
    let characters = 0;
    pieces.forEach((piece, i) => {
      const before = characters;
      characters += piece.word?.real.textContent?.length ?? 0;
      if (before !== 0 && Math.floor(before / CIRCLE_SPACING) === Math.floor(characters / CIRCLE_SPACING)) return;
      const { x, y, h } = piece.box;
      const r = h * 0.5;
      pen(circleStroke(x + r * 0.8, y + h * 0.5, r), piece.color, startOf(i), chunk * 0.7);
    });
    markersWithWords(pieces, startOf, chunk, duration, animate);
  } else {
    // The object itself fades in from 30% into its first piece.
    const fadeFrom = Math.min(0.9, OBJECT_FADE_START * chunk);
    const fadeTo = Math.min(1, fadeFrom + 0.55);
    const opacity = getComputedStyle(node).opacity || '1';
    animate(node, [
      { opacity: '0', offset: 0 },
      { opacity: '0', offset: fadeFrom, easing: 'ease-in-out' },
      { opacity, offset: fadeTo },
      { opacity, offset: 1 },
    ], { duration, fill: 'none' });
  }

  let done = false;
  const finish = (): void => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    for (const animation of animations) animation.cancel();
    for (const cleanup of cleanups.reverse()) cleanup();
  };
  const timer = setTimeout(finish, duration);
  return finish;
}

/**
 * One pen stroke along `stroke`: a dash that runs from the start of the line
 * to past its end (or twice round a closed outline), drawn as several
 * stacked dashes of growing length and low opacity so that it is solid at
 * the head and fades towards the tail (and, with some `headSoftness`, a
 * little at the head too).
 */
function drawPen(
  svg: SVGSVGElement,
  stroke: Stroke,
  color: string,
  delay: number,
  duration: number,
  headSoftness: number,
  animate: (target: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) => void,
): void {
  if (!(stroke.length > 0) || duration <= 0) return;
  const tail = Math.min(360, Math.max(24, stroke.length * 0.4), stroke.length * 0.8);
  // Round a closed outline the dash pattern repeats once a lap, so the pen
  // carries on past the start; the stroke fades in and out at its ends.
  const travel = stroke.closed ? stroke.length * 2 : stroke.length + tail;
  const group = document.createElementNS(SVG_NS, 'g');
  if (stroke.transform) group.setAttribute('transform', stroke.transform);
  if (stroke.clip) group.setAttribute('clip-path', stroke.clip);
  svg.appendChild(group);
  if (stroke.closed) {
    animate(group, [{ opacity: '0' }, { opacity: '1', offset: 0.1 }, { opacity: '1', offset: 0.75 }, { opacity: '0' }], {
      delay, duration, fill: 'both',
    });
  }
  for (let k = 1; k <= PEN_LAYERS; k++) {
    const length = (tail * k) / PEN_LAYERS;
    // Where this dash sits behind the head: shorter ones at the head for a
    // crisp edge, drawn back towards the middle as the head softens.
    const behind = (tail - length) * headSoftness;
    const offset = (head: number): string => String(-(head - length - behind));
    let path: SVGElement;
    if (stroke.source) {
      path = stroke.source.cloneNode(false) as SVGElement;
      for (const name of ['marker-start', 'marker-end', 'style', 'class']) path.removeAttribute(name);
    } else {
      path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', stroke.d ?? '');
    }
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', color);
    path.setAttribute('stroke-width', String(PEN_WIDTH / (stroke.scale ?? 1)));
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    path.setAttribute('stroke-opacity', '0.45');
    path.setAttribute('stroke-dasharray', stroke.closed
      ? `${length} ${stroke.length - length}` : `${length} ${travel + tail}`);
    path.style.strokeDashoffset = offset(0);
    group.appendChild(path);
    animate(path, [{ strokeDashoffset: offset(0) }, { strokeDashoffset: offset(travel) }], {
      delay, duration, fill: 'both', easing: 'cubic-bezier(.4,.1,.6,.9)',
    });
  }
}

function lineStroke(x1: number, y1: number, x2: number, y2: number): Stroke {
  return { d: `M${x1} ${y1}L${x2} ${y2}`, length: Math.hypot(x2 - x1, y2 - y1) };
}

function circleStroke(cx: number, cy: number, r: number): Stroke {
  return {
    d: `M${cx + r} ${cy}A${r} ${r} 0 1 1 ${cx - r} ${cy}A${r} ${r} 0 1 1 ${cx + r} ${cy}`,
    length: 2 * Math.PI * r,
  };
}

function union(boxes: Box[]): Box {
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.w));
  const bottom = Math.max(...boxes.map((box) => box.y + box.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** A descendant's layout box in its element's own px: no stage scale, no rotation. */
function boxWithin(target: HTMLElement, node: HTMLElement): Box {
  let x = 0;
  let y = 0;
  for (let at: HTMLElement | null = target; at && at !== node; at = at.offsetParent as HTMLElement | null) {
    x += at.offsetLeft;
    y += at.offsetTop;
  }
  return { x, y, w: target.offsetWidth, h: target.offsetHeight };
}

/**
 * Text, a word at a time. The real words go in spans of their own (joined
 * again when the trace ends) so each can fade in; a copy of the element,
 * laid over it, shows the same words as stroked outlines, each seen only
 * through its moving band.
 */
function textPieces(node: HTMLElement, cleanups: Array<() => void>): Piece[] {
  const content = node.querySelector<HTMLElement>('.text-content') ?? node;
  const words = splitWords(content, cleanups);
  if (words.length === 0) return [];
  const copy = node.cloneNode(true) as HTMLElement;
  copy.removeAttribute('data-element-id');
  copy.setAttribute('aria-hidden', 'true');
  copy.classList.add('build-trace-text');
  copy.style.pointerEvents = 'none';
  cleanups.push(() => copy.remove());
  const copies = [...copy.querySelectorAll<HTMLElement>('[data-traced]')];
  return words.map((real, i) => {
    const box = boxWithin(real, node);
    return {
      box: box.w > 0 ? box : { x: 0, y: 0, w: node.offsetWidth, h: node.offsetHeight },
      color: getComputedStyle(real).color || 'currentColor',
      strokes: [],
      word: { real, copy: copies[i] },
    };
  });
}

/** Every word of some rendered text in a span of its own; a formula is one word. */
function splitWords(root: HTMLElement, cleanups: Array<() => void>): HTMLElement[] {
  const words: HTMLElement[] = [];
  const visit = (parent: Node): void => {
    for (const child of [...parent.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child as Text;
        if (!/\S/.test(text.data)) continue;
        const parts = text.data.split(/(\s+)/).filter(Boolean).map((part) => {
          if (/^\s+$/.test(part)) return document.createTextNode(part);
          const span = document.createElement('span');
          span.dataset.traced = 'word';
          span.textContent = part;
          words.push(span);
          return span;
        });
        text.replaceWith(...parts);
        cleanups.push(() => {
          const first = parts[0];
          if (!first.parentNode) return;
          first.parentNode.insertBefore(text, first);
          for (const part of parts) part.parentNode?.removeChild(part);
        });
      } else if (child instanceof HTMLElement) {
        if (child.matches('.katex')) {
          child.dataset.traced = 'word';
          cleanups.push(() => { delete child.dataset.traced; });
          words.push(child);
        } else visit(child);
      }
    }
  };
  visit(root);
  return words;
}

/** A list item's marker (its ::before) comes in with its first word. */
function markersWithWords(
  pieces: Piece[],
  startOf: (i: number) => number,
  chunk: number,
  duration: number,
  animate: (target: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) => void,
): void {
  const seen = new Set<Element>();
  pieces.forEach((piece, i) => {
    const item = piece.word?.real.closest('li');
    if (!item || seen.has(item)) return;
    seen.add(item);
    animate(item, [{ opacity: '0' }, { opacity: '1' }], {
      pseudoElement: '::before',
      delay: (startOf(i) + OBJECT_FADE_START * chunk) * duration,
      duration: chunk * duration * 0.5,
      fill: 'backwards',
    });
  });
}

/** A shape: its own outline, in its stroke colour (or its fill's, when it has no stroke). */
function shapePieces(node: HTMLElement, el: Extract<SlideElement, { type: 'shape' }>): Piece[] {
  const drawn = node.querySelector<SVGGeometryElement>('svg > :is(rect, ellipse, line, path)');
  if (!drawn) return [];
  const view = el.shape === 'path' && el.pathSize ? el.pathSize : { w: el.w, h: el.h };
  const sx = el.w / view.w;
  const sy = el.h / view.h;
  const scaled = sx !== 1 || sy !== 1;
  // In the drawing's own units; without a measurement (nothing laid out),
  // the perimeter of its box will do.
  const measured = drawn.getTotalLength?.() ?? 0;
  const length = measured > 0 ? measured : 2 * (view.w + view.h);
  return [{
    box: { x: 0, y: 0, w: el.w, h: el.h },
    color: el.stroke ?? el.fill ?? (getComputedStyle(node).color || 'currentColor'),
    strokes: [{ source: drawn, length, closed: el.shape !== 'line' && el.shape !== 'arrow' && el.shape !== 'brace', ...(scaled ? { transform: `scale(${sx} ${sy})`, scale: (sx + sy) / 2 } : {}) }],
  }];
}

/**
 * A picture: its frame, then the edges between its main colour regions, in
 * the colour of its darkest region. Anything else that is not text or a
 * shape (a video, a web page) is traced by its frame alone.
 */
function picturePieces(node: HTMLElement, el: SlideElement, svg: SVGSVGElement): Piece[] {
  const frame: Box = { x: 0, y: 0, w: el.w, h: el.h };
  const regions = el.type === 'image' ? colourRegions(node) : null;
  const color = regions?.color ?? (getComputedStyle(node).color || 'currentColor');
  const pieces: Piece[] = [{
    box: frame,
    color,
    strokes: [{ d: `M1 1H${el.w - 1}V${el.h - 1}H1Z`, length: 2 * (el.w + el.h) - 8, closed: true }],
  }];
  if (!regions || regions.edges.length === 0) return pieces;
  // The regions are of the picture as shown, which a crop window may cut.
  const clipId = `build-trace-clip-${++clipCount}`;
  const clip = document.createElementNS(SVG_NS, 'clipPath');
  clip.id = clipId;
  const bounds = document.createElementNS(SVG_NS, 'rect');
  bounds.setAttribute('width', String(el.w));
  bounds.setAttribute('height', String(el.h));
  clip.appendChild(bounds);
  svg.appendChild(clip);
  for (const edge of regions.edges) {
    pieces.push({ box: edge.box, color, strokes: [{ d: edge.d, length: edge.length, end: edge.end, clip: `url(#${clipId})` }] });
  }
  return pieces;
}

let clipCount = 0;

interface Edge { d: string; length: number; box: Box; end: NonNullable<Stroke['end']> }

/** The main colour regions of a picture as shown, and the edges between them in element px. */
function colourRegions(node: HTMLElement): { edges: Edge[]; color: string } | null {
  const img = node.querySelector('img');
  if (!img || !img.complete || !img.naturalWidth) return null;
  const box = boxWithin(img, node);
  if (!(box.w > 0 && box.h > 0)) return null;
  const gw = 48;
  const gh = Math.max(8, Math.min(96, Math.round((gw * box.h) / box.w)));
  const canvas = document.createElement('canvas');
  canvas.width = gw;
  canvas.height = gh;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  // What the picture shows in its box: cropped to cover it, fitted inside
  // it, or stretched over it, as its object-fit says.
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  const fit = getComputedStyle(img).objectFit;
  let pixels: Uint8ClampedArray;
  try {
    if (fit === 'cover') {
      const scale = Math.max(box.w / nw, box.h / nh);
      const sw = box.w / scale;
      const sh = box.h / scale;
      ctx.drawImage(img, (nw - sw) / 2, (nh - sh) / 2, sw, sh, 0, 0, gw, gh);
    } else if (fit === 'contain') {
      const scale = Math.min(gw / nw, gh / nh);
      ctx.drawImage(img, (gw - nw * scale) / 2, (gh - nh * scale) / 2, nw * scale, nh * scale);
    } else ctx.drawImage(img, 0, 0, gw, gh);
    pixels = ctx.getImageData(0, 0, gw, gh).data;
  } catch {
    // A picture from another origin cannot be read; its frame is traced alone.
    return null;
  }
  const { labels, centres } = kMeans(pixels, gw * gh, 4);
  // Regions ordered dark to light; the edges of "this dark or darker" for
  // each step are the borders between neighbouring regions.
  const order = centres.map((centre, index) => ({ index, light: luminance(centre) }))
    .sort((a, b) => a.light - b.light);
  const rank = new Map(order.map((entry, position) => [entry.index, position]));
  const lines: Array<Array<[number, number]>> = [];
  for (let level = 0; level < order.length - 1; level++) {
    const mask = labels.map((label) => (rank.get(label)! <= level ? 1 : 0));
    lines.push(...contours(mask, gw, gh));
  }
  const toPx = ([gx, gy]: [number, number]): [number, number] =>
    [box.x + ((gx + 0.5) / gw) * box.w, box.y + ((gy + 0.5) / gh) * box.h];
  const edges = lines
    .filter((line) => line.length >= 6)
    .map((line) => smooth(smooth(smooth(simplify(line, 0.9)))).map(toPx))
    .map((points) => {
      let length = 0;
      for (let i = 1; i < points.length; i++) {
        length += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
      }
      const xs = points.map((point) => point[0]);
      const ys = points.map((point) => point[1]);
      const left = Math.min(...xs);
      const top = Math.min(...ys);
      const [ax, ay] = points[Math.max(0, points.length - 4)];
      const [bx, by] = points[points.length - 1];
      const run = Math.hypot(bx - ax, by - ay) || 1;
      return {
        d: `M${points.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}`,
        length,
        end: { x: bx, y: by, dx: (bx - ax) / run, dy: (by - ay) / run },
        box: { x: left, y: top, w: Math.max(...xs) - left, h: Math.max(...ys) - top },
      };
    })
    .sort((a, b) => b.length - a.length)
    .slice(0, MAX_REGION_EDGES);
  // The picture's own ink: its darkest colour on a light slide, its lightest
  // on a dark one, so the pen shows on both.
  const onDark = backgroundLuminance(node) < 110;
  const ink = centres[order[onDark ? order.length - 1 : 0].index]
    .map((channel) => Math.round(onDark ? channel + (255 - channel) * 0.3 : channel * 0.8));
  return { edges, color: `rgb(${ink.join(' ')})` };
}

/** How light the slide is behind an element, 0–255: the first painted background above it. */
function backgroundLuminance(node: HTMLElement): number {
  for (let at = node.parentElement; at; at = at.parentElement) {
    const match = /rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/.exec(getComputedStyle(at).backgroundColor);
    if (match && (match[4] === undefined || Number(match[4]) > 0)) {
      return luminance([Number(match[1]), Number(match[2]), Number(match[3])]);
    }
  }
  return 255;
}

function luminance([r, g, b]: number[]): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Group `count` RGBA pixels into `k` colours. */
function kMeans(pixels: Uint8ClampedArray, count: number, k: number): { labels: number[]; centres: number[][] } {
  const colour = (i: number): number[] => [pixels[i * 4], pixels[i * 4 + 1], pixels[i * 4 + 2]];
  // Start from pixels spread through the picture's range of lightness.
  const byLight = Array.from({ length: count }, (_, i) => i)
    .sort((a, b) => luminance(colour(a)) - luminance(colour(b)));
  let centres = Array.from({ length: k }, (_, j) => colour(byLight[Math.floor(((j + 0.5) / k) * count)]));
  const labels = new Array<number>(count).fill(0);
  for (let round = 0; round < 8; round++) {
    const sums = centres.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < count; i++) {
      const [r, g, b] = colour(i);
      let best = 0;
      let bestDistance = Infinity;
      centres.forEach(([cr, cg, cb], j) => {
        const distance = (r - cr) ** 2 + (g - cg) ** 2 + (b - cb) ** 2;
        if (distance < bestDistance) {
          bestDistance = distance;
          best = j;
        }
      });
      labels[i] = best;
      sums[best][0] += r;
      sums[best][1] += g;
      sums[best][2] += b;
      sums[best][3] += 1;
    }
    centres = sums.map((sum, j) => (sum[3] > 0 ? [sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3]] : centres[j]));
  }
  return { labels, centres };
}

/**
 * The boundary lines of a 0/1 mask (marching squares), as polylines in grid
 * coordinates. Outside the grid counts as its nearest cell, so the edge of
 * the picture is never itself a boundary.
 */
function contours(mask: number[], w: number, h: number): Array<Array<[number, number]>> {
  const at = (x: number, y: number): number => mask[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  const segments: Array<[string, string]> = [];
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const code = (at(x, y) << 3) | (at(x + 1, y) << 2) | (at(x + 1, y + 1) << 1) | at(x, y + 1);
      if (code === 0 || code === 15) continue;
      // Edge midpoints, keyed in half-cells so neighbours share them.
      const top = `${2 * x + 1},${2 * y}`;
      const right = `${2 * x + 2},${2 * y + 1}`;
      const bottom = `${2 * x + 1},${2 * y + 2}`;
      const left = `${2 * x},${2 * y + 1}`;
      const table: Record<number, Array<[string, string]>> = {
        1: [[left, bottom]], 2: [[bottom, right]], 3: [[left, right]], 4: [[top, right]],
        5: [[top, left], [bottom, right]], 6: [[top, bottom]], 7: [[top, left]], 8: [[top, left]],
        9: [[top, bottom]], 10: [[top, right], [left, bottom]], 11: [[top, right]], 12: [[left, right]],
        13: [[bottom, right]], 14: [[left, bottom]],
      };
      segments.push(...table[code]);
    }
  }
  // Chain the segments end to end.
  const ends = new Map<string, number[]>();
  segments.forEach(([a, b], i) => {
    ends.set(a, [...(ends.get(a) ?? []), i]);
    ends.set(b, [...(ends.get(b) ?? []), i]);
  });
  const used = new Set<number>();
  const point = (key: string): [number, number] => {
    const [x, y] = key.split(',').map(Number);
    return [x / 2, y / 2];
  };
  const lines: Array<Array<[number, number]>> = [];
  segments.forEach((segment, first) => {
    if (used.has(first)) return;
    used.add(first);
    const keys = [...segment];
    for (const forward of [true, false]) {
      for (;;) {
        const tip = forward ? keys[keys.length - 1] : keys[0];
        const next = (ends.get(tip) ?? []).find((index) => !used.has(index));
        if (next === undefined) break;
        used.add(next);
        const [a, b] = segments[next];
        const other = a === tip ? b : a;
        if (forward) keys.push(other);
        else keys.unshift(other);
      }
    }
    lines.push(keys.map(point));
  });
  return lines;
}

/** A polyline with the points that stray less than `tolerance` from it dropped (Douglas–Peucker). */
function simplify(points: Array<[number, number]>, tolerance: number): Array<[number, number]> {
  if (points.length < 3) return points;
  const [ax, ay] = points[0];
  const [bx, by] = points[points.length - 1];
  const span = Math.hypot(bx - ax, by - ay);
  let worst = 0;
  let at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [px, py] = points[i];
    const distance = span > 0
      ? Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / span
      : Math.hypot(px - ax, py - ay);
    if (distance > worst) {
      worst = distance;
      at = i;
    }
  }
  if (worst <= tolerance) return [points[0], points[points.length - 1]];
  return [...simplify(points.slice(0, at + 1), tolerance).slice(0, -1), ...simplify(points.slice(at), tolerance)];
}

/** One round of Chaikin's corner cutting: a stepped grid line, rounded. */
function smooth(points: Array<[number, number]>): Array<[number, number]> {
  if (points.length < 3) return points;
  const out: Array<[number, number]> = [points[0]];
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    out.push([ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25], [ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75]);
  }
  out.push(points[points.length - 1]);
  return out;
}
