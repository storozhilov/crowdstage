# Development stand harness

This directory contains a small Bash-based harness for managing the local
development stand with Docker Compose, plus the tooling that builds the Go
application, the MosaicComposer, the ControlPlane, and the BusMonitor and
MixerConsole web applications inside containers. The stand runs a LiveKit
server; MosaicComposer, MediaMixer, ControlPlane, two BusMonitor instances, and
MixerConsole are deployed separately with the scripts in `ci/mosaic/`,
`ci/media-mixer/`, `ci/control-plane/`, `ci/bus-monitor/`, and
`ci/mixer-console/`. PostgreSQL, Redis, and other client applications will be
added in later steps.

## Requirements

- Linux (the script is written for Ubuntu 22.04/24.04) or another environment
  with a compatible Bash 4+.
- Docker Engine with the Docker Compose V2 plugin (`docker compose`).
- A running Docker daemon that the current user can access.
- No `sudo` is invoked automatically by the harness.

Check the installation with:

```bash
docker --version
docker compose version
docker info
```

If the daemon is not accessible, start Docker and make sure your user is
allowed to use it. On Linux this usually means membership in the `docker`
group followed by a new login session.

## Building the applications

Go and Node.js are not installed on the host. The application, MosaicComposer,
and MediaMixer source live in `app/`, `mosaic/`, and `media-mixer/`, shared Go
code lives in `shared/`, and the ControlPlane, BusMonitor, and MixerConsole
source live in `control-plane/`, `bus-monitor/`, and `mixer-console/`. The build
runs in a local builder image
based on the pinned `golang:1.26.10-trixie` image, with Node.js copied from the
pinned `node:22.22.0-trixie-slim` image.

```bash
./ci/build.sh
```

The script builds the builder image when needed and writes the application,
MosaicComposer, and MediaMixer binaries to `build/crowdstage`,
`build/mosaic-composer`, and `build/media-mixer`. It also installs the
BusMonitor, MixerConsole, and ControlPlane npm dependencies, runs ESLint and
TypeScript static analysis, and writes the web bundles to `bus-monitor/dist`
and `mixer-console/dist`. ControlPlane has no bundle; the build checks its
source. It works from any directory.

The builder image is created by `ci/ensure_builder.sh`. It is tagged for the
current host user and group, and containers run as that non-root user by
default, so files written through bind mounts stay owned by the developer. The
image is reused when it already exists; pass `-f` or `--force` to rebuild it
unconditionally, which is required after changing `ci/builder/Dockerfile`. The
script prints the resulting image tag to stdout.

The builder image also contains `ffmpeg` for decoding received test video, the
GStreamer development packages and tools needed to build MosaicComposer, and
Node.js, npm, and the Playwright Chromium and Firefox browsers for building and
testing BusMonitor, MixerConsole, and ControlPlane. MosaicComposer is built with cgo enabled; the
CrowdStage application is built with cgo disabled. No media tools, runtimes, or browser
are required on the host.

Guest media tests run in a separate end-to-end image created by
`ci/e2e/ensure_image.sh`. It is based on the same pinned `livekit/gstreamer`
runtime image as MosaicComposer and adds the Go toolchain, build dependencies,
and `ffmpeg`. It also runs as the current host user and group and is reused when
it already exists; pass `-f` or `--force` to rebuild it after changing its
Dockerfile. The test script mounts the source tree and starts the guest
GStreamer pipeline directly in this container, so it does not need access to the
host Docker socket.

Go module and build caches are persisted between builds in `.cache/go-mod` and
`.cache/go-build`. Guest tests use a separate `.cache/go-build-e2e` cache
because they compile against the runtime image's GStreamer libraries. The npm
cache is kept in `.cache/npm`. These directories are ignored by Git and can be
deleted at any time to force a clean build.

CI runs the same `./ci/build.sh`, `./ci/run_tests.sh`,
`./ci/control-plane/test.sh`, `./ci/bus-monitor/*/test.sh`, and
`./ci/mixer-console/test.sh` scripts from
`.github/workflows/ci.yml`.

## Running tests

The Go tests can be run on their own inside the project test containers:

```bash
./ci/run_tests.sh
```

Any arguments are passed to `go test` inside those containers:

```bash
./ci/run_tests.sh -run TestGreeting -v
./ci/run_tests.sh -count=1
```

The script uses the same builder image and Go caches as `./ci/build.sh`. It
runs tests for the `app`, `shared`, `mosaic`, and `media-mixer` modules,
including the MosaicComposer health and static-background end-to-end tests after
MosaicComposer has been deployed and the MediaMixer forwarding test after
MediaMixer has been deployed. It reads `MOSAIC_URL` from `ci/.env` and passes
the guest, studio, and media mixer room names to the test container; set
`MOSAIC_URL` to override the endpoint. The background test uses the builder's
`ffprobe` and `ffmpeg` to verify the received VP8 track and its static decoded
frames.

The guest overlay test runs in the separate end-to-end image because it
needs the `livekitwebrtcsink` GStreamer plugin to publish a test video. It joins
and leaves the guest room several times and verifies that the guest
appears in and disappears from the composed studio video. The multi-guest
test varies the active guest count from zero to four. The guest
pipeline runs directly inside that container; MosaicComposer itself stays on the
development stand. The MediaMixer forwarding test also runs in the end-to-end
image, publishes studio videos with `ci/media-mixer/run_studio.sh`, joins the
broadcast room, and verifies the static fallback, forwarding of the oldest
studio video, switching to the next one when it is unpublished, and the return
to the static fallback when no studio video remains. The MediaMixer audio test
runs in the same image, publishes studio audio with
`ci/media-mixer/run_audio.sh`, and verifies the mixed broadcast audio while
changing mute, solo, and gain.

```bash
./ci/dev.sh up --wait
./ci/mosaic/deploy.sh
./ci/run_tests.sh
```

### ControlPlane tests

ControlPlane has Node unit tests for its HTTP server, token issuing, subsystem
proxying, and CORS handling. They run inside the builder image and do not need a
deployed stand:

```bash
./ci/control-plane/test.sh
```

### BusMonitor tests

BusMonitor has Node unit tests for its static HTTP server and browser end-to-end
tests driven by Playwright. Both run inside the builder image, and the browser
test uses Docker host networking so it can reach BusMonitor, ControlPlane, the
media sources, and LiveKit on the development stand.

```bash
./ci/bus-monitor/mosaic/test.sh
./ci/bus-monitor/broadcast/test.sh
```

Each test run stops its media source, loads the corresponding BusMonitor, and
verifies that the page stays connected and waits for media while the source is
idle. It then starts the source, verifies that the video appears and playback
advances, and stops the source again. The mosaic instance uses MosaicComposer
as its source; the broadcast instance uses MediaMixer.

### MixerConsole tests

MixerConsole has Node unit tests for its static HTTP server and browser
end-to-end tests driven by Playwright. Both run inside the builder image, and
the browser tests use Docker host networking so they can reach MixerConsole,
ControlPlane, and the controlled subsystems on the development stand.

```bash
./ci/mixer-console/test.sh
```

