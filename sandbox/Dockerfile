# The sandbox OpenRouter (Pi) sessions run in. Sparky mounts only the chosen folder, at /workspace.
FROM node:24-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates curl fd-find git jq python3 ripgrep \
  && ln -s /usr/bin/fdfind /usr/local/bin/fd \
  && rm -rf /var/lib/apt/lists/*
RUN npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.11.0
# Lets Pi ask Sparky for images.
COPY --chmod=755 sparky-media /usr/local/bin/sparky-media
COPY SKILL.md /opt/sparky-media/SKILL.md
# A new volume mounted here copies this owner, so Pi can write to it without being root.
RUN mkdir -p /home/node/.pi/agent && chown -R node:node /home/node/.pi \
  && git config --system --add safe.directory /workspace
USER node
WORKDIR /workspace
