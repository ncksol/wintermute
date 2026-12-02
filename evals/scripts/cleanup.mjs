import { cleanupTrial } from '../lib/cleanup.mjs';
const [temp, image] = process.argv.slice(2);
if (!temp || !image) throw new Error('Usage: cleanup EXACT_TRIAL_TEMP IMAGE');
cleanupTrial(temp, image);
