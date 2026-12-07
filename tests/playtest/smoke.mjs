import { play } from './lib.mjs';
await play({ name: 'smoke', viewport: { width: 1440, height: 900 }, steps: [['shot'], ['key', 'Enter'], ['wait', 8000], ['shot'], ['key', 'Enter'], ['wait', 8000], ['shot'], ['key', 'Enter'], ['wait', 8000], ['shot']] });
