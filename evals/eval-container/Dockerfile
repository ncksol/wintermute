# Eval container base: Debian 12 + Node 22 + the Copilot App's runtime libraries + xvfb.
# Same package set as the tested local runs (route-selfhost.md). The App itself is
# NOT in this image: each run downloads the pinned .deb, checks it, and deletes it.
# To update the base, inspect the chosen tag with `docker buildx imagetools inspect`
# and replace the tag and pinned image index digest as needed.
FROM mcr.microsoft.com/devcontainers/javascript-node:22-bookworm@sha256:48796309693b0f696394668b323afb5fb0b6907d31e20e1f8db19488659d4f65

# The runner VM allows Internet egress on TCP 443 only, so apt must use HTTPS.
RUN find /etc/apt -name '*.sources' -o -name '*.list' | xargs -r sed -i 's|http://|https://|g' \
 && apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
    libwebkit2gtk-4.1-0 libgtk-3-0 libayatana-appindicator3-1 libatomic1 \
    xvfb xauth dbus-x11 ca-certificates curl zstd \
 && rm -rf /var/lib/apt/lists/*
