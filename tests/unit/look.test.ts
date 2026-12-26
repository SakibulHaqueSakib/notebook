import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const all = readFileSync(new URL('../../src/ui/tokens.css', import.meta.url), 'utf8');
const css = all.split('/* Plain look')[0]!;
const read = (text: string) => Object.fromEntries([...text.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]));
const [light, dark, system] = [css.split('/* Dark Theme')[0]!, css.split('/* Dark Theme')[1]!.split('@media')[0]!, css.split('@media (prefers-color-scheme')[1]!].map(read) as [Colours, Colours, Colours];
type Colours = Record<string, string>;
type Three = [number, number, number];

/** In the order of the left bar. */
const KINDS = ['tasks', 'papers', 'work', 'drafts', 'meetings', 'calendar', 'thoughts', 'ailog'];
const LEVELS = ['bg-rail', 'bg-canvas', 'bg-surface'];

const linear = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as Three;
const luminance = (hex: string) => linear(hex).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i]!, 0);
const contrast = (a: string, b: string) => {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number];
  return (high + 0.05) / (low + 0.05);
};
const times = (matrix: Three[], v: Three) => matrix.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]) as Three;
/** OKLab: a distance of 0.02 is about the smallest that is seen. */
const oklab = (rgb: Three) =>
  times(
    [[0.21045, 0.79362, -0.00407], [1.978, -2.42859, 0.45059], [0.0259, 0.78277, -0.80868]],
    times([[0.41222, 0.53633, 0.05145], [0.2119, 0.6807, 0.1074], [0.0883, 0.28172, 0.62998]], rgb).map(Math.cbrt) as Three,
  );
const apart = (a: Three, b: Three) => Math.hypot(...oklab(a).map((v, i) => v - oklab(b)[i]!));
/** Machado and others, 2009: complete colour blindness of each kind. */
const SEEN: Record<string, Three[]> = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const as = (sight: string, hex: string) => times(SEEN[sight]!, linear(hex)).map((v) => Math.min(1, Math.max(0, v))) as Three;

test('both dark blocks say the same', () => expect(system).toEqual(dark));

test('docs/design shows the tokens the app uses', () =>
  expect(readFileSync(new URL('../../docs/design/tokens.css', import.meta.url), 'utf8')).toBe(all));

test.each([['light', light], ['dark', dark]])('%s: kinds of things can be read and told apart', (_, colours) => {
  const hue = (kind: string) => colours[`kind-${kind}`]!;
  const lightness = KINDS.map((k) => oklab(linear(hue(k)))[0]);
  expect(Math.max(...lightness) - Math.min(...lightness)).toBeLessThan(0.01);
  for (const kind of [...KINDS, 'none']) for (const level of LEVELS) expect(contrast(hue(kind), colours[level]!), `${kind} on ${level}`).toBeGreaterThan(4.5);

  KINDS.forEach((kind, i) => {
    for (const other of KINDS.slice(i + 1)) expect(apart(linear(hue(kind)), linear(hue(other))), `${kind} ${other}`).toBeGreaterThan(0.04);
    // Those that stand together in the bar stay apart for every eye.
    const next = KINDS[i + 1];
    if (next) for (const sight in SEEN) expect(apart(as(sight, hue(kind)), as(sight, hue(next))), `${sight}: ${kind} ${next}`).toBeGreaterThan(0.04);
    // Not a highlight colour, and not the red of what is late.
    for (const name of [...Object.keys(colours).filter((n) => /^hl-.*-bar$/.test(n)), 'danger-text']) expect(apart(linear(hue(kind)), linear(colours[name]!)), `${kind} ${name}`).toBeGreaterThan(0.05);
  });
});

test.each([['light', light], ['dark', dark]])('%s: the bar, the desk and the page are three steps', (_, colours) => {
  const [bar, desk, page] = LEVELS.map((level) => oklab(linear(colours[level]!))[0]) as Three;
  expect(desk - bar).toBeGreaterThan(0.03);
  expect(page - desk).toBeGreaterThan(0.03);
});

test('Plain: its words can be read on its own surfaces', () => {
  const [day, night] = [/data-look="plain"\] \{([^}]*)/, /data-look="plain"\]\[data-theme="dark"\] \{([^}]*)/].map((block) => read(all.match(block)![1]!)) as [Colours, Colours];
  for (const [colours, own] of [[light, day], [dark, night]] as const)
    for (const text of ['text-secondary', 'text-muted']) for (const level of LEVELS) expect(contrast(colours[text]!, { ...colours, ...own }[level]!), `${text} on ${level}`).toBeGreaterThan(4.5);
});
