import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const entry = process.argv[2];
if (!entry) throw new Error('Pass the API entry module path.');

const envFile = path.resolve('.env.server');
if (existsSync(envFile)) {
  // Make the project-specific key win over a key exported by an interactive shell.
  if (Object.hasOwn(parseEnv(readFileSync(envFile, 'utf8')), 'OPENAI_API_KEY')) delete process.env.OPENAI_API_KEY;
  process.loadEnvFile(envFile);
}

await import(pathToFileURL(path.resolve(entry)).href);
