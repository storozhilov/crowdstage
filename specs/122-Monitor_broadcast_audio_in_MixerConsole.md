In `MixerConsole` implement broadcast audio playback and controls.

`MediaMixer` mixes the audio-only LiveKit participants from the **Studio**
room into the **Broadcast** room according to their mute, solo, and gain
settings. The audio published to **Broadcast** is played through the host
audio playback device available to the browser. No browser microphone or
return-audio publishing is involved.

On the right of the main broadcast video player on the **Broadcast** panel
place a vertical audio control unit containing:

- _Monitor_ - disabled stub for now, always **off**;
- _Mute/Unmute_ - controls the remote **Broadcast** stream, **off** by default;
- vertical signal level indicator for the remote **Broadcast** audio;
- vertical gain slider for the remote **Broadcast** audio.

Local playback always plays the remote **Broadcast** stream unchanged; Mute and
Gain do not mute or attenuate local playback.

`MediaMixer` exposes the master broadcast audio controls through REST and
reports their state in `GET /health`. `MixerConsole` accesses them through
`ControlPlane`.

Implement `ci/media-mixer/run_soundcard.sh`, based on the
`ci/media-mixer/run_camera.sh` lifecycle, to create, drive, and remove a virtual
playback soundcard. Use it in `MixerConsole` E2E tests together with
`ci/media-mixer/run_audio.sh`, which emulates a studio audio source.
