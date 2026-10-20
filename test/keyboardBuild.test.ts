// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDeck, type Deck, type Slide, type SlideElement, type TimelineEntry } from '../src/shared/deck.js';
import { Player } from '../src/renderer/player/player.js';
import { EditorStore } from '../src/renderer/editor/store.js';
import { TimelinePanel } from '../src/renderer/editor/timelinePanel.js';
import { buildFromNode, slideToHtml } from '../src/shared/htmlSlides.js';
import {
  DEFAULT_KEYBOARD_DURATION, DEFAULT_KEY_PRESS_DURATION, buildEffect, effectDuration,
} from '../src/shared/timeline.js';
import { installCanvasDomShims } from './support/canvasHarness.js';

/**
 * Keyboard: text types in a character at a time, each popping up a little as
 * it lands, as Keynote's Keyboard does. Anything that is not text presses in
 * whole, like a key. The characters are split into spans only while the
 * typing lasts; the resting slide is the markup the renderer made.
 */

function text(id: string, html = id): SlideElement {
  return {
    id, type: 'text', x: 0, y: 0, w: 800, h: 200, rot: 0, z: 1, opacity: 1,
    class: [], style: {}, html, align: 'left', valign: 'top',
  } as SlideElement;
}

function box(id: string): SlideElement {
  return {
    id, type: 'shape', shape: 'rect', x: 0, y: 300, w: 200, h: 100, rot: 0, z: 2, opacity: 1,
    class: [], style: {}, fill: '#336699', stroke: null, strokeWidth: 0,
    radius: 0, path: null, pathSize: null, arrowStart: false, arrowEnd: false,
  } as SlideElement;
}

function deckWith(element: SlideElement, action: Partial<TimelineEntry['action']> = {}): Deck {
  const deck = emptyDeck('Keyboard');
  deck.slides[0].elements.push(element, text('next'));
  deck.slides[0].timeline.push(
    {
      id: 't-keys', trigger: { on: 'click', ref: null, delay: 0 },
      action: { type: 'appear', target: element.id, value: 'keyboard', ...action },
    },
    {
      id: 't-next', trigger: { on: 'click', ref: null, delay: 0 },
      action: { type: 'appear', target: 'next', value: null },
    },
  );
  return deck;
}

const keys = (target: string): TimelineEntry => ({
  id: 'b', trigger: { on: 'click', ref: null, delay: 0 },
  action: { type: 'appear', target, value: 'keyboard' },
}) as TimelineEntry;

describe('keyboard builds', () => {
  it('is an animated appear, timed for typing on text and for a key press otherwise', () => {
    const slide = { id: 's', elements: [text('t'), box('b')], timeline: [] } as unknown as Slide;
    expect(buildEffect(keys('t'), slide)).toBe('keyboard');
    expect(effectDuration(keys('t'), 'keyboard', slide)).toBe(DEFAULT_KEYBOARD_DURATION);
    expect(effectDuration(keys('b'), 'keyboard', slide)).toBe(DEFAULT_KEY_PRESS_DURATION);
    expect(effectDuration({ ...keys('b'), action: { ...keys('b').action, duration: 900 } }, 'keyboard', slide)).toBe(900);
  });

  it('has no disappear form', () => {
    const slide = { id: 's', elements: [text('t')], timeline: [] } as unknown as Slide;
    expect(buildEffect({ ...keys('t'), action: { ...keys('t').action, type: 'disappear' } }, slide)).toBeNull();
  });
});

