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
  muteSwitchSelector: string;
  signalLevelSelector: string;
  gainSelector: string;
  statusSelector: string;
  tokenURL: string;
  muteURL: string;
  gainURL: string;
}

export interface BroadcastAudioMonitorHandle {
  setRemoteControls(muted: boolean, gain: number): void;
}

const DEFAULT_GAIN = 1;
const MIN_GAIN = 0;
const MAX_GAIN = 10;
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
): BroadcastAudioMonitorHandle {
  const muteSwitch = getElement<HTMLButtonElement>(options.muteSwitchSelector);
  const signalLevel = getElement<HTMLElement>(options.signalLevelSelector);
  const gainSlider = getElement<HTMLInputElement>(options.gainSelector);
  const status = getElement<HTMLParagraphElement>(options.statusSelector);

  let room: Room | null = null;
  let muted = false;
  let gain = DEFAULT_GAIN;
  let meterTimer = 0;
  let meterBusy = false;
  let connectionFailed = false;
  let mutePending = false;
  let gainPending = false;
  let gainTimer = 0;
  let gainRequestID = 0;
  let appliedGain = DEFAULT_GAIN;
  const sources = new Map<string, AudioSource>();

  gainSlider.value = String(gain);
  renderMute();
  renderGain();
  renderOutput();

  function setStatus(state: string, text: string): void {
    status.dataset.state = state;
    status.textContent = text;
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
    status.dataset.outputMuted = String(muted);
    status.dataset.remoteGain = gain.toFixed(2);
    status.dataset.tracks = String(sources.size);
    for (const source of sources.values()) {
      source.element.muted = false;
      source.track.setVolume(1);
      void source.element.play().catch(() => undefined);
    }
    if (muted) {
      setMeter(0);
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
    if (muted) {
      for (const source of sources.values()) {
        source.initialized = false;
      }
      setMeter(0);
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
    element.muted = false;
    track.setVolume(1);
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

    if (!connectionFailed) {
      setStatus('live', `Broadcast audio is playing from ${room?.name ?? 'the broadcast room'}`);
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

  function closeAudio(): void {
    stopMeter();
    for (const source of sources.values()) {
      source.track.detach(source.element);
      source.element.remove();
    }
    sources.clear();
    renderOutput();
  }

  async function postAudioControl(url: string, body: Record<string, unknown>): Promise<void> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as
        | { error?: string }
        | null;
      throw new Error(payload?.error ?? `audio control request failed with HTTP ${response.status}`);
    }
  }

  async function connect(): Promise<void> {
    connectionFailed = false;
    setStatus('connecting', 'Connecting broadcast audio...');

    try {
      const response = await fetch(options.tokenURL);
      if (!response.ok) {
        throw new Error(`token request failed with status ${response.status}`);
      }
      const credentials = (await response.json()) as TokenResponse;
      if (!credentials.url || !credentials.token || !credentials.room) {
        throw new Error('token response is incomplete');
      }

      const activeRoom = new Room({ adaptiveStream: false, dynacast: false });
      room = activeRoom;
      activeRoom.on(RoomEvent.TrackPublished, (publication) => {
        if (publication.kind === Track.Kind.Audio) {
          void publication.setSubscribed(true);
        }
      });
      activeRoom.on(RoomEvent.TrackSubscribed, (track, publication) => {
        if (track.kind === Track.Kind.Audio) {
          attachRemoteAudio(track as RemoteAudioTrack, publication);
        }
      });
      activeRoom.on(RoomEvent.TrackUnsubscribed, (_track, publication) => {
        detachRemoteAudio(publication);
      });
      activeRoom.on(RoomEvent.TrackUnpublished, (publication) => {
        detachRemoteAudio(publication);
      });
      activeRoom.on(RoomEvent.Disconnected, () => {
        const showDisconnected = !connectionFailed;
        closeAudio();
        if (room === activeRoom) {
          room = null;
        }
        if (showDisconnected) {
          setStatus('disconnected', 'Broadcast audio disconnected');
        }
      });

      await activeRoom.connect(credentials.url, credentials.token, { autoSubscribe: false });
      status.dataset.identity = activeRoom.localParticipant.identity;
      subscribeToExistingAudio(activeRoom);
      renderOutput();
      await activeRoom.startAudio().catch(() => undefined);

      if (sources.size > 0) {
        setStatus('live', `Broadcast audio is playing from ${activeRoom.name}`);
      } else {
        setStatus('waiting', `Waiting for broadcast audio in ${activeRoom.name}`);
      }
    } catch (error) {
      connectionFailed = true;
      if (room) {
        room.disconnect();
        room = null;
      }
      closeAudio();
      setStatus('error', `Broadcast audio failed: ${errorMessage(error)}`);
    }
  }

  muteSwitch.addEventListener('click', () => {
    if (mutePending) {
      return;
    }
    const next = !muted;
    muted = next;
    mutePending = true;
    muteSwitch.disabled = true;
    renderMute();
    renderOutput();

    void postAudioControl(options.muteURL, { muted: next })
      .catch((error: unknown) => {
        muted = !next;
        renderMute();
        renderOutput();
        setStatus('error', `Broadcast audio mute failed: ${errorMessage(error)}`);
      })
      .finally(() => {
        mutePending = false;
        muteSwitch.disabled = false;
      });
  });

  gainSlider.addEventListener('input', () => {
    gain = clampGain(Number(gainSlider.value));
    renderGain();
    renderOutput();
    if (gainTimer !== 0) {
      window.clearTimeout(gainTimer);
    }
    gainTimer = window.setTimeout(() => {
      gainTimer = 0;
      gainPending = true;
      const requestID = ++gainRequestID;
      const requestedGain = gain;
      void postAudioControl(options.gainURL, { gain: requestedGain })
        .then(() => {
          if (requestID === gainRequestID) {
            appliedGain = requestedGain;
          }
        })
        .catch((error: unknown) => {
          if (requestID !== gainRequestID) {
            return;
          }
          gain = appliedGain;
          renderGain();
          renderOutput();
          setStatus('error', `Broadcast audio gain failed: ${errorMessage(error)}`);
        })
        .finally(() => {
          if (requestID === gainRequestID) {
            gainPending = false;
          }
        });
    }, 150);
  });

  void connect();

  return {
    setRemoteControls(remoteMuted: boolean, remoteGain: number): void {
      if (mutePending || gainPending || gainTimer !== 0) {
        return;
      }
      muted = remoteMuted;
      gain = clampGain(remoteGain);
      appliedGain = gain;
      renderMute();
      renderGain();
      renderOutput();
    },
  };
}
