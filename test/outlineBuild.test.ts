// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDeck, type Deck, type Slide, type SlideElement, type TimelineEntry } from '../src/shared/deck.js';
import { Player } from '../src/renderer/player/player.js';
import { EditorStore } from '../src/renderer/editor/store.js';
import { TimelinePanel } from '../src/renderer/editor/timelinePanel.js';
import { buildFromNode, slideToHtml } from '../src/shared/htmlSlides.js';
import { DEFAULT_OUTLINE_DURATION, buildEffect, effectDuration } from '../src/shared/timeline.js';
import { installCanvasDomShims } from './support/canvasHarness.js';

/**
 * Outline: an object comes in as its outline first and is then filled, as
 * Keynote's Outline does. Text shows stroked letters that fill in; a shape
 * traces its outline, then its fill comes in; a picture has its frame traced
 * before it fades in. None of the outline is left on the resting slide.
 */

function text(id: string): SlideElement {
  return {
    id, type: 'text', x: 100, y: 100, w: 800, h: 200, rot: 0, z: 1, opacity: 1,
    class: [], style: {}, html: '<p>Outlined</p>', align: 'left', valign: 'top',
  } as SlideElement;
}

function box(id: string, over: Record<string, unknown> = {}): SlideElement {
  return {
    id, type: 'shape', shape: 'rect', x: 100, y: 400, w: 300, h: 200, rot: 0, z: 2, opacity: 1,
    class: [], style: {}, fill: '#336699', stroke: '#112233', strokeWidth: 4,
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
  const deck = emptyDeck('Outline');
  deck.slides[0].elements.push(element);
  deck.slides[0].timeline.push({
    id: 't-outline', trigger: { on: 'click', ref: null, delay: 0 },
    action: { type: 'appear', target: element.id, value: 'outline', ...action },
  });
  return deck;
}

describe('outline builds', () => {
  const slide = { id: 's', elements: [text('t')], timeline: [] } as unknown as Slide;
  const entry = (type: 'appear' | 'disappear'): TimelineEntry => ({
    id: 'b', trigger: { on: 'click', ref: null, delay: 0 },
    action: { type, target: 't', value: 'outline' },
  }) as TimelineEntry;

  it('is an animated appear with its own default time', () => {
    expect(buildEffect(entry('appear'), slide)).toBe('outline');
    expect(effectDuration(entry('appear'), 'outline')).toBe(DEFAULT_OUTLINE_DURATION);
  });

  it('has no disappear form', () => {
    expect(buildEffect(entry('disappear'), slide)).toBeNull();
  });
});

describe('outlining in while presenting', () => {
  let animations: Array<{ target: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions }> = [];
  let settled = 0;
  beforeEach(() => {
    animations = [];
    settled = 0;
    // jsdom has no Web Animations; record what the player asks for instead.
    (Element.prototype as unknown as { animate: unknown }).animate = function animate(
      this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions,
    ) {
      animations.push({ target: this, keyframes, options });
      return { finish() { settled++; }, cancel() {}, finished: new Promise(() => {}) };
    };
  });
  afterEach(() => {
    delete (Element.prototype as unknown as { animate?: unknown }).animate;
  });

  function present(deck: Deck): { player: Player; host: HTMLElement } {
    installCanvasDomShims();
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    return { player: new Player({ deck, container: host, resolveSrc: (src) => src }), host };
  }

  it('shows text as stroked letters, then fades the filled letters in over them', () => {
    const { player, host } = present(deckWith(text('title'), { duration: 1200 }));
    player.next();
    const node = host.querySelector<HTMLElement>('[data-element-id="title"]')!;
    const copy = host.querySelector<HTMLElement>('.build-outline')!;
    expect(copy).not.toBeNull();
    expect(copy.previousElementSibling).toBe(node);
    expect(copy.textContent).toBe('Outlined');
    expect(copy.hasAttribute('data-element-id')).toBe(false);

    const lines = animations.find((animation) => animation.target === copy)!;
    const fill = animations.find((animation) => animation.target === node)!;
    expect(lines.options.duration).toBe(1200);
    expect(fill.options.duration).toBe(1200);
    // The outline is up before the fill starts, and gone by the end.
    const upAt = Number(lines.keyframes.find((frame) => frame.opacity === '1')!.offset);
    const fillStarts = Number(fill.keyframes[1].offset);
    expect(upAt).toBeLessThan(fillStarts);
    expect(lines.keyframes.at(-1)!.opacity).toBe('0');
    expect(fill.keyframes.at(-1)!.opacity).toBe('1');
  });

  it('leaves no outline behind when the talk moves on mid-build', () => {
    const deck = deckWith(text('title'));
    deck.slides[0].elements.push({ ...text('next'), y: 600 } as SlideElement);
    deck.slides[0].timeline.push({
      id: 't-next', trigger: { on: 'click', ref: null, delay: 0 },
      action: { type: 'appear', target: 'next', value: null },
    });
    const { player, host } = present(deck);
    player.next();
    player.next();
    expect(host.querySelector('.build-outline')).toBeNull();
    expect(settled).toBeGreaterThan(0);
  });

  it('shows the finished text, with no outline, when the step is jumped to', () => {
    const { player, host } = present(deckWith(text('title')));
    player.goTo({ slide: 0, step: 1 });
    expect(animations).toHaveLength(0);
    expect(host.querySelector('.build-outline')).toBeNull();
  });

  it('traces the frame of a picture before fading the picture in', () => {
    const { player, host } = present(deckWith(picture('photo')));
    player.next();
    const frame = host.querySelector<HTMLElement>('.build-outline-frame')!;
    const node = host.querySelector<HTMLElement>('[data-element-id="photo"]')!;
    expect(frame.style.left).toBe(node.style.left);
    expect(frame.style.width).toBe(node.style.width);
    const trace = animations.find((animation) => animation.target.tagName.toLowerCase() === 'rect')!;
    expect(trace.keyframes.map((key) => key.strokeDashoffset)).toEqual(['1', '0', '0']);
  });
});

describe('outlining a shape in while presenting', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    // jsdom does not measure SVG; a 1000-unit outline stands in.
    (SVGElement.prototype as unknown as { getTotalLength: () => number }).getTotalLength = () => 1000;
  });
  afterEach(() => {
    vi.useRealTimers();
    delete (SVGElement.prototype as unknown as { getTotalLength?: unknown }).getTotalLength;
  });

  function rectOf(deck: Deck): { player: Player; rect: () => SVGElement } {
    installCanvasDomShims();
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    const player = new Player({ deck, container: host, resolveSrc: (src) => src });
    return { player, rect: () => host.querySelector<SVGElement>('[data-element-id="card"] svg > rect')! };
  }

  it('traces the whole outline before any fill, then fills, then leaves the shape untouched', () => {
    const { player, rect } = rectOf(deckWith(box('card'), { duration: 1000 }));
    player.next();
    expect(rect().style.strokeDashoffset).toBe('1000');
    expect(rect().style.fillOpacity).toBe('0');
    vi.advanceTimersByTime(560);
    // Traced all the way round, and only now colouring in.
    expect(Number(rect().style.strokeDashoffset)).toBeCloseTo(0);
    expect(Number(rect().style.fillOpacity)).toBeLessThan(0.1);
    vi.advanceTimersByTime(250);
    expect(Number(rect().style.fillOpacity)).toBeGreaterThan(0.3);
    vi.advanceTimersByTime(500);
    expect(rect().style.strokeDasharray).toBe('');
    expect(rect().style.fillOpacity).toBe('');
  });

  it('borrows an outline in its fill colour for a shape with none, and gives it back', () => {
    const { player, rect } = rectOf(deckWith(box('card', { stroke: null, strokeWidth: 0 }), { duration: 1000 }));
    player.next();
    expect(rect().style.stroke).toBe('#336699');
    expect(Number(rect().style.strokeWidth)).toBeGreaterThan(0);
    vi.advanceTimersByTime(1300);
    expect(rect().style.stroke).toBe('');
    expect(rect().style.strokeWidth).toBe('');
    expect(rect().style.strokeOpacity).toBe('');
    expect(rect().getAttribute('stroke')).toBe('none');
  });
});

