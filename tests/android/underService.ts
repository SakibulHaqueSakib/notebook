/** Set up for the suites of `src/node` that run a second time, over the phone's file layer. */
import './bridge';
import { known } from '../../src/android/fs';

// These suites change files behind the service's back, which nothing on a phone can do.
known.set = () => known;
