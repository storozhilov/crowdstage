import {
  connectBroadcastAudioMonitor,
  type BroadcastAudioMonitorHandle,
} from './broadcast-audio';
import { connectCameraSources } from './camera-sources';
import { connectCardRowView, connectRoomView, type CardRowViewHandle } from './room-view';

interface Parameter {
  name: string;
  value: string;
}

interface MixerConsoleConfig {
  controlPlaneURL: string;
}

declare global {
  interface Window {
    __MIXER_CONSOLE_CONFIG__?: MixerConsoleConfig;
  }
}

interface StudioStatus {
  broadcastedParticipantIdentity: string | null;
  publishedParticipantIdentities: string[];
}

interface BroadcastAudioStatus {
  muted: boolean;
  gain: number;
}

interface SubsystemStatus {
  id: string;
  title: string;
  reachable: boolean;
  status: string | null;
  state: string | null;
  parameters: Parameter[];
  studio?: StudioStatus;
  broadcastAudio?: BroadcastAudioStatus;
  error?: string;
}

interface StatusResponse {
  status: string;
  subsystems: SubsystemStatus[];
}

interface ActionResponse {
  status: string;
  subsystem?: {
    id: string;
    title: string;
    ok: boolean;
    error?: string;
    response?: { status?: string };
  };
}

interface Panel {
  id: string;
  title: string;
  card: HTMLElement;
  stateBadge: HTMLElement;
  healthBadge: HTMLElement;
  switchButton: HTMLButtonElement;
  switchLabel: HTMLElement;
  parameters: HTMLElement;
  error: HTMLElement;
}

const POLL_INTERVAL_MS = 2000;
const PANEL_IDS = ['media-mixer', 'mosaic-composer'];

const message = getElement<HTMLParagraphElement>('#message');
const panels = PANEL_IDS.map((id) => createPanel(id));
const pending = new Set<string>();

let statusInFlight = false;
let guestsView: CardRowViewHandle | null = null;
let studioView: CardRowViewHandle | null = null;
let broadcastAudioView: BroadcastAudioMonitorHandle | null = null;

function getElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`missing element: ${selector}`);
  }
  return element;
}

function requireElement<T extends Element>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) {
    throw new Error(`missing element: ${selector}`);
  }
  return element;
}

