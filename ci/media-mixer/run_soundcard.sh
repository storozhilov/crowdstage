#!/usr/bin/env bash
#
# Create a virtual soundcard, stream a testing audio signal through it, and
# remove the soundcard when the stream stops.
#
# Usage:
#   ./ci/media-mixer/run_soundcard.sh [-w|--wave WAVE] [--frequency HZ] [timeout-seconds]
#
# The soundcard is configured with the ALSA loopback module (snd-aloop). Audio
# written to its playback side is available on its capture side, so a browser
# can use it as a regular microphone. The stream stays active until the optional
# timeout expires or the script is interrupted with Ctrl+C. On exit the stream
# is stopped and the virtual soundcard is removed.
#
# Environment overrides:
#   MEDIA_MIXER_SOUNDCARD_WAVE          audiotestsrc wave
#   MEDIA_MIXER_SOUNDCARD_FREQUENCY     audiotestsrc frequency in Hz
#   MEDIA_MIXER_SOUNDCARD_VOLUME        audiotestsrc volume from 0 to 1
#   MEDIA_MIXER_SOUNDCARD_CARD_INDEX    ALSA card index (default: 16)
#   MEDIA_MIXER_SOUNDCARD_ID            ALSA card id (default: CrowdStageSound)
#   MEDIA_MIXER_SOUNDCARD_STATE_DIR     Shared coordination directory
#
# When run on the host, the script re-executes itself in a privileged container
# with the host kernel modules and devices mounted, because it needs root
# privileges. Inside a container it runs directly as root.

set -Eeuo pipefail

# shellcheck source=ci/lib.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/../lib.sh"

readonly DEFAULT_CARD_INDEX=16
readonly DEFAULT_CARD_ID="CrowdStageSound"
readonly DEFAULT_FREQUENCY=440
readonly DEFAULT_VOLUME=0.25
readonly CONTAINER_STATE_DIR="/run/crowdstage-soundcard-runs"
readonly SYS_MODULE_DIR="${MEDIA_MIXER_SOUNDCARD_SYS_MODULE_DIR:-/sys/module}"
readonly DEVICE_DIR="${MEDIA_MIXER_SOUNDCARD_DEVICE_DIR:-/dev}"

readonly -a SUPPORTED_AUDIO_WAVES=(
  sine
  square
  saw
  triangle
  white-noise
  pink-noise
  sine-table
  ticks
  gaussian-noise
  red-noise
  blue-noise
  violet-noise
)

usage() {
  printf 'Usage: %s [-w|--wave WAVE] [--frequency HZ] [timeout-seconds]\n' \
    "${BASH_SOURCE[0]##*/}" >&2
  printf 'Creates a virtual soundcard and streams until interrupted or the timeout expires.\n' >&2
}

run_in_container() {
  require_docker || exit 1

  local image
  image="$("$CI_DIR/ensure_builder.sh")" || exit 1

  local state_dir="${MEDIA_MIXER_SOUNDCARD_STATE_DIR:-$CACHE_DIR/soundcard-runs}"
  mkdir -p "$state_dir"

  local -a env_args=(
    --env MEDIA_MIXER_SOUNDCARD_IN_CONTAINER=1
    --env "MEDIA_MIXER_SOUNDCARD_STATE_DIR=$CONTAINER_STATE_DIR"
  )
  local name
  for name in \
    MEDIA_MIXER_SOUNDCARD_VOLUME \
    MEDIA_MIXER_SOUNDCARD_CARD_INDEX \
    MEDIA_MIXER_SOUNDCARD_ID \
    MEDIA_MIXER_SOUNDCARD_SYS_MODULE_DIR \
    MEDIA_MIXER_SOUNDCARD_DEVICE_DIR; do
    if [[ -n "${!name+x}" ]]; then
      env_args+=(--env "$name")
    fi
  done

  exec docker run \
    --rm \
    --init \
    --privileged \
    --network none \
    --user 0 \
    --mount "type=bind,source=/lib/modules,target=/lib/modules,readonly" \
    --mount "type=bind,source=/dev,target=/dev" \
    --mount "type=bind,source=$REPO_ROOT,target=/src,readonly" \
    --mount "type=bind,source=$state_dir,target=$CONTAINER_STATE_DIR" \
    "${env_args[@]}" \
    --entrypoint bash \
    "$image" \
    "/src/ci/media-mixer/${BASH_SOURCE[0]##*/}" "$@"
}

