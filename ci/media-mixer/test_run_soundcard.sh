#!/usr/bin/env bash
#
# Tests for ci/media-mixer/run_soundcard.sh virtual soundcard lifecycle and
# streaming.
#
# The script is exercised with fake id, modprobe, and GStreamer commands plus
# temporary sysfs, device, and state directories, so no kernel module, root
# access, or development stand is required.

set -Eeuo pipefail

# shellcheck source=ci/lib.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/../lib.sh"

TEST_DIR="$(mktemp -d)"
readonly TEST_DIR
readonly FAKE_BIN="$TEST_DIR/bin"
readonly FAKE_MODPROBE_LOG="$TEST_DIR/modprobe.log"
readonly FAKE_GST_LOG="$TEST_DIR/gst.log"
readonly FAKE_DOCKER_LOG="$TEST_DIR/docker.log"
readonly FAKE_SYS_MODULE_DIR="$TEST_DIR/sys/module"
readonly FAKE_DEVICE_DIR="$TEST_DIR/dev"
readonly FAKE_STATE_DIR="$TEST_DIR/state"
readonly SCRIPT_OUTPUT="$TEST_DIR/output"
readonly SCRIPT_ERROR="$TEST_DIR/error"
readonly SEED_ENV="$TEST_DIR/bash_env"

cleanup() {
  # shellcheck disable=SC2317 # invoked by the EXIT trap
  rm -rf "$TEST_DIR"
}
trap cleanup EXIT

passed=0
failed=0

ok() {
  passed=$((passed + 1))
  printf 'ok - %s\n' "$*"
}

not_ok() {
  failed=$((failed + 1))
  printf 'not ok - %s\n' "$*" >&2
}

assert_contains() {
  local haystack="$1"
  local needle="$2"
  local label="$3"

  if printf '%s' "$haystack" | grep -qF -- "$needle"; then
    ok "$label"
  else
    not_ok "$label (output: $haystack)"
  fi
}

mkdir -p "$FAKE_BIN" "$FAKE_SYS_MODULE_DIR" "$FAKE_DEVICE_DIR" "$FAKE_STATE_DIR"

cat >"$FAKE_BIN/id" <<'FAKE'
#!/usr/bin/env bash
if [[ "${1:-}" == "-u" ]]; then
  printf '%s\n' "${FAKE_UID:-0}"
else
  printf '%s\n' "${FAKE_GID:-0}"
fi
FAKE
chmod +x "$FAKE_BIN/id"

cat >"$FAKE_BIN/modprobe" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$FAKE_MODPROBE_LOG"
if [[ "${1:-}" == "-r" ]]; then
  rm -rf "${FAKE_SYS_MODULE_DIR:?}/snd_aloop"
  rm -rf "${FAKE_DEVICE_DIR:?}/snd"
  exit 0
fi

index=""
for arg in "$@"; do
  case "$arg" in
    index=*) index="${arg#index=}" ;;
  esac
done
mkdir -p "$FAKE_SYS_MODULE_DIR/snd_aloop/parameters" "$FAKE_DEVICE_DIR/snd"
printf '%s\n' "$index" >"$FAKE_SYS_MODULE_DIR/snd_aloop/parameters/index"
: >"$FAKE_DEVICE_DIR/snd/pcmC${index}D0p"
: >"$FAKE_DEVICE_DIR/snd/pcmC${index}D1c"
FAKE
chmod +x "$FAKE_BIN/modprobe"

cat >"$FAKE_BIN/gst-inspect-1.0" <<'FAKE'
#!/usr/bin/env bash
exit 0
FAKE
chmod +x "$FAKE_BIN/gst-inspect-1.0"

cat >"$FAKE_BIN/gst-launch-1.0" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$FAKE_GST_LOG"
trap 'exit 0' INT TERM
end=$((SECONDS + ${FAKE_GST_SLEEP:-0}))
while (( SECONDS < end )); do
  sleep 0.1
done
exit "${FAKE_GST_EXIT:-0}"
FAKE
chmod +x "$FAKE_BIN/gst-launch-1.0"

cat >"$FAKE_BIN/docker" <<'FAKE'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$FAKE_DOCKER_LOG"
exit 0
FAKE
chmod +x "$FAKE_BIN/docker"