The end-to-end tests stop MediaMixer and MosaicComposer, load MixerConsole, and
verify that both sub-panels report off while their subsystems are idle. They
then start each subsystem through its own switch, verify the running state and
monitoring parameters, and switch each subsystem off again. They also verify
that the Control stripe expands and collapses, that the panels follow the
three-by-three layout, that the Guests panel plays the MosaicComposer output,
and that the Broadcast panel plays the MediaMixer output while the corresponding
subsystem is running. A dedicated audio project verifies Broadcast audio: it
subscribes to the broadcast audio track and plays it automatically, the meter
follows the studio mix, Mute mutes the remote broadcast stream while local
playback remains active, Gain changes the remote broadcast level, and the
Monitor switch remains a disabled stub that is always off. They also verify that the Guests carousel fills its
two-card row, navigates through more than two streams without wrapping, and
temporarily broadcasts the selected guest stream before restoring the studio
broadcast. Clicking the composed mosaic video also temporarily broadcasts the
MosaicComposer output. A focused Firefox project verifies that the Guests carousel remains
visible below the mosaic video when the navigation arrows are hidden. They
verify that
the Studio panel fills its three-card row, navigates through more than three
streams without wrapping, compacts the remaining cards when streams disappear,
and switches the broadcasted stream by clicking a studio card. They also add a
browser camera source to the studio room, verify that its video plays in the
Studio panel, and remove it again. The test script starts four
`ci/media-mixer/run_studio.sh` publishers, one `ci/media-mixer/run_audio.sh`
studio audio source, and three `ci/mosaic/run_guest.sh` publishers on the host
so the Studio panel and Guests carousel have enough live sources for their card
rows, navigation, and stream switching during the run. It starts two
`ci/media-mixer/run_camera.sh` instances
that create virtual cameras and stream test patterns through them, and starts
`ci/media-mixer/run_soundcard.sh` to provide a virtual host playback soundcard
for audio monitor testing when the ALSA loopback module is available; the audio
project routes Chromium's output to that card in this case. It pulls the pinned
publisher image when it is not already available locally. Virtual cameras
require the `v4l2loopback` kernel module on the Docker host. `run_camera.sh` is
container-aware and runs itself in a privileged container with the host
`/lib/modules` and `/dev` mounted. The soundcard script uses the `snd-aloop`
kernel module in the same container-aware way.

### Shell helper tests

The shared helpers and the MosaicComposer REST, MediaMixer REST, and guest
scripts have small Docker-independent test harnesses:

```bash
./ci/test_lib.sh
./ci/mosaic/test_rest.sh
./ci/mosaic/test_run_guest.sh
./ci/media-mixer/test_run_studio.sh
./ci/media-mixer/test_run_audio.sh
./ci/media-mixer/test_run_soundcard.sh
./ci/media-mixer/test_run_camera.sh
```

### MediaMixer studio publisher

`ci/media-mixer/run_studio.sh` publishes test video and audio into the MediaMixer
source room (`MEDIA_MIXER_SOURCE_ROOM`, default `studio`). This is a
separate room from `MOSAIC_TARGET_ROOM`, where MosaicComposer publishes its
composed output. The script is used by the MediaMixer forwarding end-to-end
test and can also be run manually. It stays connected until interrupted with Ctrl+C, or stops after
the optional timeout in seconds:

```bash
./ci/media-mixer/run_studio.sh
./ci/media-mixer/run_studio.sh --name 'Studio camera'
./ci/media-mixer/run_studio.sh 10
```

The script publishes a video participant and an audio participant whose
identities default to `studio-<pid>-video` and `studio-<pid>-audio`. Their
display names default to the same identities; `-n|--name` overrides the base
display name. Each run picks a random `videotestsrc` pattern so concurrent
studio publishers look different.

It reads `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and
`MEDIA_MIXER_SOURCE_ROOM` from `ci/.env`. `MEDIA_MIXER_STUDIO_IDENTITY`,
`MEDIA_MIXER_STUDIO_PATTERN`, and `MEDIA_MIXER_STUDIO_IMAGE` override the base
identity, video test pattern, and runtime image when needed. Set
`MEDIA_MIXER_STUDIO_PATTERN` to force a specific `videotestsrc` pattern; the
same supported patterns as `ci/mosaic/run_guest.sh` are accepted, and invalid
patterns are rejected before the stream starts. The runtime image defaults to
the pinned `livekit/gstreamer:1.26.11-prod-rs`.

### MediaMixer audio publisher

`ci/media-mixer/run_audio.sh` publishes a looped test audio stream into the
MediaMixer source room (`MEDIA_MIXER_SOURCE_ROOM`, default `studio`). It is used
by the MediaMixer audio end-to-end test and can also be run manually. It stays
connected until interrupted with Ctrl+C, or stops after the optional timeout in
seconds:

```bash
./ci/media-mixer/run_audio.sh
./ci/media-mixer/run_audio.sh --name 'Studio microphone'
./ci/media-mixer/run_audio.sh 10
```

The participant identity defaults to `audio-<pid>` and its display name defaults
to the identity. Each run picks a random supported `audiotestsrc` wave and
frequency so concurrent publishers are easy to tell apart.

It reads `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, and
`MEDIA_MIXER_SOURCE_ROOM` from `ci/.env`. `MEDIA_MIXER_AUDIO_IDENTITY`,
`MEDIA_MIXER_AUDIO_WAVE`, `MEDIA_MIXER_AUDIO_FREQUENCY`,
`MEDIA_MIXER_AUDIO_VOLUME`, and `MEDIA_MIXER_AUDIO_IMAGE` override the identity,
wave, frequency, signal volume, and runtime image. Supported waves are `sine`,
`square`, `saw`, `triangle`, `white-noise`, `pink-noise`, `sine-table`, `ticks`,
`gaussian-noise`, `red-noise`, `blue-noise`, and `violet-noise`. Invalid waves,
frequencies, and volumes are rejected before the stream starts.

### Virtual soundcard

`ci/media-mixer/run_soundcard.sh` creates an ALSA loopback playback soundcard
with `snd-aloop`, writes a test tone into it, and removes the card when the
stream stops. It stays active until interrupted with Ctrl+C or until the
optional timeout expires:

```bash
./ci/media-mixer/run_soundcard.sh
./ci/media-mixer/run_soundcard.sh --wave sine --frequency 660
./ci/media-mixer/run_soundcard.sh --wave triangle 30
```

The card defaults to index `16` and id `CrowdStageSound`. The script prints the
playback and loopback capture device names so tests can verify what was played.
`MEDIA_MIXER_SOUNDCARD_WAVE`,
`MEDIA_MIXER_SOUNDCARD_FREQUENCY`, `MEDIA_MIXER_SOUNDCARD_VOLUME`,
`MEDIA_MIXER_SOUNDCARD_CARD_INDEX`, `MEDIA_MIXER_SOUNDCARD_ID`, and
`MEDIA_MIXER_SOUNDCARD_STATE_DIR` override the defaults. On the host the script
re-executes itself in a privileged container with `/lib/modules` and `/dev`
mounted. It requires the `snd-aloop` kernel module.

### Virtual camera

`ci/media-mixer/run_camera.sh` creates a virtual camera with `v4l2loopback`,
streams a `videotestsrc` pattern through it, and removes the camera when the
stream stops. It stays active until interrupted with Ctrl+C or until the
optional timeout expires:

```bash
./ci/media-mixer/run_camera.sh --pattern smpte75
./ci/media-mixer/run_camera.sh --pattern ball 30
```

When run on the host, the script re-executes itself in a privileged container
because it needs root privileges. Inside a container it runs directly as root.
It needs the `v4l2loopback` kernel module installed on the host and uses the
builder image for the privileged container.

Several instances can run in parallel. The first instance creates a pool of
camera slots, and each run claims a free slot. Slots without an active producer
are hidden from browsers by `exclusive_caps`. Inactive slots are kept while
other runs are active, and the module is unloaded when the last run exits.
Parallel runs must use the same pool size, first video number, label prefix, and
state directory; the configuration is recorded in the shared state directory.

The pattern defaults to `MEDIA_MIXER_CAMERA_PATTERN` or a random moving pattern.
`MEDIA_MIXER_CAMERA_FIRST_VIDEO_NR` selects the first `/dev/videoN` number,
`MEDIA_MIXER_CAMERA_LABEL_PREFIX` changes the browser-visible name, and
`MEDIA_MIXER_CAMERA_POOL_SIZE` sets the maximum number of parallel cameras
(default 8, maximum 8). `MEDIA_MIXER_CAMERA_STATE_DIR` overrides the shared
coordination directory.

### Authenticated LiveKit connection test

The test `TestLiveKitAuthenticatedConnection` joins a LiveKit room using the
credentials from `ci/.env`, which verifies that a client can authenticate
against the running development stand.

