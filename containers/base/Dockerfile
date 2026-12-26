# The machine that tests run on, for agents, GitHub checks and local runs alike:
# Node, a browser that draws WebGL without a graphics card, git, gh and gitleaks.
# Contains nothing private.
# Node 22 by default, because Stryker's TAP runner miscounts on Node 24. A project
# that needs Node 26 says so in its .node-version file.
FROM node:26-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS node26
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
ARG GH_VERSION=2.108.0
ARG GH_SHA256=09e70fd99387e52be0194131aafbac111d3404970ccc0a936f77654bba5f691e
ARG GITLEAKS_VERSION=8.30.1
ARG GITLEAKS_SHA256=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb
RUN apt-get update \
  && apt-get install -y --no-install-recommends bash ca-certificates chromium curl fonts-liberation git jq libatomic1 procps python3 ripgrep \
  && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/gh.tgz "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_amd64.tar.gz" \
  && echo "${GH_SHA256}  /tmp/gh.tgz" | sha256sum -c - \
  && tar -xzf /tmp/gh.tgz -C /usr/local/bin --strip-components=2 "gh_${GH_VERSION}_linux_amd64/bin/gh" \
  && curl -fsSL -o /tmp/gitleaks.tgz "https://github.com/gitleaks/gitleaks/releases/download/v${GITLEAKS_VERSION}/gitleaks_${GITLEAKS_VERSION}_linux_x64.tar.gz" \
  && echo "${GITLEAKS_SHA256}  /tmp/gitleaks.tgz" | sha256sum -c - \
  && tar -xzf /tmp/gitleaks.tgz -C /usr/local/bin gitleaks \
  && rm /tmp/gh.tgz /tmp/gitleaks.tgz
COPY --from=node26 /usr/local/bin/node /opt/node-26/bin/node
COPY --from=node26 /usr/local/lib/node_modules /opt/node-26/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /opt/node-26/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /opt/node-26/bin/npx
COPY test-chrome /usr/local/bin/test-chrome
RUN sed -i 's/\r$//' /usr/local/bin/test-chrome && chmod 755 /usr/local/bin/test-chrome
# The release gate then accepts browser tests without the drawing comparisons.
ENV BROWSER_PATH=/usr/local/bin/test-chrome RELEASE_GATE_NO_GRAPHICS=1
