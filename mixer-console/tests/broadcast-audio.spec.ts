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

interface BroadcastAudioState {
  muted: boolean;
  gain: number;
}

async function broadcastAudioState(mixerURL: string): Promise<BroadcastAudioState> {
  const response = await fetch(`${baseURL(mixerURL)}/health`);
  if (!response.ok) {
    throw new Error(`GET media mixer health status = ${response.status}`);
  }
  const health = (await response.json()) as {
    subsystems?: { mixer?: { broadcast_audio_muted?: boolean; broadcast_audio_gain?: number } };
  };
  const mixer = health.subsystems?.mixer;
  return {
    muted: mixer?.broadcast_audio_muted === true,
    gain: typeof mixer?.broadcast_audio_gain === 'number' ? mixer.broadcast_audio_gain : 1,
  };
}

async function setBroadcastAudio(
  consoleURL: string,
  controls: { muted?: boolean; gain?: number },
): Promise<void> {
  if (controls.muted !== undefined) {
    const response = await fetch(
      `${baseURL(consoleURL)}/api/subsystems/media-mixer/broadcast-audio-mute`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ muted: controls.muted }),
      },
    );
    if (!response.ok) {
      throw new Error(`POST broadcast-audio-mute status = ${response.status}`);
    }
  }
  if (controls.gain !== undefined) {
    const response = await fetch(
      `${baseURL(consoleURL)}/api/subsystems/media-mixer/broadcast-audio-gain`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gain: controls.gain }),
      },
    );
    if (!response.ok) {
      throw new Error(`POST broadcast-audio-gain status = ${response.status}`);
    }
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

test('broadcast audio playback control unit mutes and adjusts broadcast audio', async ({ page }) => {
  const consoleURL = requireEnv('CONTROL_PLANE_URL');
  const mixerURL = requireEnv('MEDIA_MIXER_URL');

  await postAction(consoleURL, 'media-mixer', 'stop');
  await postAction(consoleURL, 'media-mixer', 'start');
  await setBroadcastAudio(consoleURL, { muted: false, gain: 1 });

  const monitorSwitch = page.locator('#broadcast-monitor-switch');
  const muteSwitch = page.locator('#broadcast-mute-switch');
  const gainSlider = page.locator('#broadcast-gain');
  const signalLevel = page.locator('#broadcast-signal-level');
  const audioStatus = page.locator('#broadcast-audio-status');

  try {
    await page.goto('/');

    await expect(page.getByRole('complementary', { name: 'Broadcast audio' })).toBeVisible();
    await expect(monitorSwitch).toHaveAttribute('data-state', 'off');
    await expect(monitorSwitch).toBeDisabled();
    await expect(muteSwitch).toHaveAttribute('data-state', 'off');
    await expect(gainSlider).toHaveValue('1');
    await expect.poll(async () => broadcastAudioState(mixerURL)).toEqual({ muted: false, gain: 1 });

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
    await expect
      .poll(async () => (await broadcastAudioState(mixerURL)).gain, { timeout: 30_000 })
      .toBe(0.5);
    await expectPlayback(page, { muted: false, volume: 1 });

    await muteSwitch.click();
    await expect(muteSwitch).toHaveAttribute('data-state', 'on');
    await expect(audioStatus).toHaveAttribute('data-output-muted', 'true');
    await expect
      .poll(async () => (await broadcastAudioState(mixerURL)).muted, { timeout: 30_000 })
      .toBe(true);
    await expectPlayback(page, { muted: false, volume: 1 });
    await expect
      .poll(async () => Number(await signalLevel.getAttribute('data-level')), {
        timeout: 30_000,
      })
      .toBe(0);

    await muteSwitch.click();
    await expect(muteSwitch).toHaveAttribute('data-state', 'off');
    await expect(audioStatus).toHaveAttribute('data-output-muted', 'false');
    await expect
      .poll(async () => (await broadcastAudioState(mixerURL)).muted, { timeout: 30_000 })
      .toBe(false);
    await expectPlayback(page, { muted: false, volume: 1 });
    await expect
      .poll(async () => Number(await signalLevel.getAttribute('data-level')), {
        timeout: 30_000,
      })
      .toBeGreaterThan(0);
    await expect(monitorSwitch).toHaveAttribute('data-state', 'off');
    await expect(monitorSwitch).toBeDisabled();

    await gainSlider.fill('1');
    await expect
      .poll(async () => (await broadcastAudioState(mixerURL)).gain, { timeout: 30_000 })
      .toBe(1);
  } finally {
    await postAction(consoleURL, 'media-mixer', 'stop').catch(() => undefined);
  }
});
