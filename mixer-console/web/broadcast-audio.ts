import {
  Room,
  RoomEvent,
  Track,
  type RemoteAudioTrack,
  type RemoteTrackPublication,
} from 'livekit-client';

interface TokenResponse {
  url: string;
  room: string;
  identity: string;
  token: string;
}

export interface BroadcastAudioMonitorOptions {
  monitorSwitchSelector: string;
  muteSwitchSelector: string;
  signalLevelSelector: string;
  gainSelector: string;
  statusSelector: string;
  tokenURL: string;
}

const DEFAULT_GAIN = 1;
const MIN_GAIN = 0;
const MAX_GAIN = 1;
const METER_SCALE = 4;
const METER_INTERVAL_MS = 500;

function getElement<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) {
    throw new Error(`missing element: ${selector}`);
  }
  return element;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function clampGain(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_GAIN;
  }
  return Math.min(MAX_GAIN, Math.max(MIN_GAIN, value));
}

interface AudioSource {
  track: RemoteAudioTrack;
  element: HTMLAudioElement;
  energy: number;
  duration: number;
  initialized: boolean;
}

export function connectBroadcastAudioMonitor(
  options: BroadcastAudioMonitorOptions,
): void {
  const monitorSwitch = getElement<HTMLButtonElement>(options.monitorSwitchSelector);
  const muteSwitch = getElement<HTMLButtonElement>(options.muteSwitchSelector);
  const signalLevel = getElement<HTMLElement>(options.signalLevelSelector);
  const gainSlider = getElement<HTMLInputElement>(options.gainSelector);
  const status = getElement<HTMLParagraphElement>(options.statusSelector);

  let room: Room | null = null;
  let monitorEnabled = true;
  let muted = false;
  let gain = DEFAULT_GAIN;
  let meterTimer = 0;
  let meterBusy = false;
  let connecting = false;
  let connectionFailed = false;
  let monitorFailed = false;
  let monitorQueue: Promise<void> = Promise.resolve();
  const sources = new Map<string, AudioSource>();

  gainSlider.value = String(gain);
  renderMonitor();
  renderMute();
  renderGain();
  renderOutput();

  function setStatus(state: string, text: string): void {
    status.dataset.state = state;
    status.textContent = text;
  }

  function renderMonitor(): void {
    monitorSwitch.dataset.state = monitorEnabled ? 'on' : 'off';
    monitorSwitch.setAttribute('aria-checked', String(monitorEnabled));
  }

  function renderMute(): void {
    muteSwitch.dataset.state = muted ? 'on' : 'off';
    muteSwitch.setAttribute('aria-checked', String(muted));
  }

  function renderGain(): void {
    gainSlider.value = String(gain);
    gainSlider.dataset.gain = gain.toFixed(2);
    gainSlider.setAttribute('aria-valuenow', gain.toFixed(2));
  }

  function renderOutput(): void {
    status.dataset.monitoring = String(monitorEnabled);
    status.dataset.outputMuted = String(muted);
    status.dataset.tracks = String(sources.size);
    for (const source of sources.values()) {
      source.element.muted = !monitorEnabled || muted;
      source.track.setVolume(gain);
      if (monitorEnabled && !muted) {
        void source.element.play().catch(() => undefined);
      }
    }
  }

  function setMeter(level: number): void {
    const normalized = Math.min(1, Math.max(0, level));
    signalLevel.dataset.level = normalized.toFixed(3);
    signalLevel.style.setProperty('--level', `${(normalized * 100).toFixed(1)}%`);
    signalLevel.setAttribute('aria-valuenow', normalized.toFixed(3));
  }

  async function updateMeter(): Promise<void> {
    if (meterBusy) {
      return;
    }
    meterBusy = true;
    let loudest = 0;

    try {
      for (const source of sources.values()) {
        const stats = await source.track.getReceiverStats();
        if (!stats) {
          continue;
        }
        const energy = stats.totalAudioEnergy ?? source.energy;
        const duration = stats.totalSamplesDuration ?? source.duration;
        if (!source.initialized) {
          source.initialized = true;
          source.energy = energy;
          source.duration = duration;
          continue;
        }
        const energyDelta = energy - source.energy;
        const durationDelta = duration - source.duration;
        source.energy = energy;
        source.duration = duration;
        if (energyDelta > 0 && durationDelta > 0) {
          loudest = Math.max(loudest, Math.sqrt(energyDelta / durationDelta));
        }
      }
      setMeter(loudest * METER_SCALE);
    } catch {
      // Receiver stats can be unavailable while a track is renegotiating.
    } finally {
      meterBusy = false;
    }
  }

  function startMeter(): void {
    if (meterTimer !== 0) {
      return;
    }
    void updateMeter();
    meterTimer = window.setInterval(() => {
      void updateMeter();
    }, METER_INTERVAL_MS);
  }

  function stopMeter(): void {
    if (meterTimer !== 0) {
      window.clearInterval(meterTimer);
      meterTimer = 0;
    }
    setMeter(0);
  }

  function attachRemoteAudio(track: RemoteAudioTrack, publication: RemoteTrackPublication): void {
    if (sources.has(publication.trackSid)) {
      return;
    }

    const element = document.createElement('audio');
    element.autoplay = true;
    element.hidden = true;
    document.body.append(element);
    track.attach(element);
    element.muted = !monitorEnabled || muted;
    track.setVolume(gain);
    void element.play().catch(() => undefined);

    sources.set(publication.trackSid, {
      track,
      element,
      energy: 0,
      duration: 0,
      initialized: false,
    });
    startMeter();
    renderOutput();

    if (monitorEnabled && !monitorFailed) {
      setStatus('monitoring', `Monitoring broadcast audio in ${room?.name ?? 'the broadcast room'}`);
    }
  }

  function detachRemoteAudio(publication: RemoteTrackPublication): void {
    const source = sources.get(publication.trackSid);
    if (!source) {
      return;
    }
    source.track.detach(source.element);
    source.element.remove();
    sources.delete(publication.trackSid);
    if (sources.size === 0) {
      stopMeter();
    }
    renderOutput();
  }

  function subscribeToExistingAudio(activeRoom: Room): void {
    for (const participant of activeRoom.remoteParticipants.values()) {
      for (const publication of participant.trackPublications.values()) {
        if (publication.kind !== Track.Kind.Audio) {
          continue;
        }
        const remotePublication = publication as RemoteTrackPublication;
        if (remotePublication.track) {
          if (remotePublication.track.kind === Track.Kind.Audio) {
            attachRemoteAudio(remotePublication.track as RemoteAudioTrack, remotePublication);
          }
          continue;
        }
        void remotePublication.setSubscribed(true);
      }
    }
  }

  async function closeAudio(): Promise<void> {
    stopMeter();
    for (const source of sources.values()) {
      source.track.detach(source.element);
      source.element.remove();
    }
    sources.clear();
    renderOutput();
  }

  async function connect(): Promise<void> {
    connecting = true;
    connectionFailed = false;
    monitorFailed = false;
    setStatus('connecting', 'Connecting broadcast audio monitor...');

    try {
      const response = await fetch(options.tokenURL);
      if (!response.ok) {
        throw new Error(`token request failed with status ${response.status}`);
      }
      const credentials = (await response.json()) as TokenResponse;
      if (!credentials.url || !credentials.token || !credentials.room) {
        throw new Error('token response is incomplete');
      }

      room = new Room({ adaptiveStream: false, dynacast: false });
      room.on(RoomEvent.TrackPublished, (publication) => {
        if (publication.kind === Track.Kind.Audio) {
          void publication.setSubscribed(true);
        }
      });
      room.on(RoomEvent.TrackSubscribed, (track, publication) => {
        if (track.kind === Track.Kind.Audio) {
          attachRemoteAudio(track as RemoteAudioTrack, publication);
        }
      });
      room.on(RoomEvent.TrackUnsubscribed, (_track, publication) => {
        detachRemoteAudio(publication);
      });
      room.on(RoomEvent.TrackUnpublished, (publication) => {
        detachRemoteAudio(publication);
      });
      room.on(RoomEvent.Disconnected, () => {
        const showDisconnected = !connectionFailed;
        monitorEnabled = false;
        renderMonitor();
        enqueueMonitor(async () => {
          await closeAudio();
          room = null;
          if (showDisconnected) {
            setStatus('disconnected', 'Broadcast audio monitor disconnected');
          }
        });
      });

      await room.connect(credentials.url, credentials.token, { autoSubscribe: false });
      status.dataset.identity = room.localParticipant.identity;
      subscribeToExistingAudio(room);
      renderOutput();
      await room.startAudio().catch(() => undefined);

      if (monitorEnabled) {
        setStatus('monitoring', `Monitoring broadcast audio in ${room.name}`);
      } else {
        setStatus('idle', `Broadcast audio monitor is off for ${room.name}`);
      }
    } catch (error) {
      monitorEnabled = false;
      connectionFailed = true;
      monitorFailed = true;
      renderMonitor();
      if (room) {
        room.disconnect();
        room = null;
      }
      await closeAudio();
      setStatus('error', `Broadcast audio monitor failed: ${errorMessage(error)}`);
    } finally {
      connecting = false;
    }
  }

  function enqueueMonitor(operation: () => Promise<void>): void {
    monitorQueue = monitorQueue
      .then(operation, operation)
      .catch((error: unknown) => {
        setStatus('error', `Broadcast audio monitor failed: ${errorMessage(error)}`);
      });
  }

  monitorSwitch.addEventListener('click', () => {
    monitorEnabled = !monitorEnabled;
    renderMonitor();
    renderOutput();
    if (monitorEnabled) {
      enqueueMonitor(async () => {
        if (room) {
          setStatus('monitoring', `Monitoring broadcast audio in ${room.name}`);
        } else if (!connecting) {
          await connect();
        }
      });
    } else {
      enqueueMonitor(async () => {
        if (room) {
          setStatus('idle', `Broadcast audio monitor is off for ${room.name}`);
        }
      });
    }
  });

  muteSwitch.addEventListener('click', () => {
    muted = !muted;
    renderMute();
    renderOutput();
  });

  gainSlider.addEventListener('input', () => {
    gain = clampGain(Number(gainSlider.value));
    renderGain();
    renderOutput();
  });

  enqueueMonitor(connect);
}