wave="${MEDIA_MIXER_SOUNDCARD_WAVE:-}"
wave_set=0
frequency="${MEDIA_MIXER_SOUNDCARD_FREQUENCY:-$DEFAULT_FREQUENCY}"
frequency_set=0
volume="${MEDIA_MIXER_SOUNDCARD_VOLUME:-$DEFAULT_VOLUME}"
timeout_seconds=""

while [[ "$#" -gt 0 ]]; do
  case "$1" in
    -w|--wave)
      if [[ "$#" -lt 2 ]]; then
        err "Option $1 requires an audiotestsrc wave."
        usage
        exit 2
      fi
      if (( wave_set == 1 )); then
        err "Audio wave was provided more than once: $wave and $2"
        exit 2
      fi
      wave="$2"
      wave_set=1
      shift 2
      ;;
    --frequency)
      if [[ "$#" -lt 2 ]]; then
        err "Option $1 requires a frequency in Hz."
        usage
        exit 2
      fi
      if (( frequency_set == 1 )); then
        err "Frequency was provided more than once: $frequency and $2"
        exit 2
      fi
      frequency="$2"
      frequency_set=1
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      if [[ "$1" =~ ^[0-9]+$ ]]; then
        if [[ -n "$timeout_seconds" ]]; then
          err "Timeout was provided more than once: $1"
        else
          timeout_seconds="$1"
          shift
          continue
        fi
      elif [[ "$1" =~ ^-?[0-9]+$ ]]; then
        err "Timeout must be a non-negative integer number of seconds: $1"
      else
        err "Unknown argument: $1"
      fi
      usage
      exit 2
      ;;
  esac
done

if [[ -z "$wave" ]]; then
  wave="${SUPPORTED_AUDIO_WAVES[RANDOM % ${#SUPPORTED_AUDIO_WAVES[@]}]}"
else
  supported=0
  for candidate in "${SUPPORTED_AUDIO_WAVES[@]}"; do
    if [[ "$candidate" == "$wave" ]]; then
      supported=1
      break
    fi
  done
  if (( supported == 0 )); then
    err "Unsupported audiotestsrc wave: $wave"
    err "Supported waves: ${SUPPORTED_AUDIO_WAVES[*]}"
    exit 2
  fi
fi

if [[ ! "$frequency" =~ ^[0-9]+$ ]]; then
  err "Invalid audio frequency: $frequency (expected an integer number of Hz)"
  exit 2