Start the stand, deploy MosaicComposer, and run the tests with:

```bash
./ci/dev.sh up --wait
./ci/mosaic/deploy.sh
./ci/run_tests.sh
```

The script reads `ci/.env` for the API credentials, connects to the stand at
`LIVEKIT_URL` by default, and runs the tests in the builder container with
Docker host networking. CI runs the same commands after starting the stand and
deploying MosaicComposer.

## MosaicComposer

`MosaicComposer` is a Go backend component in `mosaic/`. On startup it joins
the guest source room (`MOSAIC_SOURCE_ROOM`, default `guests`)
on the development stand without auto-subscribing to guest media. The media
pipeline is idle until it is started through the REST API. When started, a
GStreamer pipeline publishes a static 1280x720 VP8 background at 30 frames per
second to the target room (`MOSAIC_TARGET_ROOM`, default `mosaic`)
through `livekitwebrtcsink`. Each guest video
publication gets its own `livekitwebrtcsrc`, configured to subscribe to that
guest's producer, and a tile in a centered grid that stretches across the
screen with spacing between cells and the screen borders. The grid defaults to
4x3 (twelve tiles); `POST /start` accepts a JSON body with `columns` and `rows`
to configure a different grid. Additional guests wait until a tile is
freed by someone leaving. When guests are waiting, the oldest visible tile
is rotated every `rotation_timeout_seconds` (default 10). Adding or removing a
guest only changes that guest's source and tile. It serves three
REST endpoints:

- `POST /start` starts the GStreamer media pipeline and publishes the static
  background. The optional JSON body accepts positive `columns` and `rows`
  values, defaulting to `4` and `3`, and an optional positive
  `rotation_timeout_seconds` value, defaulting to `10`. The grid must fit the
  1280x720 canvas and may contain at most 100 tiles. When guests are
  waiting, one oldest tile is replaced per timeout interval and the replaced
  guest moves to the back of the waiting queue. Calling it again is a
  no-op.
- `POST /stop` tears down the GStreamer pipeline and unpublishes the background.
  Calling it again is a no-op.
- `GET /health` returns subsystem health as JSON. The response includes the
  LiveKit URL, guests source room, mosaic target room, participant identity,
  current connection state, the mosaic state (`idle` or `running`), and the
  current guest count. While the mosaic is running, the response also includes
  the active grid `columns` and `rows` and the `rotation_timeout_seconds`
  value. The endpoint
  returns HTTP 200 when the source room connection is established and HTTP
  503 when it is degraded.

The component is managed with three scripts:

```bash
./ci/mosaic/ensure_image.sh      # build the Docker image if it does not exist
./ci/mosaic/ensure_image.sh -f   # rebuild the image unconditionally
./ci/mosaic/deploy.sh            # start the LiveKit stand if needed, then deploy
./ci/mosaic/uninstall.sh         # remove MosaicComposer from the stand
```

The REST endpoints have matching helpers. `start.sh` accepts an optional grid
as `COLUMNSxROWS`; the separator may be `x`, `X`, or `:`. It also accepts
`--rotation-timeout SECONDS`:

```bash
./ci/mosaic/start.sh                           # start with the default 4x3 grid
./ci/mosaic/start.sh 5x2                       # start with a 5x2 grid
./ci/mosaic/start.sh 5:2                       # same, with a colon separator
./ci/mosaic/start.sh --rotation-timeout 5      # rotate tiles every 5 seconds
./ci/mosaic/start.sh 5x2 --rotation-timeout 5  # combine a grid and timeout
./ci/mosaic/get_health.sh                      # print health while running
./ci/mosaic/stop.sh                            # stop the pipeline
```

By default the endpoints are available at `MOSAIC_URL`
(`http://127.0.0.1:7980`), and the component connects to LiveKit from inside
the Compose network at `ws://livekit:7880`. The scripts use the same fixed
Compose project and `ci/.env` file as `dev.sh`.

The runtime image is based on the pinned `livekit/gstreamer:1.26.11-prod-rs`
image, which provides `livekitwebrtcsrc`, `livekitwebrtcsink`, and the VP8
encoder. It also contains a locally built `gst-plugin-webrtc` 0.14.5 with a
one-line signaller fix that lets `livekitwebrtcsrc` subscribe to a specific
producer with `signaller::producer-peer-id`. The patch and build image
definition are under `ci/mosaic/gst-plugin/`; the image downloads the pinned
0.14.5 crate, verifies its SHA-256, applies the patch, and builds the plugin.
The fix removes an early `return` from `on_participant` in
`src/livekit_signaller/imp.rs`. The image runs as the host user and group, just
like the builder image, so no media tools are required on the host.

```bash
curl -X POST http://127.0.0.1:7980/start
curl -X POST -H 'Content-Type: application/json' \
  -d '{"columns":4,"rows":3,"rotation_timeout_seconds":5}' http://127.0.0.1:7980/start
curl -X POST http://127.0.0.1:7980/stop
curl http://127.0.0.1:7980/health
```

Example health response:

```json
{
  "status": "ok",
  "subsystems": {
    "livekit": {
      "status": "ok",
      "connected": true,
      "url": "ws://livekit:7880",
      "room": "guests",
      "target_room": "mosaic",
      "identity": "mosaic-composer",
      "connection_state": "connected"
    },
    "mosaic": {
      "state": "running",
      "guests": 3,
      "rotation_timeout_seconds": 5,
      "grid": {
        "columns": 4,
        "rows": 3
      }
    }
  }
}
```

The end-user tests are `TestHealthEndpointEndToEnd` in `mosaic/e2e_test.go`,
`TestMosaicComposerPublishesStaticBackground` in
`mosaic/background_e2e_test.go`, and
`TestMosaicComposerShowsGuestOverlayAcrossJoinDisconnectCycles`,
`TestMosaicComposerShowsGuestGridAcrossRandomJoinLeave`, and
`TestMosaicComposerRotatesGuestsThroughSmallGrid` in
`mosaic/guest_e2e_test.go`. The first calls the deployed health endpoint
and verifies the JSON response. The second starts the pipeline through the REST
API, joins the mosaic target room, receives the composer video track, verifies with
`ffprobe` that it is a 1280x720 VP8 stream, and decodes the frames with `ffmpeg`
to check that the picture is static. It then stops the pipeline and verifies
that the composer video track is no longer published to the target room. The
guest tests publish video, check the guest grid, and disconnect
guests again. One test runs three isolated join/disconnect cycles; the
other joins several guests and performs a deterministic random sequence of
joins and leaves while verifying that the number of visible tiles matches the
number of connected guests. A rotation test fills a 2x2 grid with five
guests, verifies that the fifth guest waits, and confirms that a
visible tile changes while four tiles remain. The health test also verifies that
the mosaic state changes from `idle` to `running`, that the guest count is
reported, and that a custom grid and rotation timeout are reported while running
and omitted while idle. The health and background tests run in the builder
container; the guest tests run in the dedicated end-to-end image.
CI deploys MosaicComposer after starting the stand, runs the tests, and
uninstalls the component during cleanup.

## MediaMixer

