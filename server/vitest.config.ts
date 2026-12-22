import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Tests set NODE_ENV=test so config validation can use test defaults.
    env: { NODE_ENV: 'test' },
  },
});
