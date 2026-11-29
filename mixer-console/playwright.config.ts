import { defineConfig } from '@playwright/test';

const alsaOutputDevice = process.env.MIXER_CONSOLE_ALSA_OUTPUT_DEVICE;

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  globalSetup: './tests/global-setup.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: {
    timeout: 30_000,
  },
  reporter: [['list']],
  use: {
    baseURL: process.env.MIXER_CONSOLE_URL,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: /broadcast-audio\.spec\.ts/,
      use: {
        browserName: 'chromium',
        permissions: ['camera'],
        launchOptions: {
          args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-fake-ui-for-media-stream'],
        },
      },
    },
    {
      name: 'chromium-audio',
      testMatch: /broadcast-audio\.spec\.ts/,
      use: {
        browserName: 'chromium',
        launchOptions: {
          args: [
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--autoplay-policy=no-user-gesture-required',
            ...(alsaOutputDevice ? [`--alsa-output-device=${alsaOutputDevice}`] : []),
          ],
        },
      },
    },
    {
      name: 'firefox',
      grep: /guests carousel stays visible below the mosaic video/,
      use: {
        browserName: 'firefox',
      },
    },
  ],
});