describe('outline in authoring HTML and the Build panel', () => {
  const canvas = { w: 1920, h: 1080 };
  beforeEach(() => document.body.replaceChildren());

  it('round-trips through a page', () => {
    const node = { dataset: { build: 'click', buildEffect: 'outline', buildDuration: '900' } };
    expect(buildFromNode(node as never, 'title', 0)!.action).toMatchObject({ value: 'outline', duration: 900 });
    const html = slideToHtml(deckWith(text('title'), { duration: 900 }).slides[0], canvas);
    expect(html).toContain('data-build-effect="outline"');
    expect(html).toContain('data-build-duration="900"');
  });

  it('is a choice on any build card, with a time', () => {
    const deck = deckWith(box('card'));
    deck.slides[0].timeline[0].action.value = null;
    const store = new EditorStore(deck, '/tmp/outline');
    const host = document.createElement('div');
    document.body.appendChild(host);
    new TimelinePanel(host, store);
    const select = host.querySelector<HTMLSelectElement>('.timeline-row select.build-action')!;
    select.value = 'appear:outline';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(store.slide!.timeline[0].action).toMatchObject({ value: 'outline', duration: DEFAULT_OUTLINE_DURATION });
    expect(host.querySelector<HTMLSelectElement>('.timeline-row select.build-action')!.value).toBe('appear:outline');
  });
});