reset_fixture() {
  rm -rf "$FAKE_SYS_MODULE_DIR" "$FAKE_DEVICE_DIR" "$FAKE_STATE_DIR"
  mkdir -p "$FAKE_SYS_MODULE_DIR" "$FAKE_DEVICE_DIR" "$FAKE_STATE_DIR"
  : >"$FAKE_MODPROBE_LOG"
  : >"$FAKE_GST_LOG"
  : >"$FAKE_DOCKER_LOG"
  : >"$SCRIPT_OUTPUT"
  : >"$SCRIPT_ERROR"
  : >"$SEED_ENV"
}

inner_env() {
  env -i \
    BASH_ENV="$SEED_ENV" \
    PATH="$FAKE_BIN:$PATH" \
    HOME="$HOME" \
    TMPDIR="$TEST_DIR" \
    FAKE_MODPROBE_LOG="$FAKE_MODPROBE_LOG" \
    FAKE_GST_LOG="$FAKE_GST_LOG" \
    FAKE_DOCKER_LOG="$FAKE_DOCKER_LOG" \
    FAKE_SYS_MODULE_DIR="$FAKE_SYS_MODULE_DIR" \
    FAKE_DEVICE_DIR="$FAKE_DEVICE_DIR" \
    FAKE_UID="${FAKE_UID:-0}" \
    FAKE_GID="${FAKE_GID:-0}" \
    FAKE_GST_SLEEP="${FAKE_GST_SLEEP:-10}" \
    FAKE_GST_EXIT="${FAKE_GST_EXIT:-0}" \
    MEDIA_MIXER_SOUNDCARD_IN_CONTAINER=1 \
    MEDIA_MIXER_SOUNDCARD_STATE_DIR="$FAKE_STATE_DIR" \
    MEDIA_MIXER_SOUNDCARD_SYS_MODULE_DIR="$FAKE_SYS_MODULE_DIR" \
    MEDIA_MIXER_SOUNDCARD_DEVICE_DIR="$FAKE_DEVICE_DIR" \
    "$@"
}

run_inner() {
  local rc=0
  inner_env bash "$MEDIA_MIXER_DIR/run_soundcard.sh" "$@" \
    >"$SCRIPT_OUTPUT" 2>"$SCRIPT_ERROR" || rc=$?
  return "$rc"
}

run_host() {
  local rc=0
  env -i \
    PATH="$FAKE_BIN:$PATH" \
    HOME="$HOME" \
    FAKE_DOCKER_LOG="$FAKE_DOCKER_LOG" \
    FAKE_UID=0 \
    FAKE_GID=0 \
    MEDIA_MIXER_SOUNDCARD_CARD_INDEX=20 \
    MEDIA_MIXER_SOUNDCARD_STATE_DIR="$TEST_DIR/host-state" \
    bash "$MEDIA_MIXER_DIR/run_soundcard.sh" "$@" >"$SCRIPT_OUTPUT" 2>"$SCRIPT_ERROR" || rc=$?
  return "$rc"
}

reset_fixture
run_inner --wave sine --frequency 660 3
modprobe_log="$(cat "$FAKE_MODPROBE_LOG")"
gst_log="$(cat "$FAKE_GST_LOG")"
assert_contains "$modprobe_log" "snd-aloop index=16 id=CrowdStageSound pcm_substreams=2 enable=1" \
  "the loopback soundcard is configured"
assert_contains "$gst_log" "wave=sine" "the configured audio wave is used"
assert_contains "$gst_log" "freq=660" "the configured audio frequency is used"
assert_contains "$gst_log" 'alsasink device=hw:16,0,0' \
  "the tone is streamed through the virtual soundcard"
assert_contains "$(cat "$SCRIPT_OUTPUT")" "stopped after 3s" \
  "the optional timeout stops the soundcard stream"
assert_contains "$modprobe_log" "-r snd-aloop" \
  "the last run removes the loopback soundcard module"
if [[ ! -e "$FAKE_DEVICE_DIR/snd/pcmC16D0p" ]]; then
  ok "the virtual soundcard device is removed on exit"
else
  not_ok "the virtual soundcard device should be removed on exit"
