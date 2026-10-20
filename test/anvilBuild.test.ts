// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyDeck, type Deck, type Slide, type SlideElement, type TimelineEntry } from '../src/shared/deck.js';
import { Player } from '../src/renderer/player/player.js';
import { EditorStore } from '../src/renderer/editor/store.js';
import { TimelinePanel } from '../src/renderer/editor/timelinePanel.js';
import { buildFromNode, slideToHtml } from '../src/shared/htmlSlides.js';
import { DEFAULT_ANVIL_DURATION, buildEffect, effectDuration } from '../src/shared/timeline.js';
import { installCanvasDomShims } from './support/canvasHarness.js';

/**
 * Anvil: an object drops straight down from above the slide, accelerating,
 * and stops dead in its place, as Keynote's Anvil does; at that moment a
 * burst of dust spreads out along its bottom edge and fades. The object
 * itself never moves after it lands, and the dust is only ever there while
 * the build plays.
 */

const slide = { id: 's', elements: [], timeline: [] } as unknown as Slide;
const entry = (type: 'appear' | 'disappear', value: string | null, duration?: number): TimelineEntry => ({
  id: 'b', trigger: { on: 'click', ref: null, delay: 0 },
  action: { type, target: 'e', value, ...(duration === undefined ? {} : { duration }) },
}) as TimelineEntry;

function text(id: string): SlideElement {
  return {
    id, type: 'text', x: 200, y: 300, w: 400, h: 100, rot: 0, z: 1, opacity: 1,
    class: [], style: {}, html: id, align: 'left', valign: 'top',
  } as SlideElement;
}

function deckWith(action: Partial<TimelineEntry['action']> = {}): Deck {
  const deck = emptyDeck('Anvil');
  deck.slides[0].elements.push(text('title'), text('next'));
  deck.slides[0].timeline.push(
    {
      id: 't-anvil', trigger: { on: 'click', ref: null, delay: 0 },
      action: { type: 'appear', target: 'title', value: 'anvil', ...action },
    },
    {
      id: 't-next', trigger: { on: 'click', ref: null, delay: 0 },
      action: { type: 'appear', target: 'next', value: null },
    },
  );
  return deck;
}

describe('anvil builds', () => {
  it('is an animated appear with its own default time', () => {
    expect(buildEffect(entry('appear', 'anvil'), slide)).toBe('anvil');
    expect(effectDuration(entry('appear', 'anvil'), 'anvil')).toBe(DEFAULT_ANVIL_DURATION);
    expect(effectDuration(entry('appear', 'anvil', 700), 'anvil')).toBe(700);
  });

  it('has no disappear form', () => {
    expect(buildEffect(entry('disappear', 'anvil'), slide)).toBeNull();
  });
});

describe('dropping an anvil while presenting', () => {
  let animations: Array<{ target: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions }> = [];
  let finished = 0;
  beforeEach(() => {
    animations = [];
    finished = 0;
    // jsdom has no Web Animations; record what the player asks for instead.
    (Element.prototype as unknown as { animate: unknown }).animate = function animate(
      this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions,
    ) {
      animations.push({ target: this, keyframes, options });
      return { finish() { finished++; }, cancel() {}, finished: new Promise(() => {}) };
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

  it('falls straight down from wholly above the slide, faster and faster, and stops dead', () => {
    const { player, host } = present(deckWith({ duration: 900 }));
    player.next();
    const fall = animations.find((animation) => (animation.target as HTMLElement).dataset.elementId === 'title')!;
    expect(fall.options.duration).toBe(900);
    const start = /^0 (-?[\d.]+)px$/.exec(String(fall.keyframes[0].translate));
    // The element's bottom edge is at 400; it starts above the top edge.
    expect(Number(start![1])).toBeLessThan(-400);
    // An ease-in: it leaves slowly and arrives at full speed.
    expect(fall.keyframes[0].easing).toMatch(/^cubic-bezier\(\.32,\s*0,\s*\.67,\s*0\)$/);
    // Once down, nothing about it moves: no squash, no bounce.
    const landed = fall.keyframes.slice(1);
    expect(landed.every((frame) => frame.translate === '0 0')).toBe(true);
    expect(fall.keyframes.some((frame) => 'scale' in frame || 'transform' in frame)).toBe(false);
    expect(host.querySelector('.build-dust')).not.toBeNull();
  });

  it('bursts its dust out at the moment of impact, along the bottom edge, and fades it', () => {
    const { player, host } = present(deckWith({ duration: 1000 }));
    player.next();
    const puffs = [...host.querySelectorAll<HTMLElement>('.build-dust > span')];
    expect(puffs.length).toBeGreaterThan(4);
    for (const puff of puffs) {
      const top = parseFloat(puff.style.top) + parseFloat(puff.style.height) / 2;
      expect(top).toBeCloseTo(400);
    }
    const clouds = animations.filter((animation) => puffs.includes(animation.target as HTMLElement));
    expect(clouds.length).toBeGreaterThanOrEqual(puffs.length);
    // Held back until the object lands, unseen until then, and gone at the end.
    for (const cloud of clouds) expect(cloud.options.delay).toBeGreaterThan(300);
    const fades = clouds.filter((cloud) => cloud.keyframes.some((frame) => 'opacity' in frame));
    expect(fades).toHaveLength(puffs.length);
    for (const fade of fades) {
      expect(fade.keyframes[0].opacity).toBe('0');
      expect(fade.keyframes.at(-1)!.opacity).toBe('0');
    }
  });

  it('lands and clears its dust at once when the talk moves on', () => {
    const { player, host } = present(deckWith());
    player.next();
    player.next();
    expect(finished).toBeGreaterThan(0);
    expect(host.querySelector('.build-dust')).toBeNull();
  });

  it('shows the object in place, with no dust, when the step is jumped to', () => {
    const { player, host } = present(deckWith());
    player.goTo({ slide: 0, step: 1 });
    expect(animations).toHaveLength(0);
    expect(host.querySelector('.build-dust')).toBeNull();
    expect(host.querySelector<HTMLElement>('[data-element-id="title"]')!.style.visibility).toBe('visible');
  });
});

describe('anvil in authoring HTML and the Build panel', () => {
  const canvas = { w: 1920, h: 1080 };
  beforeEach(() => document.body.replaceChildren());

  it('round-trips through a page', () => {
    const node = { dataset: { build: 'click', buildEffect: 'anvil', buildDuration: '800' } };
    expect(buildFromNode(node as never, 'title', 0)!.action).toMatchObject({ value: 'anvil', duration: 800 });
    const html = slideToHtml(deckWith({ duration: 800 }).slides[0], canvas);
    expect(html).toContain('data-build-effect="anvil"');
    expect(html).toContain('data-build-duration="800"');
  });

  it('is a choice on any build card, with a time', () => {
    const deck = deckWith();
    deck.slides[0].timeline[0].action.value = null;
    const store = new EditorStore(deck, '/tmp/anvil');
    const host = document.createElement('div');
    document.body.appendChild(host);
    new TimelinePanel(host, store);
    const select = host.querySelector<HTMLSelectElement>('.timeline-row select.build-action')!;
    expect([...select.options].map((option) => option.value)).toContain('appear:anvil');
    select.value = 'appear:anvil';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    expect(store.slide!.timeline[0].action).toMatchObject({ value: 'anvil', duration: DEFAULT_ANVIL_DURATION });
    expect(host.querySelector<HTMLInputElement>('.timeline-row input.build-duration')!.value).toBe('1000');
  });
});
