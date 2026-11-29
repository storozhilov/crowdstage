#!/usr/bin/env bash
#
# Ensure the host kernel modules required by the media end-to-end tests.
#
# Installs the kernel headers and v4l2loopback DKMS module used by the virtual
# camera harness, and installs snd-aloop when a versioned linux-modules-extra
# package is available. Some CI kernels already provide snd-aloop or do not
# publish a matching extra-modules package; in that case the script reports a
# warning and lets the soundcard-backed tests use their fallback path.

set -Eeuo pipefail

# shellcheck source=ci/lib.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/lib.sh"

KERNEL_RELEASE="$(uname -r)"
readonly KERNEL_RELEASE

require_command sudo
require_command apt-get
require_command apt-cache
require_command modinfo

info "Installing kernel headers and v4l2loopback for ${KERNEL_RELEASE}"
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  "linux-headers-${KERNEL_RELEASE}" \
  v4l2loopback-dkms

if ! modinfo snd-aloop >/dev/null 2>&1 \
  && apt-cache show "linux-modules-extra-${KERNEL_RELEASE}" >/dev/null 2>&1; then
  info "Installing linux-modules-extra-${KERNEL_RELEASE} for snd-aloop"
  sudo apt-get install -y --no-install-recommends \
    "linux-modules-extra-${KERNEL_RELEASE}"
fi

if modinfo snd-aloop >/dev/null 2>&1; then
  info "snd-aloop kernel module is available."
else
  printf '::warning::snd-aloop kernel module is unavailable; soundcard-backed tests will use the fallback path.\n'
fi