fi

reset_fixture
printf 'RANDOM=7\n' >"$SEED_ENV"
run_inner 1
first_wave="$(grep -o 'wave=[^ ]*' "$FAKE_GST_LOG" | head -n1 | cut -d= -f2)"
reset_fixture
printf 'RANDOM=7\n' >"$SEED_ENV"
run_inner 1
second_wave="$(grep -o 'wave=[^ ]*' "$FAKE_GST_LOG" | head -n1 | cut -d= -f2)"
if [[ -n "$first_wave" && "$first_wave" == "$second_wave" ]]; then
  ok "the same random seed selects the same audio wave"
else
  not_ok "the same random seed should select the same audio wave ('$first_wave' vs '$second_wave')"
fi

reset_fixture
inner_env env MEDIA_MIXER_SOUNDCARD_WAVE=square \
  bash "$MEDIA_MIXER_DIR/run_soundcard.sh" --wave triangle 1 \
  >"$SCRIPT_OUTPUT" 2>"$SCRIPT_ERROR" || true
assert_contains "$(cat "$FAKE_GST_LOG")" "wave=triangle" \
  "the --wave option overrides the environment default"

reset_fixture
if run_inner --wave sine --wave triangle 1; then
  not_ok "a duplicate audio wave should fail"
else
  assert_contains "$(cat "$SCRIPT_ERROR")" "provided more than once" \
    "a duplicate audio wave is rejected"
fi

reset_fixture
if run_inner --wave not-a-wave 1; then
  not_ok "an unsupported audio wave should fail"
else
  assert_contains "$(cat "$SCRIPT_ERROR")" "Unsupported audiotestsrc wave" \
    "an unsupported audio wave reports a clear error"
  if [[ ! -s "$FAKE_MODPROBE_LOG" ]]; then
    ok "an unsupported audio wave fails before configuring the soundcard"
  else
    not_ok "an unsupported audio wave should not configure the soundcard"
  fi
fi

if run_inner --frequency fast 1; then
  not_ok "an invalid frequency should fail"
else
  assert_contains "$(cat "$SCRIPT_ERROR")" "Invalid audio frequency" \
    "an invalid frequency is rejected"
fi

if run_inner --frequency 660 --frequency 880 1; then
  not_ok "a duplicate frequency should fail"
else
  assert_contains "$(cat "$SCRIPT_ERROR")" "Frequency was provided more than once" \
    "a duplicate frequency is rejected"
fi

if run_inner 1 2; then
  not_ok "a duplicate timeout should fail"
else
  assert_contains "$(cat "$SCRIPT_ERROR")" "provided more than once" \
    "a duplicate timeout is rejected"
fi

if run_inner --unknown; then
  not_ok "an unknown argument should fail"
else
  assert_contains "$(cat "$SCRIPT_ERROR")" "Unknown argument" \
    "an unknown argument is rejected"
fi

reset_fixture
FAKE_UID=1000
if run_inner --wave sine 1; then
  not_ok "a non-root invocation should fail"
else
  assert_contains "$(cat "$SCRIPT_ERROR")" "must run as root" \
    "a non-root invocation reports the required privilege"
fi
FAKE_UID=0

reset_fixture
run_host --wave triangle 5
docker_log="$(cat "$FAKE_DOCKER_LOG")"
assert_contains "$docker_log" "run --rm --init --privileged --network none --user 0" \
  "host execution runs the soundcard in a privileged container"
assert_contains "$docker_log" "source=/lib/modules,target=/lib/modules,readonly" \
  "the host kernel modules are mounted"
assert_contains "$docker_log" "source=/dev,target=/dev" \
  "the host devices are mounted"
assert_contains "$docker_log" "source=$REPO_ROOT,target=/src,readonly" \
  "the repository is mounted"
assert_contains "$docker_log" "target=/run/crowdstage-soundcard-runs" \
  "the soundcard coordination directory is mounted"
assert_contains "$docker_log" "/src/ci/media-mixer/run_soundcard.sh --wave triangle --frequency 440 5" \
  "the script path, wave, and timeout are forwarded"

printf '\n%d passed, %d failed\n' "$passed" "$failed"
exit "$failed"