fi
frequency=$((10#$frequency))
if (( frequency < 1 || frequency > 20000 )); then
  err "Invalid audio frequency: $frequency (expected between 1 and 20000 Hz)"
  exit 2
fi

if [[ ! "$volume" =~ ^(0(\.[0-9]+)?|1(\.0+)?)$ ]]; then
  err "Invalid audio volume: $volume (expected a number between 0 and 1)"
  exit 2
fi

card_index="${MEDIA_MIXER_SOUNDCARD_CARD_INDEX:-$DEFAULT_CARD_INDEX}"
if [[ ! "$card_index" =~ ^[0-9]+$ ]]; then
  err "MEDIA_MIXER_SOUNDCARD_CARD_INDEX must be a non-negative integer: $card_index"
  exit 2
fi
card_index=$((10#$card_index))

card_id="${MEDIA_MIXER_SOUNDCARD_ID:-$DEFAULT_CARD_ID}"
if [[ -z "$card_id" || "$card_id" == *","* ]]; then
  err "MEDIA_MIXER_SOUNDCARD_ID must be non-empty and must not contain a comma."
  exit 2
fi

inside_container=0
if [[ -f /.dockerenv || "${MEDIA_MIXER_SOUNDCARD_IN_CONTAINER:-0}" == "1" ]]; then
  inside_container=1
fi
if (( inside_container == 0 )); then
  container_args=(--wave "$wave" --frequency "$frequency")
  if [[ -n "$timeout_seconds" ]]; then
    container_args+=("$timeout_seconds")
  fi
  run_in_container "${container_args[@]}"
  exit $?
fi

if [[ "$(id -u)" != "0" ]]; then
  err "run_soundcard.sh must run as root inside the soundcard container."
  exit 1
fi

require_command flock
require_command gst-inspect-1.0
require_command gst-launch-1.0
require_command modprobe

if ! gst-inspect-1.0 alsasink >/dev/null 2>&1; then
  err "The GStreamer alsasink plugin is not available."
  exit 1
fi

state_dir="${MEDIA_MIXER_SOUNDCARD_STATE_DIR:-$CACHE_DIR/soundcard-runs}"
if ! mkdir -p "$state_dir"; then
  err "Could not create the soundcard state directory: $state_dir"
  exit 1
fi
if [[ ! -w "$state_dir" ]]; then
  err "The soundcard state directory is not writable: $state_dir"
  exit 1
fi

module_loaded=0
media_pid=""
timer_pid=""
timeout_dir=""
timeout_marker=""

# shellcheck disable=SC2317 # invoked by the EXIT trap
cleanup() {
  if [[ -n "$timer_pid" ]]; then
    kill "$timer_pid" 2>/dev/null || true
    wait "$timer_pid" 2>/dev/null || true
    timer_pid=""
  fi
  if [[ -n "$media_pid" ]]; then
    stop_media_process "$media_pid"
    media_pid=""
  fi
  if (( module_loaded == 1 )); then
    modprobe -r snd-aloop 2>/dev/null || true
    module_loaded=0
  fi
  if [[ -n "$timeout_dir" ]]; then
    rm -rf "$timeout_dir"
    timeout_dir=""
  fi
}

trap cleanup EXIT
trap 'exit 0' INT TERM

exec 9>"$state_dir/state.lock"
if ! flock -n 9; then
  err "Another virtual soundcard run is already active."
  exit 1
fi

if [[ -d "$SYS_MODULE_DIR/snd_aloop" ]]; then
  err "snd-aloop is already loaded; stop the other soundcard run first."
  exit 1
fi

info "Configuring virtual soundcard hw:${card_index} (${card_id})" >&2
if ! modprobe snd-aloop index="$card_index" id="$card_id" pcm_substreams=2 enable=1; then
  err "Could not load the snd-aloop kernel module."
  err "Install the module on the host (for example: sudo modprobe snd-aloop)."
  exit 1
fi
module_loaded=1

playback_device="hw:${card_index},0,0"
capture_device="hw:${card_index},1,0"
deadline=$((SECONDS + 5))
for device_node in \
  "$DEVICE_DIR/snd/pcmC${card_index}D0p" \
  "$DEVICE_DIR/snd/pcmC${card_index}D1c"; do
  while [[ ! -e "$device_node" ]]; do
    if (( SECONDS >= deadline )); then
      err "Virtual soundcard device did not appear: $device_node"
      exit 1
    fi
    sleep 0.1
  done
done

if [[ -n "$timeout_seconds" ]]; then
  timeout_dir="$(mktemp -d "${TMPDIR:-/tmp}/crowdstage-soundcard-timeout.XXXXXX")"
  timeout_marker="$timeout_dir/timed-out"
fi

info "Streaming ${wave} audio at ${frequency} Hz through virtual soundcard ${playback_device} (capture ${capture_device})"
info "Capture device for browsers: ${capture_device}"

gst_args=(
  audiotestsrc is-live=true wave="$wave" freq="$frequency" volume="$volume" '!'
  'audio/x-raw,rate=48000,channels=2' '!'
  audioconvert '!'
  audioresample '!'
  alsasink device="$playback_device" sync=false
)

gst-launch-1.0 "${gst_args[@]}" &
media_pid=$!

if [[ -n "$timeout_seconds" ]]; then
  (
    sleep "$timeout_seconds"
    if kill -0 "$media_pid" 2>/dev/null; then
      : >"$timeout_marker"
      stop_media_process "$media_pid"
    fi
  ) &
  timer_pid=$!
fi

status=0
wait "$media_pid" || status=$?
media_pid=""

if [[ -n "$timer_pid" ]]; then
  kill "$timer_pid" 2>/dev/null || true
  wait "$timer_pid" 2>/dev/null || true
  timer_pid=""
fi

timed_out=0
if [[ -n "$timeout_marker" && -f "$timeout_marker" ]]; then
  timed_out=1
fi

if [[ "$timed_out" -eq 1 && "$status" -eq 0 ]]; then
  info "Soundcard stream on ${playback_device} stopped after ${timeout_seconds}s."
  exit 0
fi

exit "$status"