describe('typing in while presenting', () => {
  let animations: Array<{ target: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions }> = [];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    animations = [];
    // jsdom has no Web Animations; record what the player asks for instead.
    (Element.prototype as unknown as { animate: unknown }).animate = function animate(
      this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions,
    ) {
      animations.push({ target: this, keyframes, options });
      return { finish() {}, cancel() {}, finished: new Promise(() => {}) };
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    delete (Element.prototype as unknown as { animate?: unknown }).animate;
  });

  function present(deck: Deck): { player: Player; host: HTMLElement } {
    installCanvasDomShims();
    const host = document.createElement('div');
    document.body.replaceChildren(host);
    return { player: new Player({ deck, container: host, resolveSrc: (src) => src }), host };
  }
  const content = (host: HTMLElement, id: string) =>
    host.querySelector<HTMLElement>(`[data-element-id="${id}"] .text-content`)!;

  it('lands one character after another, in reading order, over the build time', () => {
    const { player, host } = present(deckWith(text('title', '<p>Hi <b>yo</b></p>'), { duration: 1000 }));
    const before = content(host, 'title').innerHTML;
    player.next();
    const typed = [...content(host, 'title').querySelectorAll<HTMLElement>('span[data-typed="character"]')];
    expect(typed.map((span) => span.textContent)).toEqual(['H', 'i', 'y', 'o']);
    // The words read as they did: spaces stay, formatting stays around its letters.
    expect(content(host, 'title').textContent).toBe('Hi yo');
    expect(typed[2].parentElement!.tagName).toBe('B');

    const landings = animations.filter((animation) => typed.includes(animation.target as HTMLElement));
    expect(landings).toHaveLength(4);
    const delays = landings.map((animation) => Number(animation.options.delay));
    expect(delays[0]).toBe(0);
    expect(delays).toEqual([...delays].sort((a, b) => a - b));
    const last = landings[3];
    expect(Number(last.options.delay) + Number(last.options.duration)).toBeCloseTo(1000);
    // Hidden until it lands, then up a little and back down.
    expect(last.options.fill).toBe('backwards');
    expect(last.keyframes[0].opacity).toBe('0');
    expect(last.keyframes.map((frame) => frame.top)).toEqual(['0', '-0.22em', '0']);

    // When the time is up the text is the renderer's own markup again.
    vi.advanceTimersByTime(1000);
    expect(content(host, 'title').innerHTML).toBe(before);
  });

  it('brings a list marker in with its item', () => {
    const { player } = present(deckWith(text('list', '<ul><li>ab</li><li>cd</li></ul>')));
    player.next();
    const markers = animations.filter((animation) => animation.options.pseudoElement === '::before');
    expect(markers).toHaveLength(2);
    const typed = animations.filter((animation) => (animation.target as HTMLElement).dataset?.typed);
    expect(markers[1].options.delay).toBe(typed[2].options.delay);
  });

  it('puts the text back at once when the talk moves on mid-typing', () => {
    const { player, host } = present(deckWith(text('title', 'Typing'), { duration: 3000 }));
    const before = content(host, 'title').innerHTML;
    player.next();
    expect(content(host, 'title').innerHTML).not.toBe(before);
    player.next();
    expect(content(host, 'title').innerHTML).toBe(before);
  });

  it('shows the whole text, untouched, when the step is jumped to', () => {
    const { player, host } = present(deckWith(text('title', 'Typing')));
    player.goTo({ slide: 0, step: 1 });
    expect(animations).toHaveLength(0);
    expect(content(host, 'title').querySelector('[data-typed]')).toBeNull();
  });

  it('presses anything else in whole, like a key', () => {
    const { player, host } = present(deckWith(box('card')));
    player.next();
    expect(animations).toHaveLength(1);
    expect(animations[0].target).toBe(host.querySelector('[data-element-id="card"]'));
    expect(animations[0].options.duration).toBe(DEFAULT_KEY_PRESS_DURATION);
    expect(animations[0].keyframes.at(-1)).toMatchObject({ scale: '1', translate: '0 0' });
  });
});

describe('keyboard in authoring HTML and the Build panel', () => {
  const canvas = { w: 1920, h: 1080 };
  beforeEach(() => document.body.replaceChildren());

  it('round-trips through a page', () => {
    const node = { dataset: { build: 'click', buildEffect: 'keyboard', buildDuration: '2000' } };
    expect(buildFromNode(node as never, 'title', 0)!.action).toMatchObject({ value: 'keyboard', duration: 2000 });
    const html = slideToHtml(deckWith(text('title'), { duration: 2000 }).slides[0], canvas);
    expect(html).toContain('data-build-effect="keyboard"');
    expect(html).toContain('data-build-duration="2000"');
  });

  it('is a choice on any build card, timed for what it builds', () => {
    for (const [element, ms] of [[text('title'), '1500'], [box('card'), '400']] as const) {
      document.body.replaceChildren();
      const deck = deckWith(element);
      deck.slides[0].timeline[0].action.value = null;
      const store = new EditorStore(deck, '/tmp/keyboard');
      const host = document.createElement('div');
      document.body.appendChild(host);
      new TimelinePanel(host, store);
      const select = host.querySelector<HTMLSelectElement>('.timeline-row select.build-action')!;
      select.value = 'appear:keyboard';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      expect(store.slide!.timeline[0].action.value).toBe('keyboard');
      expect(host.querySelector<HTMLInputElement>('.timeline-row input.build-duration')!.value).toBe(ms);
    }
  });
});