`MediaMixer` is a Go backend component in `media-mixer/`. On startup it joins
the studio source room (`MEDIA_MIXER_SOURCE_ROOM`, default `studio`)
without auto-subscribing to media and tracks published video streams like
MosaicComposer does. Guest streams can be selected from the guest source room
(`MEDIA_MIXER_GUEST_ROOM`, default `guests`); they are looked up on demand and
are not subscribed persistently. The composed mosaic stream can be selected
from the mosaic room (`MEDIA_MIXER_MOSAIC_ROOM`, defaulting to
`MOSAIC_TARGET_ROOM`) in the same way. The guest source room is separate from
the mosaic target room so the
composed output is not mixed up with guest source media. When its pipeline
is started, it publishes one long-running broadcast pipeline to the target room
(`MEDIA_MIXER_TARGET_ROOM`) through `livekitwebrtcsink`. The pipeline composites
the selected published studio video over a static 1280x720 background and
encodes the result as VP8. The oldest published studio video is selected by
default. The stream can be changed with `POST /switch`, which accepts a JSON
body with the participant identity to broadcast. Switching attaches a different
`livekitwebrtcsrc` source to the running pipeline instead of recreating it, so
the broadcast track keeps playing without interruption. While a replacement
source is being attached, or when the broadcasted video ends, the last broadcast
frame stays on screen instead of falling back to the static background, so
switching sources does not flicker. When the broadcasted video is unpublished or
its participant disconnects, MediaMixer automatically switches to another active
studio video, or to the oldest one when the selection is gone. When no studio
video is published, it keeps streaming the static 1280x720 VP8 picture.
Participants in the studio room that publish audio and no video are tracked as
audio sources. New audio sources are unmuted and mixed into one 48 kHz stereo
Opus track, which the broadcast participant publishes together with its video
track. When no audio source is published, the broadcast keeps a silent stereo
track. The tracked audio sources can be muted, soloed, and gain-adjusted through
the REST API. A soloed source overrides its own mute flag, and non-soloed sources
are muted while at least one source is soloed.

It serves the following REST endpoints:

- `POST /start` starts the static picture pipeline and studio video
  forwarding. The optional JSON body accepts a positive
  `guest_broadcast_seconds` value, defaulting to `10`, which controls how long a
  selected guest stream stays on the broadcast output. Calling it again while
  running updates that duration and reschedules an active guest broadcast; it
  is otherwise a no-op. It retries pipeline creation when the mixer is marked
  running without a pipeline after a failed start.
- `POST /stop` tears down the pipeline and unpublishes the broadcast video.
  Calling it again is a no-op. The selected studio participant is preserved, so
  the same source is restored on the next `POST /start` if it is still
  publishing.
- `POST /switch` changes the broadcasted video. The request body is
  `{"participant_identity":"..."}`. A studio participant identity switches the
  broadcasted studio video. The participant must currently publish a video
  stream to the studio source room. A guest identity from
  `MEDIA_MIXER_GUEST_ROOM` switches the broadcast to that guest temporarily for
  `guest_broadcast_seconds` and then restores the studio selection. An identity
  from `MEDIA_MIXER_MOSAIC_ROOM`, such as the MosaicComposer output, is treated
  the same way. A studio participant takes precedence when the same identity
  exists in multiple rooms. Selecting the same guest or mosaic again does not
  restart its timeout. If no configured room has a matching video, the endpoint
  returns HTTP 409. The studio
  selection is kept while that participant is publishing, and the attached
  source is replaced if that participant republishes under a new track. A
  replacement source is attached before the current one is detached; if
  attaching it fails, the current broadcast keeps playing and the endpoint
  returns an error. MediaMixer falls back to another active studio video if the
  studio selection disappears. Selecting a source while the pipeline is stopped
  is allowed and takes effect on the next `POST /start`.
- `POST /audio/{participant_identity}/mute` sets the audio source mute flag.
  The request body is `{"muted":true}` or `{"muted":false}`.
- `POST /audio/{participant_identity}/solo` sets the audio source solo flag.
  The request body is `{"solo":true}` or `{"solo":false}`.
- `POST /audio/{participant_identity}/gain` sets the audio source gain. The
  request body is `{"gain":1.0}`; the accepted range is 0 to 10. A gain of
  `1.0` leaves the source at its original level.
- `POST /broadcast/audio/mute` mutes or unmutes the mixed broadcast audio
  stream. The request body is `{"muted":true}` or `{"muted":false}`.
- `POST /broadcast/audio/gain` sets the mixed broadcast audio stream gain. The
  request body is `{"gain":1.0}`; the accepted range is 0 to 10.
- `GET /health` returns subsystem health as JSON. The response includes the
  LiveKit URL, studio source room, broadcast target room, participant identity,
  and current connection state. The mixer state is `idle`, `running`, or
  `failed`. The `inputs` count reports the actual number of published video
  streams in the source room, and `outputs` reports the single broadcast room.
  The `broadcasted_participant_identity` field reports whose video is currently
  broadcasted by the running pipeline (empty while idle, while the static
  picture is streamed, or after the pipeline fails), and
  `publishing_participant_identities` lists the participants publishing video to
  the studio room. `guest_broadcast_seconds` reports the configured guest
  broadcast duration. `audio_sources` lists every detected studio audio source
  with its `participant_identity`, `muted`, `solo`, `gain`, and `signal_level`
  fields. `signal_level` is a normalized 0 to 1 RMS level measured from the
  source audio before the mixer, so it reflects the incoming signal rather than
  the mute, solo, or gain settings. `broadcast_audio_muted` and
  `broadcast_audio_gain` report the master controls on the mixed broadcast audio
  stream. The audio mutation endpoints return HTTP 404 for an unknown audio
  source and HTTP 400 for an invalid request body or gain value.

The component is managed with the same style of scripts as MosaicComposer:

```bash
./ci/media-mixer/ensure_image.sh      # build the Docker image if it does not exist
./ci/media-mixer/ensure_image.sh -f   # rebuild the image unconditionally
./ci/media-mixer/deploy.sh            # start the LiveKit stand if needed, then deploy
./ci/media-mixer/start.sh             # POST /start
./ci/media-mixer/start.sh --guest-broadcast-seconds 5  # POST /start with a guest duration
./ci/media-mixer/switch_source.sh IDENTITY  # POST /switch
./ci/media-mixer/get_health.sh        # print health while running
./ci/media-mixer/stop.sh              # POST /stop
./ci/media-mixer/uninstall.sh         # remove MediaMixer from the stand
```

By default the endpoints are available at `MEDIA_MIXER_URL`
(`http://127.0.0.1:7981`), and the component publishes to LiveKit from inside
the Compose network. MediaMixer and MosaicComposer share the common HTTP
handler, configuration, and GStreamer LiveKit source and sink helpers from the
`shared/` Go module.

The end-to-end test `TestMediaMixerForwardsOldestStudioVideo` starts the
pipeline and publishes two studio videos through
`ci/media-mixer/run_studio.sh`. It joins the broadcast room and verifies with
`ffprobe` and `ffmpeg` that the static fallback is streamed before any studio
video exists and that the oldest video is forwarded while the second publisher
stays connected. It then switches to the second participant through
`POST /switch`, verifies the new video, and confirms that the broadcast track
was not republished and that the health response reports the broadcasted and
publishing identities. It then stops and restarts the pipeline and verifies
that the selected source is still broadcasted. After the selected publisher
stops, it verifies that the remaining active video is broadcasted automatically
without interrupting the track. After the last studio video disappears, it
verifies that the static fallback returns, that the health input count follows
the published streams, and that `POST /stop` unpublishes the broadcast track.
`TestMediaMixerDoesNotShowTheBackgroundWhileSwitching` captures the broadcast
frames during a manual source switch and during an automatic fallback and checks
that the static background is never shown between the two sources.
`TestMediaMixerForwardsStudioAudioMix` publishes two sine sources through
`ci/media-mixer/run_audio.sh`, joins the broadcast audio track, and verifies
with `ffmpeg` and tone detection that both sources are mixed. It verifies that
muting, soloing, and changing the gain of a source changes the mixed output and
that the health response reports the updated controls.

## ControlPlane

`ControlPlane` is a Node.js REST backend in `control-plane/`. It is the single
REST backend for the browser applications: it issues LiveKit tokens for
MixerConsole and the two BusMonitor instances and proxies MixerConsole's
subsystem status and action requests to the MediaMixer and MosaicComposer REST
APIs. It does not transfer media; browsers connect to LiveKit directly with the
issued tokens.

ControlPlane serves these routes:

