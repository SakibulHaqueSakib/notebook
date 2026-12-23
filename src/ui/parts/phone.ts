/** On a phone, or not. Also `npm run dev:web` with `?phone` in the address, to work on its look. */
if (import.meta.env.DEV && globalThis.location?.search.includes('phone')) {
  document.documentElement.classList.add('phone');
  void import('../phone.css');
}

/** Set by src/android/main.ts before anything is drawn. Hides what needs a computer. */
export const onPhone = !!globalThis.document?.documentElement.classList.contains('phone');

/** Where the desk is, for sentences like "kept on this computer". */
export const THIS_DEVICE = onPhone ? 'this phone' : 'this computer';
