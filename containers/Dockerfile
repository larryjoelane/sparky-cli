# A throwaway machine for testing autonomous agents. Build it from the repo root:
#   node containers/run.mjs build
# Agent settings are not copied in; run.mjs mounts them read-only.

FROM golang:1.26-bookworm AS sparky
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -tags headless -trimpath -ldflags="-s -w" -o /sparky .

# Only built by "run.mjs check": Sparky's tests on Linux.
FROM sparky AS sparky-test
CMD ["go", "test", "-count=1", "-tags", "headless", "./..."]

# containers/base, which run.mjs builds first.
FROM sparky-test-base
ARG CLAUDE_VERSION=2.1.357
RUN npm install -g "@anthropic-ai/claude-code@${CLAUDE_VERSION}"
COPY --from=sparky /sparky /usr/local/bin/sparky
COPY containers/setup.sh containers/setup-repo.sh containers/setup-agent.sh containers/setup-look.sh containers/managed-settings.mjs containers/tests /opt/harness/
COPY containers/sample-app /opt/sample-app
# Windows checkouts may have CRLF line endings, which bash can't run.
RUN sed -i 's/\r$//' /opt/harness/*.sh && chmod 755 /opt/harness/*.sh \
  && mkdir -p /workspace && chown node:node /workspace
ENV DISABLE_AUTOUPDATER=1
USER node
WORKDIR /workspace
