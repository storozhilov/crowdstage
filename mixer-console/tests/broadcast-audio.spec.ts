import { expect, test } from '@playwright/test';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

function baseURL(url: string): string {
  return url.replace(/\/+$/, '');
}

async function postAction(
  consoleURL: string,
  subsystem: 'media-mixer' | 'mosaic-composer',
  action: 'start' | 'stop',
): Promise<void> {
  const response = await fetch(
    `${baseURL(consoleURL)}/api/subsystems/${subsystem}/${action}`,
    { method: 'POST' },
  );
  if (!response.ok) {
    throw new Error(`POST ${subsystem}/${action} status = ${response.status}`);
  }
}

interface AudioPlaybackState {
  muted: boolean;
  volume: number;
  paused: boolean;
  hasStream: boolean;
}

async function audioPlaybackState(page: import('@playwright/test').Page): Promise<AudioPlaybackState[]> {
  return page.$$eval('audio', (elements) =>
    elements.map((element) => ({
      muted: element.muted,
      volume: element.volume,
      paused: element.paused,
      hasStream: element.srcObject instanceof MediaStream,
    })),
  );
}

async function expectPlayback(
  page: import('@playwright/test').Page,
  expected: { muted: boolean; volume: number },
): Promise<void> {
  await expect
    .poll(async () => {
      const states = await audioPlaybackState(page);
      if (states.length === 0) {
        return false;
      }
      return states.every(
        (state) =>
          state.hasStream &&
          state.muted === expected.muted &&
          !state.paused &&
          Math.abs(state.volume - expected.volume) < 0.02,
      );
    })
    .toBe(true);
}

test('broadcast audio monitor controls broadcast audio playback', async ({ page }) => {
  const consoleURL = requireEnv('CONTROL_PLANE_URL');

  await postAction(consoleURL, 'media-mixer', 'stop');
  await postAction(consoleURL, 'media-mixer', 'start');

  const monitorSwitch = page.locator('#broadcast-monitor-switch');
  const muteSwitch = page.locator('#broadcast-mute-switch');
  const gainSlider = page.locator('#broadcast-gain');
  const signalLevel = page.locator('#broadcast-signal-level');
  const audioStatus = page.locator('#broadcast-audio-status');

  try {
    await page.goto('/');

    await expect(page.getByRole('complementary', { name: 'Broadcast audio' })).toBeVisible();
    await expect(monitorSwitch).toHaveAttribute('data-state', 'on', { timeout: 30_000 });
    await expect(muteSwitch).toHaveAttribute('data-state', 'off');
    await expect(gainSlider).toHaveValue('1');

    await expect
      .poll(async () => (await audioStatus.getAttribute('data-identity')) ?? '', {
        timeout: 30_000,
      })
      .toMatch(/^control-plane-monitor-/);

    await expect
      .poll(async () => Number(await audioStatus.getAttribute('data-tracks')), {
        timeout: 30_000,
      })
      .toBeGreaterThan(0);

    await expectPlayback(page, { muted: false, volume: 1 });

    await expect
      .poll(async () => Number(await signalLevel.getAttribute('data-level')), {
        timeout: 30_000,
      })
      .toBeGreaterThan(0);

    await gainSlider.fill('0.5');
    await expect(gainSlider).toHaveAttribute('data-gain', '0.50');
    await expectPlayback(page, { muted: false, volume: 0.5 });

    await muteSwitch.click();
    await expect(muteSwitch).toHaveAttribute('data-state', 'on');
    await expect(audioStatus).toHaveAttribute('data-output-muted', 'true');
    await expectPlayback(page, { muted: true, volume: 0.5 });
    await expect
      .poll(async () => Number(await signalLevel.getAttribute('data-level')))
      .toBeGreaterThan(0);

    await muteSwitch.click();
    await expect(muteSwitch).toHaveAttribute('data-state', 'off');
    await expect(audioStatus).toHaveAttribute('data-output-muted', 'false');
    await expectPlayback(page, { muted: false, volume: 0.5 });

    await monitorSwitch.click();
    await expect(monitorSwitch).toHaveAttribute('data-state', 'off');
    await expect(audioStatus).toHaveAttribute('data-monitoring', 'false');
    await expectPlayback(page, { muted: true, volume: 0.5 });
    await expect
      .poll(async () => Number(await signalLevel.getAttribute('data-level')))
      .toBeGreaterThan(0);

    await monitorSwitch.click();
    await expect(monitorSwitch).toHaveAttribute('data-state', 'on', { timeout: 30_000 });
    await expect(audioStatus).toHaveAttribute('data-monitoring', 'true');
    await expectPlayback(page, { muted: false, volume: 0.5 });
  } finally {
    await postAction(consoleURL, 'media-mixer', 'stop').catch(() => undefined);
  }
});
