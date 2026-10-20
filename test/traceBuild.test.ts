// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDeck, type Deck, type Slide, type SlideElement, type TimelineEntry } from '../src/shared/deck.js';
import { Player } from '../src/renderer/player/player.js';
import { EditorStore } from '../src/renderer/editor/store.js';
import { TimelinePanel } from '../src/renderer/editor/timelinePanel.js';
import { buildFromNode, slideToHtml } from '../src/shared/htmlSlides.js';
import { capabilities } from '../src/shared/capabilities.js';
import { DEFAULT_TRACE_DURATION, buildEffect, effectDuration } from '../src/shared/timeline.js';
import { installCanvasDomShims } from './support/canvasHarness.js';

/**
 * Trace, after Keynote's: quick pen strokes race round the outlines of an
 * object's pieces (each word of text, a shape's outline, a picture's frame
 * and colour regions), fading behind the pen, with a few sketchy accents,
 * while each piece's real content fades in from 30% into its own stroke.
 * Nothing of the pen is left on the resting slide, and the words it split
 * are joined again.
 */

function text(id: string, html = 'Sketched in'): SlideElement {
  return {
    id, type: 'text', x: 100, y: 100, w: 800, h: 200, rot: 0, z: 1, opacity: 1,
    class: [], style: { color: 'rgb(20, 30, 40)' }, html, align: 'left', valign: 'top',
  } as SlideElement;
}

function box(id: string, over: Record<string, unknown> = {}): SlideElement {
  return {
    id, type: 'shape', shape: 'rect', x: 100, y: 400, w: 300, h: 200, rot: 0, z: 2, opacity: 1,
    class: [], style: {}, fill: '#336699', stroke: null, strokeWidth: 0,
    radius: 0, path: null, pathSize: null, arrowStart: false, arrowEnd: false, ...over,
  } as SlideElement;
}

function picture(id: string): SlideElement {
  return {
    id, type: 'image', x: 1000, y: 100, w: 400, h: 300, rot: 0, z: 3, opacity: 1,
    class: [], style: {}, src: 'assets/photo.png', fit: 'cover',
  } as unknown as SlideElement;
}

function deckWith(element: SlideElement, action: Partial<TimelineEntry['action']> = {}): Deck {
  const deck = emptyDeck('Trace');
  deck.slides[0].elements.push(element, { ...text('next'), y: 900 } as SlideElement);
  deck.slides[0].timeline.push(
    {
      id: 't-trace', trigger: { on: 'click', ref: null, delay: 0 },
      action: { type: 'appear', target: element.id, value: 'trace', ...action },
    },
    {
      id: 't-next', trigger: { on: 'click', ref: null, delay: 0 },
      action: { type: 'appear', target: 'next', value: null },
    },
  );
  return deck;
}

describe('trace builds', () => {
  const slide = { id: 's', elements: [text('t')], timeline: [] } as unknown as Slide;
  const entry = (type: 'appear' | 'disappear'): TimelineEntry => ({
    id: 'b', trigger: { on: 'click', ref: null, delay: 0 },
    action: { type, target: 't', value: 'trace' },
  }) as TimelineEntry;

  it('is an animated appear with its own default time', () => {
    expect(buildEffect(entry('appear'), slide)).toBe('trace');
    expect(effectDuration(entry('appear'), 'trace')).toBe(DEFAULT_TRACE_DURATION);
  });

  it('has no disappear form, and outline is not an effect', () => {
    expect(buildEffect(entry('disappear'), slide)).toBeNull();
    expect(buildEffect({ ...entry('appear'), action: { ...entry('appear').action, value: 'outline' } }, slide)).toBeNull();
  });

  it('is described for agents', () => {
    expect(JSON.stringify(capabilities())).toContain("value: 'trace'");
    expect(JSON.stringify(capabilities())).not.toContain("value: 'outline'");
  });
});

