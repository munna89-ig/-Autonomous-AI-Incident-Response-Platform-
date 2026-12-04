import { existsSync } from 'node:fs';
// Nest's dev launcher does not load the project's local environment file.
if (existsSync('.env')) process.loadEnvFile('.env');
