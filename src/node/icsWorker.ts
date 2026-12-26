/** Reads a calendar file beside the app: `ical.js` never comes back from some rules, and then this is ended. */
import { parentPort, workerData } from 'node:worker_threads';
import { readIcs } from '../core/ics.ts';

const { bytes, now, skip, secrets } = workerData as { bytes: Uint8Array; now: number; skip: number[]; secrets: string[] };
const text = new TextDecoder().decode(bytes);
parentPort!.postMessage({ content: readIcs(text, new Date(now), new Set(skip), (series) => parentPort!.postMessage({ series }), secrets) });