- `GET /health` reports ControlPlane's own process health.
- `GET /token` returns a subscribe-only token for the broadcast room.
  `GET /token?room=guests`, `?room=guests-sources`, `?room=mosaic`, and
  `?room=studio` return tokens for the corresponding rooms.
  `GET /token?room=studio-camera&name=NAME` returns a studio-room token that can
  publish video from a browser camera. `GET /token?room=broadcast-monitor`
  returns a subscribe-only broadcast-room token for the audio monitor.
  `identity_prefix` optionally overrides
  the participant identity prefix, which BusMonitor uses to keep its instances
  distinct. The `room` value may be one of the short aliases above or an exact
  room name from the configured ControlPlane rooms.
- `GET /api/subsystems` reads both subsystem health endpoints and returns their
  reachability, health status, pipeline state, and monitoring parameters.
- `POST /api/subsystems/media-mixer/start` and
  `POST /api/subsystems/media-mixer/stop` call the MediaMixer `POST /start` or
  `POST /stop` endpoint.
- `POST /api/subsystems/media-mixer/switch` calls the MediaMixer `POST /switch`
  endpoint with the selected studio participant identity.
- `POST /api/subsystems/media-mixer/broadcast-audio-mute` and
  `POST /api/subsystems/media-mixer/broadcast-audio-gain` call the MediaMixer
  broadcast audio control endpoints.
- `POST /api/subsystems/mosaic-composer/start` and
  `POST /api/subsystems/mosaic-composer/stop` call the corresponding
  MosaicComposer endpoint.

Action routes return HTTP 502 with an error when the selected subsystem is
unreachable or fails. Browser requests are accepted only from the comma-separated
origins in `CONTROL_PLANE_ALLOWED_ORIGINS`; there is no wildcard fallback. The
development stand defaults the allowlist to the MixerConsole and two BusMonitor
URLs, including both `127.0.0.1` and `localhost` aliases.

ControlPlane is managed with:

```bash
./ci/control-plane/ensure_image.sh      # build the Docker image if it does not exist
./ci/control-plane/ensure_image.sh -f   # rebuild the image unconditionally
./ci/control-plane/deploy.sh            # deploy ControlPlane to the stand
./ci/control-plane/uninstall.sh         # remove ControlPlane from the stand
./ci/control-plane/test.sh              # run lint and unit tests
```

Deployment prints the application URL, which defaults to `CONTROL_PLANE_URL`
(`http://127.0.0.1:7982/`). The frontend deploy scripts start ControlPlane when
it is not already running. The runtime image is based on the pinned
`node:22.22.0-trixie-slim` image. Its runtime dependency is the LiveKit server
SDK used to issue tokens.

## BusMonitor

`BusMonitor` is a Node.js web frontend in `bus-monitor/`. It serves a
full-screen browser page that joins a configured LiveKit room with a
subscribe-only token from ControlPlane and displays the media streamed to it.
While the room has no media, the page reports that it is waiting instead of
failing. The browser embeds the ControlPlane token URL into the page, so the
LiveKit API secret never reaches it.

The room to monitor can be selected with the `--room` command-line argument or
the `BUS_MONITOR_ROOM` environment variable. The room must be one of the rooms
exposed by ControlPlane. The development stand runs two instances of the same
image:

- The mosaic instance watches `CONTROL_PLANE_GUESTS_ROOM` (default `mosaic`),
  where MosaicComposer publishes its composed output.
- The broadcast instance watches `CONTROL_PLANE_BROADCAST_ROOM` (default
  `broadcast`), where MediaMixer forwards the oldest studio video.

Each instance has its own harness set:

```bash
./ci/bus-monitor/mosaic/ensure_image.sh      # build the shared Docker image if needed
./ci/bus-monitor/mosaic/deploy.sh            # deploy ControlPlane and the mosaic instance
./ci/bus-monitor/mosaic/test.sh              # run unit and mosaic browser end-to-end tests
./ci/bus-monitor/mosaic/uninstall.sh         # remove the mosaic instance from the stand

./ci/bus-monitor/broadcast/ensure_image.sh   # build the shared Docker image if needed
./ci/bus-monitor/broadcast/deploy.sh         # deploy ControlPlane and the broadcast instance
./ci/bus-monitor/broadcast/test.sh           # run unit and broadcast browser end-to-end tests
./ci/bus-monitor/broadcast/uninstall.sh      # remove the broadcast instance from the stand
```

The shared scripts also accept the instance name directly:

```bash
./ci/bus-monitor/ensure_image.sh
./ci/bus-monitor/deploy.sh mosaic
./ci/bus-monitor/test.sh broadcast
./ci/bus-monitor/uninstall.sh mosaic
```

Deployment prints the application URL. It defaults to
`BUS_MONITOR_MOSAIC_URL` (`http://127.0.0.1:7990/`) for the mosaic instance and
`BUS_MONITOR_BROADCAST_URL` (`http://127.0.0.1:7992/`) for the broadcast
instance. The scripts use the same fixed Compose project and `ci/.env` file as
`dev.sh`.

The runtime image is based on the pinned `node:22.22.0-trixie-slim` image. The
web bundle is built ahead of time by `./ci/build.sh`.

The Node unit tests cover configuration validation, CLI room selection, the
health endpoint, ControlPlane token URL generation, and HTTP error handling.
The Playwright tests load each deployed page, verify the waiting state while its
media source is stopped, start the source, verify that the video is playing and
advancing, and stop the source to verify that the page returns to the waiting
state. CI deploys both instances after starting the stand, runs the tests, and
uninstalls the components during cleanup.

## MixerConsole

`MixerConsole` is a Node.js web frontend in `mixer-console/`. It serves an
operator page with a full-width control stripe containing equal Media mixer and
Mosaic composer parts. Each part has its own on/off switch followed by the main
health parameters, and clicking the stripe expands it to show every tracked
parameter. Below the stripe, Broadcast, Guests, and Studio panels fill a
three-by-three grid: Broadcast spans the top-left two-by-two cells, Guests spans
the right column with its mosaic video at the top and a two-card guests carousel
below it, and Studio spans the bottom row with a three-card row of studio
streams. The Guests panel plays the media published to the mosaic LiveKit room;
the Broadcast panel plays the media published to the broadcast LiveKit room; the
Studio panel shows the media published to the studio source room by studio
equipment or the testing script and provides carousel navigation when more than
three streams are available. It also lists the browser camera devices on the
operator workstation; adding a camera publishes its video from the browser to
the studio LiveKit room, and removing it stops the publication and removes the
card. Clicking a studio card switches MediaMixer to that participant's video
stream, and the currently broadcasted card is outlined. The Broadcast panel has
a vertical audio control unit to the right of the video. Broadcast audio is
played automatically through the browser's host playback device. The Monitor
switch is a disabled stub that is always off for now. Mute mutes the remote
broadcast stream, and the vertical gain slider adjusts the remote broadcast
stream level. Local playback always plays the remote broadcast audio, and the
signal meter follows it. The guests carousel
shows the media published to the guests source room and provides the same
navigation with two cards; clicking a guest card temporarily broadcasts that
guest for the duration configured in MediaMixer. Clicking the composed mosaic
video temporarily broadcasts the MosaicComposer output in the same way. The
browser calls ControlPlane
for subsystem status, actions, and tokens; ControlPlane calls the MediaMixer and
MosaicComposer REST APIs inside the Compose network. Camera publication uses a
separate publishing token scoped to the studio room. The broadcast audio
monitor uses a subscribe-only token scoped to the broadcast room.

The page polls `CONTROL_PLANE_URL/api/subsystems` every two seconds, so the
parameters follow changes made from MixerConsole or through the component
scripts. The Guests, Broadcast, and Studio panels connect to LiveKit with their
own tokens, wait for media, and follow track publication changes. The action
routes and token endpoint are documented under ControlPlane above.

MixerConsole is managed with:

```bash
./ci/mixer-console/ensure_image.sh      # build the Docker image if it does not exist
./ci/mixer-console/ensure_image.sh -f   # rebuild the image unconditionally
./ci/mixer-console/deploy.sh            # deploy ControlPlane and MixerConsole to the stand
./ci/mixer-console/uninstall.sh         # remove MixerConsole from the stand
./ci/mixer-console/test.sh              # run unit and browser end-to-end tests
```

