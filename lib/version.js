import fs from 'fs';

// The one place that knows the version: package.json.
export const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
