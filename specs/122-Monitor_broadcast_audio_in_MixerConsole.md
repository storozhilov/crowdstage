In `MixerConsole` implement a broadcast audio monitoring feature.

An audio which is published to **Broadcast** LiveKit room should be played
to the audio playback device a web-browser has access to.

Broadcast audio stream should be mixed from the audio-sources published by
LiveKit participants to the **Studio** LiveKit room. The audio mix should
be done in accordance to the source audio streams properties:

- Mute/unmute,
- Solo/unsolo,
- Gain level.

On the right of the main broadcast video player on the **Broadcast** panel
place a vertical audio control unit which as for now should include:

- _Monitor_ switch/indicator - just a stub for the moment, currently always **off**;
- _Mute/Unmute_ switch/indicator, when **on** the audio is muted in broadcast
  stream, **off** by default;
- Vertical signal level indicator similar to what audio-mixers have;
- Vertical gain level slider-like control similar to what audio-mixers have.

Implement a `ci/media-mixer/run_soundcard.sh` script which idea is similar to
what `ci/media-mixer/run_camera.sh` is based on, but related to virtual
soundcard creation/drive/removal instead of a video capture device.

As for now let's `ci/media-mixer/run_soundcard.sh` to emulate playback device
only. Use this script in `MixerConsole` E2E tests as well as
`ci/media-mixer/run_audio.sh` script to emulate an audio source from the
studio.