describe('tracing in while presenting', () => {
  let animations: Array<{ target: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions }> = [];
  let cancelled = 0;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    animations = [];
    cancelled = 0;
    // jsdom has no Web Animations; record what the trace asks for instead.
    (Element.prototype as unknown as { animate: unknown }).animate = function animate(
      this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions,
    ) {
      animations.push({ target: this, keyframes, options });
      return { finish() {}, cancel() { cancelled++; }, finished: new Promise(() => {}) };
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    delete (Element.prototype as unknown as { animate?: unknown }).animate;
  });

  function present(deck: Deck): { player: Player; host: HTMLElement } {
    installCanvasDomShims();
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    return { player: new Player({ deck, container: host, resolveSrc: (src) => src }), host };
  }
  const nodeOf = (host: HTMLElement, id: string) => host.querySelector<HTMLElement>(`[data-element-id="${id}"]`)!;
  const pens = (host: HTMLElement) => [...host.querySelectorAll<SVGElement>('.build-trace svg g > *')];

  it('sweeps a pen over each word of the stroked text while the real words fade in under it', () => {
    // jsdom lays nothing out; give every word a size for the pen to draw round.
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(60);
    const { player, host } = present(deckWith(text('title'), { duration: 1000 }));
    const content = nodeOf(host, 'title').querySelector('.text-content')!;
    const before = content.innerHTML;
    player.next();

    const words = [...content.querySelectorAll<HTMLElement>('[data-traced]')];
    expect(words.map((word) => word.textContent)).toEqual(['Sketched', 'in']);
    // The stroked copy sits just over the element, a copy of the words to sweep.
    const copy = host.querySelector<HTMLElement>('.build-trace-text')!;
    expect(copy.previousElementSibling).toBe(nodeOf(host, 'title'));
    expect(copy.hasAttribute('data-element-id')).toBe(false);
    const swept = [...copy.querySelectorAll('[data-traced]')];
    for (const word of swept) {
      const sweep = animations.find((animation) => animation.target === word)!;
      expect(sweep.keyframes.map((frame) => frame.maskPosition)).toEqual(['100% 0', '0% 0']);
      expect(sweep.options.fill).toBe('both');
    }
    // Two pieces: each takes the whole build (Keynote's chunk timing).
    for (const word of words) {
      const fade = animations.find((animation) => animation.target === word)!;
      expect(fade.options.duration).toBe(1000);
      expect(fade.keyframes.map((frame) => [frame.opacity, frame.offset])).toEqual([['0', 0], ['0', 0.3], ['1', undefined]]);
    }
    // Pen accents in the text's colour: a circle by the first character, lines along the top and bottom.
    expect(pens(host).length).toBeGreaterThan(0);
    expect(pens(host).every((pen) => pen.getAttribute('stroke') === 'rgb(20, 30, 40)')).toBe(true);
    expect(pens(host).some((pen) => /A/.test(pen.getAttribute('d') ?? ''))).toBe(true);

    // When the time is up, nothing of the pen is left and the words are whole again.
    vi.advanceTimersByTime(1000);
    expect(host.querySelector('.build-trace, .build-trace-text')).toBeNull();
    expect(content.innerHTML).toBe(before);
  });

  it('staggers many pieces, each over a shorter part of the build', () => {
    const words = Array.from({ length: 26 }, (_, i) => `w${i}`).join(' ');
    const { player, host } = present(deckWith(text('title', words), { duration: 1000 }));
    player.next();
    const real = [...nodeOf(host, 'title').querySelectorAll<HTMLElement>('.text-content [data-traced]')];
    const fades = real.map((word) => animations.find((animation) => animation.target === word)!);
    // 26 pieces: halfway between 1.0 (two) and 0.3 (fifty) of the build each.
    expect(fades[0].options.duration).toBeCloseTo(650);
    expect(fades[0].options.delay).toBe(0);
    expect(Number(fades.at(-1)!.options.delay) + Number(fades.at(-1)!.options.duration)).toBeCloseTo(1000);
  });

  it('traces a shape round its own outline, in its own colour, as it fades in', () => {
    const { player, host } = present(deckWith(box('card'), { duration: 1200 }));
    player.next();
    const outline = pens(host).filter((pen) => pen.tagName.toLowerCase() === 'rect');
    expect(outline.length).toBeGreaterThan(1);
    // No stroke of its own: the pen takes its fill's colour.
    expect(outline.every((pen) => pen.getAttribute('stroke') === '#336699')).toBe(true);
    expect(outline.every((pen) => pen.getAttribute('fill') === 'none')).toBe(true);
    const fade = animations.find((animation) => animation.target === nodeOf(host, 'card'))!;
    expect(fade.keyframes[1]).toMatchObject({ opacity: '0', offset: 0.3 });
    expect(fade.keyframes.at(-1)!.opacity).toBe('1');
  });

  it('traces a picture by its frame when its colours cannot be read', () => {
    const { player, host } = present(deckWith(picture('photo')));
    player.next();
    expect(pens(host).some((pen) => /^M1 1H399V299H1Z$/.test(pen.getAttribute('d') ?? ''))).toBe(true);
  });

  it('leaves nothing behind when the talk moves on mid-trace', () => {
    const { player, host } = present(deckWith(text('title'), { duration: 3000 }));
    const content = nodeOf(host, 'title').querySelector('.text-content')!;
    const before = content.innerHTML;
    player.next();
    vi.advanceTimersByTime(500);
    player.next();
    expect(cancelled).toBeGreaterThan(0);
    expect(host.querySelector('.build-trace, .build-trace-text')).toBeNull();
    expect(content.innerHTML).toBe(before);
  });

  it('shows the finished object, with no pen, when the step is jumped to', () => {
    const { player, host } = present(deckWith(box('card')));
    player.goTo({ slide: 0, step: 1 });
    expect(animations).toHaveLength(0);
    expect(host.querySelector('.build-trace')).toBeNull();
    expect(nodeOf(host, 'card').style.visibility).toBe('visible');
  });
});

describe('trace in authoring HTML and the Build panel', () => {
  const canvas = { w: 1920, h: 1080 };
  beforeEach(() => document.body.replaceChildren());

  it('round-trips through a page', () => {
    const node = { dataset: { build: 'click', buildEffect: 'trace', buildDuration: '1800' } };
    expect(buildFromNode(node as never, 'title', 0)!.action).toMatchObject({ value: 'trace', duration: 1800 });
    const html = slideToHtml(deckWith(text('title'), { duration: 1800 }).slides[0], canvas);
    expect(html).toContain('data-build-effect="trace"');
    expect(html).toContain('data-build-duration="1800"');
  });

  it('is a choice on any build card, with a time', () => {
    const deck = deckWith(picture('photo'));
    deck.slides[0].timeline[0].action.value = null;
    const store = new EditorStore(deck, '/tmp/trace');
    const host = document.createElement('div');
    document.body.appendChild(host);
    new TimelinePanel(host, store);
    const select = host.querySelector<HTMLSelectElement>('.timeline-row select.build-action')!;
    expect([...select.options].map((option) => [option.value, option.textContent])).toContainEqual(['appear:trace', 'trace']);
    expect([...select.options].map((option) => option.value)).not.toContain('appear:outline');
    select.value = 'appear:trace';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(store.slide!.timeline[0].action).toMatchObject({ value: 'trace', duration: DEFAULT_TRACE_DURATION });
  });
});
