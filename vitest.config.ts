import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Some tests start git in a temporary folder, which is slow on a busy machine and on Windows.
    testTimeout: 20_000,
  },
});
