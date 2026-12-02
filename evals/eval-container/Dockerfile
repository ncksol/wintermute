# Eval container base: Debian 12 + Node 22 + the Copilot App's runtime libraries + xvfb.
# Same package set as the tested local runs (route-selfhost.md). The App itself is
# NOT in this image: each run downloads the pinned .deb, checks it, and deletes it.
FROM mcr.microsoft.com/devcontainers/javascript-node:22-bookworm

# The runner VM allows Internet egress on TCP 443 only, so apt must use HTTPS.
RUN find /etc/apt -name '*.sources' -o -name '*.list' | xargs -r sed -i 's|http://|https://|g' \
 && apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends \
    libwebkit2gtk-4.1-0 libgtk-3-0 libayatana-appindicator3-1 libatomic1 \
    xvfb xauth dbus-x11 ca-certificates curl zstd \
 && rm -rf /var/lib/apt/lists/*
