/** Reads a calendar file beside the app: `ical.js` never comes back from some rules, and then this is ended. */
import { parentPort, workerData } from 'node:worker_threads';
import { readIcs } from '../core/ics.ts';

const { text, now, skip } = workerData as { text: string; now: number; skip: number[] };
parentPort!.postMessage({ content: readIcs(text, new Date(now), new Set(skip), (series) => parentPort!.postMessage({ series })) });
