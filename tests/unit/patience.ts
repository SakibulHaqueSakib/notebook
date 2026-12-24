import { vi } from 'vitest';

/** `vi.waitFor` gives up after one second, too soon for GitHub's computers and Windows (vitest.config.mts). */
const waitFor = vi.waitFor;
if (process.env['CI'] || process.platform === 'win32') vi.waitFor = (callback, options) => waitFor(callback, options ?? 20_000);
