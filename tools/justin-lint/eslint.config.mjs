import { fileURLToPath } from 'node:url';
import { includeIgnoreFile } from 'eslint/config';
import { defineConfig } from '@cognirail/eslint-config';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));

export default [
  includeIgnoreFile(fileURLToPath(new URL('ignore.txt', import.meta.url))),
  ...defineConfig({ tsconfigRootDir: repositoryRoot }),
];
