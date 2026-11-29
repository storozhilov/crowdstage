# Architecture notes

This document records the current design direction. It is intentionally lightweight and will change as implementation decisions are validated.

## Product model

CrowdStage targets interactive online events where a production team can bring remote guests into a studio-style programme.

There are two distinct audience roles:

- **Interactive guests** publish and/or receive real-time audio and video.
- **Passive viewers** watch the programme broadcast and do not need a persistent WebRTC connection.

Keeping these roles separate should help the platform scale without treating every viewer as an active video-call participant.

## Proposed media flow

```text
Interactive guests
          |
          v
     LiveKit SFU
          |
          v
   Mosaic Composer
          |
          v
     LiveKit SFU ------> Studio Display
          |
          +------------> Production Mixer (e.g. OBS)
                                  |
                                  v
                         HLS / CDN viewers
```

The diagram is conceptual. Exact routing and integration points remain to be validated.

## Main components

### Interactive media

WebRTC sessions for hosts, speakers, operators, and audience members invited to participate. LiveKit is the current candidate SFU.

### Mosaic Composer

A server-side media component that subscribes to selected guest tracks and publishes one or more composed outputs. It should support multiple layouts over time, for example:

- Grid
- Featured guest
- Selected guests
- Speaker plus audience
- Caller
- Discussion

The first technical milestone should prove a single-track relay before introducing composition.

### Studio Control

An operator-facing application for guest selection, layout control, and Preview/Program workflows.

The current prototype is `MixerConsole` in `mixer-console/`: a Node.js web
application with a three-by-three grid. A Broadcast panel occupies the top-left
two-by-two area and subscribes to the broadcast LiveKit room, playing the stream
published by MediaMixer. A Guests panel occupies the right column and subscribes
to the mosaic LiveKit room, playing the composed stream. A Studio panel occupies
the bottom row's first two cells and subscribes to the studio source room,
showing the streams published by studio equipment or the testing script in a
three-card row with carousel navigation when more than three streams are
available. Clicking a studio card asks MediaMixer to broadcast that
participant's video, and the currently broadcasted card is outlined. The
Broadcast panel also provides a vertical audio unit with a disabled Monitor stub,
a Mute switch, a signal level meter, and a gain slider. Broadcast audio, mixed
by MediaMixer from the studio audio sources, plays automatically through the
host playback device. Mute mutes the remote broadcast stream and Gain adjusts
its level; local playback always plays that stream. A guests
carousel below the composed guests stream shows individual guest sources;
clicking a guest asks MediaMixer to broadcast that guest temporarily for the
configured duration before restoring the studio source. Clicking the composed
mosaic video asks MediaMixer to broadcast the MosaicComposer output in the same
way. A Control
panel occupies the bottom-right cell with separate Media mixer and Mosaic
composer sub-panels, each with an on/off switch, state markers, and the
monitored health parameters, including the LiveKit connection state and the
source and target room names. MixerConsole is a static frontend whose browser
calls ControlPlane for subsystem status, actions, and LiveKit tokens.
ControlPlane calls the MediaMixer and MosaicComposer REST APIs inside the Compose
network and issues tokens for the Guests, Broadcast, and Studio panels; the
viewer tokens are subscribe-only, while browser camera sources receive a
publishing token scoped to the studio room. Media continues to flow directly
between the browsers and LiveKit.

### Studio Display

A dedicated full-screen client for venue displays. It should consume a composed output rather than subscribe to many individual guest cameras.

The current prototype is `BusMonitor` in `bus-monitor/`: a small Node.js web
frontend that renders the media streamed to a configured room in a browser. It
obtains a viewer token from ControlPlane, waits for the stream when the room has
no media, and displays the video as soon as a publisher joins. The development
stand runs one instance for the mosaic output room and one for the broadcast
room.

### ControlPlane

`ControlPlane` in `control-plane/` is the single REST backend for the browser
applications. It issues LiveKit tokens and proxies subsystem control to
MediaMixer and MosaicComposer through their REST APIs. It does not carry media:
browsers connect to LiveKit directly. This keeps control-plane responsibilities
separate from media-plane processing.

### Broadcast delivery

Passive viewers should ultimately receive a conventional broadcast stream, likely HLS or LL-HLS delivered through a CDN. This path is separate from the interactive WebRTC path.

## Initial engineering principles

1. Validate a complete vertical slice before building abstractions.
2. Keep control-plane responsibilities separate from media-plane processing.
3. Avoid sending hundreds of independent camera tracks to a single studio display.
4. Make guest selection and layout changes explicit and observable.
5. Design for a small number of active cameras first; measure before optimizing for the maximum audience size.
6. Treat privacy, consent, and operator control as first-class product requirements.
