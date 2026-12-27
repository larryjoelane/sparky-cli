//go:build !windows

package main

// There is no key store that every system has, so the file's permissions, which
// allow only its owner, protect the key.
func sealSecret(b []byte) ([]byte, error) { return b, nil }
func openSecret(b []byte) ([]byte, error) { return b, nil }

// Everything variable comes from the environment, never from the script's text,
// so a folder name can't be run as a command.
const sandboxScript = `d=$SPARKY_DOCKER
"$d" info >/dev/null 2>&1 || { echo "Docker is not running. Start it, then press Enter."; exit 1; }
"$d" image inspect "$SPARKY_IMAGE" >/dev/null 2>&1 || {
  echo "Building the sandbox. This happens once and can take a few minutes..."
  "$d" build -t "$SPARKY_IMAGE" "$SPARKY_BUILD" || exit 1
}
exec "$d" run --rm -it --init --name "$SPARKY_NAME" --cap-drop ALL --security-opt no-new-privileges -e OPENROUTER_API_KEY -e SPARKY_MEDIA_URL -e SPARKY_MEDIA_PASS -e TERM=xterm-256color -e COLORTERM=truecolor -v "$SPARKY_MOUNT" -v "$SPARKY_STATE" "$SPARKY_IMAGE" pi $SPARKY_SKILL $SPARKY_RESUME`

func sandboxCommand() string { return "/bin/sh -c '" + sandboxScript + "'" }
