/** CSS `#rgb` or `#rrggbb` to Android's signed 32-bit `0xAARRGGBB` colour. */
export function argb(css: string): number {
  const hex = css.trim().replace(/^#/, '');
  const full = hex.length === 3 ? hex.replace(/./g, '$&$&') : hex;
  if (!/^[0-9a-f]{6}$/i.test(full)) return 0;
  return parseInt(`ff${full}`, 16) | 0;
}