Deployment prints the application URL, which defaults to `MIXER_CONSOLE_URL`
(`http://127.0.0.1:7991/`). MosaicComposer and MediaMixer are not hard
dependencies: MixerConsole starts when they are absent and ControlPlane reports
them as unreachable until they are deployed. The Guests panel needs LiveKit and
MosaicComposer and reports a connection error until LiveKit is reachable and a
waiting state until mosaic media is available. The Broadcast panel needs LiveKit
and MediaMixer in the same way. The Studio panel needs LiveKit and a studio
media source, such as `./ci/media-mixer/run_studio.sh`, and otherwise reports a
waiting state. The scripts use the same fixed Compose project and `ci/.env` file
as `dev.sh`.

The runtime image is based on the pinned `node:22.22.0-trixie-slim` image. The
browser LiveKit client is bundled into the web application ahead of time by
`./ci/build.sh`.

## Initial setup

From the repository root:

```bash
cp ci/.env.example ci/.env
```

Edit `ci/.env` if you need different ports, URLs, credentials, or a different
LiveKit version. Every CI script loads `ci/.env` (falling back to
`ci/.env.example`) through `ci/lib.sh`, so the manual copy is optional. The
`dev.sh` script also creates `ci/.env` from `ci/.env.example` automatically the
first time a command needs it. Keep `ci/.env` out of version control; it is
ignored by `ci/.gitignore`.

Make sure the script is executable:

```bash
chmod +x ci/dev.sh
```

The script works from any current directory, for example:

```bash
/path/to/repository/ci/dev.sh help
```

## Commands

Run `./ci/dev.sh help` to see the built-in help.

| Command | Description |
| --- | --- |
| `./ci/dev.sh up` | Create and start the stand in the background. Safe to run repeatedly. |
| `./ci/dev.sh down` | Stop and remove containers and networks, keeping volumes. |
| `./ci/dev.sh restart` | Restart the stand; starts it if it does not exist yet. |
| `./ci/dev.sh status` | Show all services, including stopped ones. |
| `./ci/dev.sh ps` | Show containers belonging to the Compose project. |
| `./ci/dev.sh logs [service]` | Show logs for all services or one service. |
| `./ci/dev.sh follow [service]` | Follow logs for all services or one service. |
| `./ci/dev.sh pull` | Pull the required images. |
| `./ci/dev.sh build` | Build images defined in the Compose configuration. |
| `./ci/dev.sh clean` | Stop the stand and delete its volumes after confirmation. |
| `./ci/dev.sh help` | Show the command reference. |
| `./ci/mosaic/ensure_image.sh` | Build the MosaicComposer image if needed. |
| `./ci/e2e/ensure_image.sh` | Build the guest end-to-end test image if needed. |
| `./ci/mosaic/deploy.sh` | Deploy MosaicComposer to the stand. |
| `./ci/mosaic/start.sh [GRID] [--rotation-timeout SECONDS]` | Start the mosaic pipeline, optionally with a `COLUMNSxROWS` grid and rotation timeout. |
| `./ci/mosaic/stop.sh` | Stop the mosaic pipeline. |
| `./ci/mosaic/get_health.sh` | Print MosaicComposer health, including the active grid. |
| `./ci/mosaic/uninstall.sh` | Remove MosaicComposer from the stand. |
| `./ci/media-mixer/ensure_image.sh` | Build the MediaMixer image if needed. |
| `./ci/media-mixer/deploy.sh` | Deploy MediaMixer to the stand. |
| `./ci/media-mixer/start.sh` | Start MediaMixer studio video forwarding. |
| `./ci/media-mixer/switch_source.sh PARTICIPANT_IDENTITY` | Switch the broadcasted studio video stream. |
| `./ci/media-mixer/stop.sh` | Stop MediaMixer studio video forwarding. |
| `./ci/media-mixer/get_health.sh` | Print MediaMixer health, including input and output counts. |
| `./ci/media-mixer/uninstall.sh` | Remove MediaMixer from the stand. |
| `./ci/media-mixer/run_studio.sh [-n\|--name NAME] [TIMEOUT]` | Publish test video and audio into the MediaMixer source room until interrupted or the timeout expires. |
| `./ci/media-mixer/run_audio.sh [-n\|--name NAME] [TIMEOUT]` | Publish a looped test audio stream into the MediaMixer source room until interrupted or the timeout expires. |
| `./ci/media-mixer/run_soundcard.sh [-w\|--wave WAVE] [--frequency HZ] [TIMEOUT]` | Create a virtual soundcard, stream a test tone, and remove the soundcard on exit. |
| `./ci/media-mixer/run_camera.sh [-p\|--pattern PATTERN] [TIMEOUT]` | Create a virtual camera, stream a test pattern, and remove the camera on exit. |
| `./ci/control-plane/ensure_image.sh` | Build the ControlPlane image if needed. |
| `./ci/control-plane/deploy.sh` | Deploy ControlPlane to the stand. |
| `./ci/control-plane/test.sh` | Run ControlPlane lint and unit tests. |
| `./ci/control-plane/uninstall.sh` | Remove ControlPlane from the stand. |
| `./ci/bus-monitor/ensure_image.sh` | Build the shared BusMonitor image if needed. |
| `./ci/bus-monitor/mosaic/deploy.sh` | Deploy ControlPlane and the mosaic BusMonitor instance to the stand. |
| `./ci/bus-monitor/mosaic/test.sh` | Run BusMonitor unit tests and the mosaic browser test. |
| `./ci/bus-monitor/mosaic/uninstall.sh` | Remove the mosaic BusMonitor instance from the stand. |
| `./ci/bus-monitor/broadcast/deploy.sh` | Deploy ControlPlane and the broadcast BusMonitor instance to the stand. |
| `./ci/bus-monitor/broadcast/test.sh` | Run BusMonitor unit tests and the broadcast browser test. |
| `./ci/bus-monitor/broadcast/uninstall.sh` | Remove the broadcast BusMonitor instance from the stand. |
| `./ci/mixer-console/ensure_image.sh` | Build the MixerConsole image if needed. |
| `./ci/mixer-console/deploy.sh` | Deploy ControlPlane and MixerConsole to the stand. |
| `./ci/mixer-console/test.sh` | Run MixerConsole unit and browser tests. |
| `./ci/mixer-console/uninstall.sh` | Remove MixerConsole from the stand. |

Examples:

```bash
./ci/dev.sh up
./ci/dev.sh status
./ci/dev.sh logs
./ci/dev.sh logs livekit
./ci/dev.sh follow
./ci/dev.sh follow livekit
./ci/dev.sh down
./ci/dev.sh clean
```

Extra arguments after the command are passed to Docker Compose:

```bash
./ci/dev.sh up --force-recreate
./ci/dev.sh logs --tail=200 livekit
```

## Viewing logs

```bash
./ci/dev.sh logs            # all services, no follow
./ci/dev.sh logs livekit    # only LiveKit
./ci/dev.sh follow          # all services, follow mode
./ci/dev.sh follow livekit  # only LiveKit, follow mode
```

Press `Ctrl+C` to stop following logs. It does not stop the stand.

## Stopping and cleaning up

Use `down` for normal shutdown. It removes containers and networks but keeps
volumes for future runs:

```bash
./ci/dev.sh down
```

Use `clean` only when you want to remove the project's volumes as well. It
asks for confirmation and refuses to run without an interactive terminal:

```bash
./ci/dev.sh clean
```

Both commands are scoped to the fixed Compose project `event-platform-dev`.
They do not touch resources belonging to other Docker Compose projects.

## Configuration layout

- `ci/dev.sh` - command entry point for the development stand.
- `ci/lib.sh` - shared paths, configuration loading, Docker checks, environment
  helpers, and Compose wrapper. Every CI script sources it.
- `ci/compose/docker-compose.yml` - Compose definition of the development stand.
- `ci/mosaic/` - MosaicComposer image, deployment, REST, and test scripts.
- `ci/control-plane/` - ControlPlane image, deployment, and tests.
- `ci/bus-monitor/` - BusMonitor image, shared harness scripts, and the mosaic
  and broadcast instance harness sets.