function createPanel(id: string): Panel {
  const card = getElement<HTMLElement>(`.subpanel[data-id="${id}"]`);

  return {
    id,
    title: requireElement<HTMLElement>(card, 'h2').textContent ?? id,
    card,
    stateBadge: requireElement<HTMLElement>(card, '[data-role="state"]'),
    healthBadge: requireElement<HTMLElement>(card, '[data-role="health"]'),
    switchButton: requireElement<HTMLButtonElement>(card, '[data-role="switch"]'),
    switchLabel: requireElement<HTMLElement>(card, '[data-role="label"]'),
    parameters: requireElement<HTMLElement>(card, '[data-role="parameters"]'),
    error: requireElement<HTMLElement>(card, '[data-role="error"]'),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function controlPlaneURL(pathname: string): string {
  const config = window.__MIXER_CONSOLE_CONFIG__;
  if (!config?.controlPlaneURL) {
    throw new Error('the MixerConsole ControlPlane URL is not configured');
  }
  return new URL(pathname, config.controlPlaneURL).toString();
}

function isActiveSwitchState(state: string | undefined): boolean {
  return state === 'on' || state === 'failed';
}

function setSwitch(panel: Panel, state: string, label: string): void {
  panel.switchButton.dataset.state = state;
  panel.switchButton.setAttribute(
    'aria-checked',
    isActiveSwitchState(state) ? 'true' : 'false',
  );
  panel.switchButton.disabled = !isActiveSwitchState(state) && state !== 'off';
  panel.switchLabel.textContent = label;
}

function switchState(state: string | null): string {
  if (state === 'running') {
    return 'on';
  }
  if (state === 'failed') {
    return 'failed';
  }
  if (state === 'idle') {
    return 'off';
  }
  return 'unknown';
}

function switchLabel(title: string, state: string): string {
  if (state === 'on') {
    return `${title} on`;
  }
  if (state === 'failed') {
    return `${title} failed`;
  }
  if (state === 'off') {
    return `${title} off`;
  }
  return `${title} state unknown`;
}

function showMessage(text: string, kind: 'info' | 'error'): void {
  message.dataset.kind = kind;
  message.textContent = text;
}

function clearMessage(): void {
  message.dataset.kind = 'info';
  message.textContent = '';
}

function renderStatus(status: StatusResponse): void {
  document.body.dataset.status = status.status;

  for (const panel of panels) {
    const subsystem = status.subsystems.find((entry) => entry.id === panel.id);
    renderSubsystem(panel, subsystem);
  }

  const mediaMixer = status.subsystems.find((entry) => entry.id === 'media-mixer');
  studioView?.setSelectedParticipant(
    mediaMixer?.studio?.broadcastedParticipantIdentity ?? null,
  );
  if (mediaMixer?.broadcastAudio) {
    broadcastAudioView?.setRemoteControls(
      mediaMixer.broadcastAudio.muted,
      mediaMixer.broadcastAudio.gain,
    );
  }
}

function renderSubsystem(panel: Panel, subsystem: SubsystemStatus | undefined): void {
  if (!subsystem) {
    renderUnavailable(panel, 'subsystem status is missing');
    return;
  }

  const state = subsystem.state ?? (subsystem.reachable ? 'unknown' : 'unreachable');
  const health = subsystem.reachable ? subsystem.status ?? 'unknown' : 'unreachable';

  panel.card.dataset.state = state;
  panel.card.dataset.health = health;
  panel.stateBadge.dataset.value = state;
  panel.stateBadge.textContent = state;
  panel.healthBadge.dataset.value = health;
  panel.healthBadge.textContent = health;

  if (!pending.has(panel.id)) {
    const nextSwitchState = switchState(subsystem.state);
    setSwitch(panel, nextSwitchState, switchLabel(subsystem.title, nextSwitchState));
  }

  renderParameters(panel, subsystem.parameters);
  panel.error.textContent = subsystem.error ?? '';
}

function renderUnavailable(panel: Panel, reason: string): void {
  panel.card.dataset.state = 'unreachable';
  panel.card.dataset.health = 'unreachable';
  panel.stateBadge.dataset.value = 'unreachable';
  panel.stateBadge.textContent = 'unreachable';
  panel.healthBadge.dataset.value = 'unreachable';
  panel.healthBadge.textContent = 'unreachable';

  if (!pending.has(panel.id)) {
    setSwitch(panel, 'unknown', switchLabel(panel.title, 'unknown'));
  }

  renderParameters(panel, []);
  panel.error.textContent = reason;
}

function createParameter(parameter: Parameter): HTMLElement {
  const name = document.createElement('dt');
  name.textContent = parameter.name;
  const value = document.createElement('dd');
  value.textContent = parameter.value;
  const entry = document.createElement('div');
  entry.className = 'parameter';
  entry.append(name, value);
  return entry;
}

function renderParameters(panel: Panel, parameters: Parameter[]): void {
  panel.parameters.replaceChildren(...parameters.map(createParameter));
}

async function refreshStatus(): Promise<void> {
  if (statusInFlight) {
    return;
  }
  statusInFlight = true;

  try {
    const response = await fetch(controlPlaneURL('/api/subsystems'));
    if (!response.ok) {
      throw new Error(`status request failed with HTTP ${response.status}`);
    }
    renderStatus((await response.json()) as StatusResponse);
  } catch (error) {
    for (const panel of panels) {
      renderUnavailable(panel, 'mixer console backend is unavailable');
    }
    showMessage(`Could not load subsystem status: ${errorMessage(error)}`, 'error');
  } finally {
    statusInFlight = false;
  }
}

async function switchBroadcastedStream(
  participantIdentity: string,
  source: string,
): Promise<void> {
  clearMessage();

  try {
    const response = await fetch(controlPlaneURL('/api/subsystems/media-mixer/switch'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ participant_identity: participantIdentity }),
    });
    const body = (await response.json().catch(() => null)) as ActionResponse | null;

    if (!response.ok || body === null || body.status !== 'switched') {
      const detail = body?.subsystem?.error;
      throw new Error(
        detail
          ? `Could not switch the broadcasted ${source} stream: ${detail}`
          : `Could not switch the broadcasted ${source} stream (HTTP ${response.status})`,
      );
    }
  } catch (error) {
    showMessage(errorMessage(error), 'error');
  } finally {
    await refreshStatus();
  }
}

