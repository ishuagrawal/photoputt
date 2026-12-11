import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { perceivePlugin } from './server/perceive.ts';

export default defineConfig(({ mode }) => {
  // read without a VITE_ prefix, so the key stays on the server and out of the bundle
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react(), perceivePlugin(process.env.GEMINI_API_KEY || env.GEMINI_API_KEY || '')],
    build: { target: 'es2022' },
    test: { include: ['tests/**/*.test.ts'], environment: 'node' },
  };
});