- `ci/mixer-console/` - MixerConsole image, deployment, and test scripts.
- `ci/builder/` - builder image used for builds, static analysis, and tests.
- `ci/e2e/` - guest end-to-end test image with the GStreamer LiveKit sink.
- `ci/.env.example` - documented defaults for all environment variables.
- `ci/.env` - local environment overrides (not committed).

`ci/lib.sh` loads `ci/.env.example` first and then `ci/.env`, so the example
provides defaults while local values override them. Variables already set in the
environment take precedence over both files. After loading, it derives
`LIVEKIT_URL`, `MOSAIC_URL`, `MEDIA_MIXER_URL`, `CONTROL_PLANE_URL`,
`CONTROL_PLANE_LIVEKIT_URL`, `BUS_MONITOR_MOSAIC_URL`,
`BUS_MONITOR_BROADCAST_URL`, and `MIXER_CONSOLE_URL` from the resolved port
values so that changing only `LIVEKIT_PORT`, `MOSAIC_PORT`, `MEDIA_MIXER_PORT`,
`CONTROL_PLANE_PORT`, `BUS_MONITOR_MOSAIC_PORT`, `BUS_MONITOR_BROADCAST_PORT`,
or `MIXER_CONSOLE_PORT` updates the corresponding values. The ControlPlane room
variables default to `MEDIA_MIXER_TARGET_ROOM`, `MOSAIC_TARGET_ROOM`,
`MOSAIC_SOURCE_ROOM`, and `MEDIA_MIXER_SOURCE_ROOM` for the broadcast, guests,
guests source, and studio rooms. Set the variables explicitly only when a value
differs from the derived default.

The harness always uses absolute paths and a fixed project name, so running it
from different directories does not create duplicate Compose projects. The
Compose command is effectively:

```bash
docker compose \
  --project-name event-platform-dev \
  --project-directory ci/compose \
  --env-file ci/.env \
  --file ci/compose/docker-compose.yml \
  <command>
```

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `LIVEKIT_VERSION` | `v1.13.11` | Pinned LiveKit server image version. The image is never referenced as `latest`, so local stands stay reproducible. |
| `LIVEKIT_PORT` | `7880` | Host and container port for the LiveKit HTTP/WebSocket API and health endpoint. |
| `LIVEKIT_URL` | `ws://127.0.0.1:${LIVEKIT_PORT}` | Optional host WebSocket URL used by the scripts and tests to reach LiveKit. Derived from `LIVEKIT_PORT` unless set explicitly. |
| `LIVEKIT_RTC_TCP_PORT` | `7881` | Host and container port for the WebRTC TCP fallback. |
| `LIVEKIT_RTC_UDP_PORT_START` | `50000` | First UDP port used for WebRTC media. |
| `LIVEKIT_RTC_UDP_PORT_END` | `50060` | Last UDP port used for WebRTC media. |
| `LIVEKIT_USE_EXTERNAL_IP` | `false` | Whether LiveKit should discover and advertise the host's public IP. Keep `false` for local development. |
| `LIVEKIT_API_KEY` | `devkey` | Development API key. |
| `LIVEKIT_API_SECRET` | `devsecret` | Development API secret. |
| `LIVEKIT_LOG_LEVEL` | `info` | LiveKit log level: `debug`, `info`, `warn`, or `error`. |
| `MOSAIC_PORT` | `7980` | Host port for the MosaicComposer health endpoint. |
| `MOSAIC_URL` | `http://127.0.0.1:${MOSAIC_PORT}` | Optional host URL used by the scripts and tests to reach the MosaicComposer REST API. Derived from `MOSAIC_PORT` unless set explicitly. |
| `MOSAIC_SOURCE_ROOM` | `guests` | Guest source LiveKit room joined by MosaicComposer. |
| `MOSAIC_TARGET_ROOM` | `mosaic` | Target LiveKit room where MosaicComposer publishes the background. |
| `MOSAIC_IDENTITY` | `mosaic-composer` | LiveKit participant identity used by MosaicComposer. |
| `MEDIA_MIXER_PORT` | `7981` | Host port for the MediaMixer REST API. |
| `MEDIA_MIXER_URL` | `http://127.0.0.1:${MEDIA_MIXER_PORT}` | Optional host URL used by the scripts and tests to reach the MediaMixer REST API. Derived from `MEDIA_MIXER_PORT` unless set explicitly. |
| `MEDIA_MIXER_SOURCE_ROOM` | `studio` | Studio source LiveKit room whose published video streams MediaMixer forwards. Separate from `MOSAIC_TARGET_ROOM`. |
| `MEDIA_MIXER_GUEST_ROOM` | `guests` | Guest source LiveKit room whose streams can be broadcasted temporarily. |
| `MEDIA_MIXER_MOSAIC_ROOM` | `MOSAIC_TARGET_ROOM` | Mosaic LiveKit room whose composed stream can be broadcasted temporarily. |
| `MEDIA_MIXER_TARGET_ROOM` | `broadcast` | Broadcast LiveKit room to which MediaMixer forwards the oldest studio video. |
| `MEDIA_MIXER_IDENTITY` | `media-mixer` | LiveKit participant identity used by MediaMixer. |
| `MEDIA_MIXER_CAMERA_FIRST_VIDEO_NR` | `10` | First `/dev/videoN` number used for virtual camera slots. |
| `MEDIA_MIXER_CAMERA_LABEL_PREFIX` | `CrowdStage Camera` | Browser-visible name prefix for virtual cameras. |
| `MEDIA_MIXER_CAMERA_POOL_SIZE` | `8` | Maximum number of parallel virtual camera slots. |
| `MEDIA_MIXER_AUDIO_IMAGE` | `livekit/gstreamer:1.26.11-prod-rs` | Runtime image used by `run_audio.sh` with `livekitwebrtcsink`. |
| `MEDIA_MIXER_AUDIO_IDENTITY` | `audio-<pid>` | LiveKit participant identity used by `run_audio.sh`. |
| `MEDIA_MIXER_AUDIO_WAVE` | random | Default `audiotestsrc` wave for `run_audio.sh`. |
| `MEDIA_MIXER_AUDIO_FREQUENCY` | random | Default `audiotestsrc` frequency in Hz for `run_audio.sh`. |
| `MEDIA_MIXER_AUDIO_VOLUME` | `0.25` | Test signal volume used by `run_audio.sh`. |
| `MEDIA_MIXER_SOUNDCARD_WAVE` | random | Default `audiotestsrc` wave for `run_soundcard.sh`. |
| `MEDIA_MIXER_SOUNDCARD_FREQUENCY` | `440` | Default `audiotestsrc` frequency in Hz for `run_soundcard.sh`. |
| `MEDIA_MIXER_SOUNDCARD_VOLUME` | `0.25` | Test signal volume used by `run_soundcard.sh`. |
| `MEDIA_MIXER_SOUNDCARD_CARD_INDEX` | `16` | ALSA card index used by `run_soundcard.sh`. |
| `MEDIA_MIXER_SOUNDCARD_ID` | `CrowdStageSound` | ALSA card id used by `run_soundcard.sh`. |
| `MEDIA_MIXER_SOUNDCARD_STATE_DIR` | `.cache/soundcard-runs` | Coordination directory for `run_soundcard.sh`. |
| `MEDIA_MIXER_CAMERA_PATTERN` | random | Default `videotestsrc` pattern for `run_camera.sh`. |
| `MEDIA_MIXER_CAMERA_STATE_DIR` | `.cache/camera-runs` | Shared coordination directory for parallel camera runs. |
| `CONTROL_PLANE_PORT` | `7982` | Host port for the ControlPlane REST backend. |
| `CONTROL_PLANE_URL` | `http://127.0.0.1:${CONTROL_PLANE_PORT}` | Optional host URL used by the scripts and browser applications to reach ControlPlane. Derived from `CONTROL_PLANE_PORT` unless set explicitly. |
| `CONTROL_PLANE_LIVEKIT_URL` | `ws://127.0.0.1:${LIVEKIT_PORT}` | LiveKit WebSocket URL returned to browsers in ControlPlane-issued tokens. Defaults to the host `LIVEKIT_URL`. |
| `CONTROL_PLANE_BROADCAST_ROOM` | `MEDIA_MIXER_TARGET_ROOM` | Broadcast room that ControlPlane issues tokens for. |
| `CONTROL_PLANE_GUESTS_ROOM` | `MOSAIC_TARGET_ROOM` | Mosaic room that ControlPlane issues tokens for. |
| `CONTROL_PLANE_GUESTS_SOURCE_ROOM` | `MOSAIC_SOURCE_ROOM` | Individual guest source room that ControlPlane issues tokens for. |
| `CONTROL_PLANE_STUDIO_ROOM` | `MEDIA_MIXER_SOURCE_ROOM` | Studio room that ControlPlane issues tokens for. |
| `CONTROL_PLANE_IDENTITY` | `control-plane` | Default identity prefix for ControlPlane-issued tokens. |
| `CONTROL_PLANE_ALLOWED_ORIGINS` | MixerConsole, mosaic BusMonitor, and broadcast BusMonitor URLs | Comma-separated browser origins allowed to call ControlPlane. There is no wildcard fallback. |
| `BUS_MONITOR_MOSAIC_PORT` | `7990` | Host port for the BusMonitor instance that watches the mosaic target room. |
| `BUS_MONITOR_MOSAIC_URL` | `http://127.0.0.1:${BUS_MONITOR_MOSAIC_PORT}` | Optional host URL used by the scripts and tests to reach the mosaic BusMonitor. Derived from `BUS_MONITOR_MOSAIC_PORT` unless set explicitly. |
| `BUS_MONITOR_BROADCAST_PORT` | `7992` | Host port for the BusMonitor instance that watches the broadcast room. |
| `BUS_MONITOR_BROADCAST_URL` | `http://127.0.0.1:${BUS_MONITOR_BROADCAST_PORT}` | Optional host URL used by the scripts and tests to reach the broadcast BusMonitor. Derived from `BUS_MONITOR_BROADCAST_PORT` unless set explicitly. |
| `BUS_MONITOR_MOSAIC_IDENTITY` | `bus-monitor-mosaic` | Identity prefix for mosaic BusMonitor browser sessions. |
| `BUS_MONITOR_BROADCAST_IDENTITY` | `bus-monitor-broadcast` | Identity prefix for broadcast BusMonitor browser sessions. |
| `MIXER_CONSOLE_PORT` | `7991` | Host port for the MixerConsole web application. |
| `MIXER_CONSOLE_URL` | `http://127.0.0.1:${MIXER_CONSOLE_PORT}` | Optional host URL used by the scripts and tests to reach MixerConsole. Derived from `MIXER_CONSOLE_PORT` unless set explicitly. |