async function toggle(panel: Panel): Promise<void> {
  const current = panel.switchButton.dataset.state;
  if (pending.has(panel.id) || (!isActiveSwitchState(current) && current !== 'off')) {
    return;
  }

  const action = isActiveSwitchState(current) ? 'stop' : 'start';
  pending.add(panel.id);
  clearMessage();
  setSwitch(
    panel,
    'busy',
    action === 'start' ? `Starting ${panel.id}...` : `Stopping ${panel.id}...`,
  );

  try {
    const response = await fetch(controlPlaneURL(`/api/subsystems/${panel.id}/${action}`), { method: 'POST' });
    const body = (await response.json().catch(() => null)) as ActionResponse | null;
    const expected = action === 'start' ? 'started' : 'stopped';

    if (!response.ok || body === null || body.status !== expected) {
      throw new Error(formatActionError(action, response.status, body));
    }
  } catch (error) {
    showMessage(errorMessage(error), 'error');
  } finally {
    pending.delete(panel.id);
    await refreshStatus();
  }
}

function formatActionError(
  action: string,
  statusCode: number,
  body: ActionResponse | null,
): string {
  const direction = action === 'start' ? 'on' : 'off';
  const detail = body?.subsystem?.error;
  if (detail) {
    return `Could not turn ${body?.subsystem?.title ?? 'subsystem'} ${direction}: ${detail}`;
  }
  return `Could not turn subsystem ${direction} (HTTP ${statusCode})`;
}

for (const panel of panels) {
  panel.switchButton.addEventListener('click', () => {
    void toggle(panel);
  });
}

connectRoomView({
  videoSelector: '#broadcast-video',
  statusSelector: '#broadcast-status',
  tokenURL: controlPlaneURL('/token?room=broadcast'),
  connectingText: 'Connecting to the broadcast room',
  waitingText: 'Waiting for broadcast media',
  liveText: 'Broadcast is live',
  errorText: 'Broadcast error',
  playbackErrorText: 'Could not start broadcast playback',
});
broadcastAudioView = connectBroadcastAudioMonitor({
  muteSwitchSelector: '#broadcast-mute-switch',
  signalLevelSelector: '#broadcast-signal-level',
  gainSelector: '#broadcast-gain',
  statusSelector: '#broadcast-audio-status',
  tokenURL: controlPlaneURL('/token?room=broadcast-monitor'),
  muteURL: controlPlaneURL('/api/subsystems/media-mixer/broadcast-audio-mute'),
  gainURL: controlPlaneURL('/api/subsystems/media-mixer/broadcast-audio-gain'),
});
connectRoomView({
  videoSelector: '#guests-video',
  statusSelector: '#guests-status',
  tokenURL: controlPlaneURL('/token?room=guests'),
  connectingText: 'Connecting to the guests room',
  waitingText: 'Waiting for guest media',
  liveText: 'Guests are live',
  errorText: 'Guests error',
  playbackErrorText: 'Could not start guest video playback',
  onSelect: (participantIdentity) => {
    void switchBroadcastedStream(participantIdentity, 'mosaic');
  },
});
guestsView = connectCardRowView({
  cardRowSelector: '#guests-card-row',
  statusSelector: '#guests-card-row-status',
  tokenURL: controlPlaneURL('/token?room=guests-sources'),
  connectingText: 'Connecting to the guests source room',
  waitingText: 'Waiting for guest source media',
  liveText: 'Guest sources are live',
  errorText: 'Guests source error',
  playbackErrorText: 'Could not start guest source video playback',
  slotCount: 2,
  allowReselect: true,
  onSelect: (participantIdentity) => {
    guestsView?.setSelectedParticipant(participantIdentity);
    void switchBroadcastedStream(participantIdentity, 'guest');
  },
});
studioView = connectCardRowView({
  cardRowSelector: '#studio-card-row',
  statusSelector: '#studio-status',
  tokenURL: controlPlaneURL('/token?room=studio'),
  connectingText: 'Connecting to the studio room',
  waitingText: 'Waiting for studio media',
  liveText: 'Studio is live',
  errorText: 'Studio error',
  playbackErrorText: 'Could not start studio video playback',
  onSelect: (participantIdentity) => {
    void switchBroadcastedStream(participantIdentity, 'studio');
  },
});
connectCameraSources({
  listSelector: '#studio-camera-devices',
  statusSelector: '#studio-camera-status',
  tokenURL: controlPlaneURL('/token?room=studio-camera'),
});
void refreshStatus();
window.setInterval(() => {
  void refreshStatus();
}, POLL_INTERVAL_MS);