The default credentials are for local development only. Change them before
exposing the stand to any shared or public network. ControlPlane issues LiveKit
tokens without authentication; this prototype is meant for the local
development stand, not for a public network.

## Health and access

LiveKit exposes:

- `http://localhost:7880/` - HTTP/WebSocket API and readiness endpoint.
- `7881/tcp` - WebRTC TCP fallback.
- the configured UDP range - WebRTC media.

The Compose service includes a healthcheck that queries `/` from inside the
container using BusyBox `wget`, which is available in the official Alpine-based
LiveKit image. Use `./ci/dev.sh status` to see the health state.

MosaicComposer exposes `http://127.0.0.1:7980/health` on the host. Its image
also has a Docker healthcheck that calls the same endpoint from inside the
container.

ControlPlane exposes `http://127.0.0.1:7982/health` on the host. Its image has a
Docker healthcheck that calls the same endpoint from inside the container.

BusMonitor exposes the mosaic instance at `http://127.0.0.1:7990/` and the
broadcast instance at `http://127.0.0.1:7992/`. Each instance serves its own
health endpoint at `/health`, and the image has the same kind of Docker
healthcheck.

MixerConsole exposes the browser application at `http://127.0.0.1:7991/`. Its
`/health` endpoint reports the static frontend server health; subsystem status
is available from ControlPlane at `/api/subsystems`. Its image has the same kind
of Docker healthcheck.

## Troubleshooting

- **Docker is not installed or not in PATH** - install Docker Engine and the
  Compose V2 plugin, then retry.
- **Docker Compose V2 is not available** - install the Compose plugin so that
  `docker compose version` succeeds.
- **Docker daemon is not reachable** - start Docker and check that your user
  has permission to access the daemon.
- **Port already in use** - change the corresponding port variables in
  `ci/.env` and run `./ci/dev.sh up` again.
- **UDP media does not work** - make sure the configured UDP range is not
  blocked and that the start/end values are set consistently in `ci/.env`.
- **Virtual cameras are not available** - install the `v4l2loopback` kernel
  module on the Docker host (for example,
  `sudo apt-get install v4l2loopback-dkms`) and run
  `./ci/media-mixer/run_camera.sh` again.

## Container images

Externally sourced images:

- `livekit/livekit-server:${LIVEKIT_VERSION}` for the stand.
- `golang:1.26.10-trixie` for the builder and the end-to-end image's Go
  toolchain.
- `livekit/gstreamer:1.26.11-prod-rs` for the MosaicComposer runtime, the
  studio test publisher, and the end-to-end test image.
- `node:22.22.0-trixie-slim` for the builder Node.js toolchain, the
  ControlPlane runtime, the BusMonitor runtime, and the MixerConsole runtime.
- `rust:1.85-slim-bookworm` for the patched `gst-plugin-webrtc` build.

Locally built images:

- `crowdstage-builder:uid<id>-gid<id>` for builds, static analysis, and tests.
- `crowdstage-e2e:uid<id>-gid<id>` for guest and MediaMixer media tests.
- `crowdstage-gst-plugin-webrtc:0.14.5-patched` for the MosaicComposer and MediaMixer runtimes.
- `crowdstage-mosaic-composer:dev` for MosaicComposer.
- `crowdstage-media-mixer:dev` for MediaMixer.
- `crowdstage-control-plane:dev` for ControlPlane.
- `crowdstage-bus-monitor:dev` for both BusMonitor instances.
- `crowdstage-mixer-console:dev` for MixerConsole.

`./ci/dev.sh pull` downloads the stand images. `./ci/mosaic/ensure_image.sh`
also builds the patched GStreamer plugin image before packaging MosaicComposer.
That image downloads the pinned crate from crates.io and verifies its SHA-256.
`./ci/mosaic/ensure_image.sh`, `./ci/media-mixer/ensure_image.sh`,
`./ci/e2e/ensure_image.sh`, `./ci/bus-monitor/ensure_image.sh`,
`./ci/mixer-console/ensure_image.sh`, and `./ci/control-plane/ensure_image.sh`
produce their build output and package it into runtime images, which run as the
host UID and GID; Docker also downloads base images when they are not present
locally. The MosaicComposer and MediaMixer ensure scripts also build the patched
GStreamer plugin image when needed.

## Scope

This harness intentionally does not include PostgreSQL, Redis, or other client
applications yet. When its media pipeline is started through the REST API,
MosaicComposer publishes a static background to the mosaic target room and
composites up to four guest videos into tiles. MediaMixer forwards a selected studio
video to the broadcast room, falls back to another active one when it
disappears, and mixes the studio audio-only participants into one stereo track.
ControlPlane is the single REST backend for the browser
applications: it issues LiveKit tokens and controls MediaMixer and
MosaicComposer. One BusMonitor instance displays the mosaic output room and
another displays the broadcast room in a browser. MixerConsole controls
MediaMixer and MosaicComposer individually and displays their health. The
harness does not install system packages, modify host configuration, use
Kubernetes, or deploy the platform.
