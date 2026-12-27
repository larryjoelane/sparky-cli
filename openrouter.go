package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// OpenRouter sessions run the Pi agent. Pi has no limits of its own, so it runs
// in a container that sees the chosen folder and nothing else of this computer.
const openRouterAgent = "OpenRouter (Pi)"

//go:embed sandbox
var sandboxFS embed.FS

const (
	loginTTL     = 10 * time.Minute // OpenRouter's codes last as long
	newKeyLimit  = "10"             // US dollars; prefilled, the user can change it on OpenRouter's page
	newKeyExpiry = "30-days"
)

// OrKey is a saved OpenRouter key. The key itself never leaves the backend.
type OrKey struct {
	ID     string `json:"id"`
	Label  string `json:"label"`  // masked key
	Sealed []byte `json:"sealed"` // see sealSecret
}

type orLogin struct {
	verifier string
	started  time.Time
	keyID    string
	err      string
}

// Replaced in test builds with -ldflags "-X main.openRouterURL=...".
var openRouterURL = "https://openrouter.ai"

type OpenRouter struct {
	base   string
	mu     sync.Mutex
	logins map[string]*orLogin // by state
}

func NewOpenRouter() *OpenRouter {
	return &OpenRouter{base: openRouterURL, logins: map[string]*orLogin{}}
}

func randomHex(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

func keysFile() string { return filepath.Join(filepath.Dir(cfgPath), "openrouter-keys.json") }

func (o *OpenRouter) load() ([]OrKey, error) {
	list := []OrKey{}
	b, err := os.ReadFile(keysFile())
	if errors.Is(err, os.ErrNotExist) {
		return list, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &list); err != nil {
		return nil, fmt.Errorf("%s: %w", keysFile(), err)
	}
	return list, nil
}

func (o *OpenRouter) store(list []OrKey) error {
	b, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(keysFile()), 0o755); err != nil {
		return err
	}
	tmp := keysFile() + "." + randomHex(4) + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	defer os.Remove(tmp) // no-op once renamed
	return os.Rename(tmp, keysFile())
}

// Save keeps a key and returns its id. A key that is already saved is reused.
func (o *OpenRouter) Save(secret string) (string, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	list, err := o.load()
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(secret))
	id := hex.EncodeToString(sum[:8])
	for _, k := range list {
		if k.ID == id {
			return id, nil
		}
	}
	sealed, err := sealSecret([]byte(secret))
	if err != nil {
		return "", fmt.Errorf("could not encrypt the key: %w", err)
	}
	label := "…" + secret[max(0, len(secret)-4):]
	return id, o.store(append(list, OrKey{ID: id, Label: label, Sealed: sealed}))
}

func (o *OpenRouter) Secret(id string) (string, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	list, err := o.load()
	if err != nil {
		return "", err
	}
	for _, k := range list {
		if k.ID == id {
			b, err := openSecret(k.Sealed)
			if err != nil {
				return "", fmt.Errorf("could not decrypt the key: %w", err)
			}
			return string(b), nil
		}
	}
	return "", errors.New("this OpenRouter key is no longer saved")
}

func (o *OpenRouter) Remove(id string) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	list, err := o.load()
	if err != nil {
		return err
	}
	for i := range list {
		if list[i].ID == id {
			return o.store(append(list[:i], list[i+1:]...))
		}
	}
	return nil
}

type keyInfo struct {
	Limit     *float64 `json:"limit"`
	Remaining *float64 `json:"limit_remaining"`
	Expires   string   `json:"expires_at"`
}

var errKeyRejected = errors.New("OpenRouter does not accept this key")

// Check asks OpenRouter about a key.
func (o *OpenRouter) Check(ctx context.Context, secret string) (keyInfo, error) {
	var out struct{ Data keyInfo }
	req, err := http.NewRequestWithContext(ctx, "GET", o.base+"/api/v1/key", nil)
	if err != nil {
		return out.Data, err
	}
	req.Header.Set("Authorization", "Bearer "+secret)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return out.Data, fmt.Errorf("could not reach OpenRouter: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden {
		return out.Data, errKeyRejected
	}
	if res.StatusCode != http.StatusOK {
		return out.Data, fmt.Errorf("OpenRouter answered %s", res.Status)
	}
	return out.Data, json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out)
}

type keyView struct {
	ID        string   `json:"id"`
	Label     string   `json:"label"`
	Status    string   `json:"status"` // "ok", "rejected", or "unknown" when OpenRouter can't be asked
	Limit     *float64 `json:"limit"`
	Remaining *float64 `json:"remaining"`
	Expires   string   `json:"expires,omitempty"`
}

// List returns the saved keys, without their secrets, and what is left on each.
func (o *OpenRouter) List(ctx context.Context) ([]keyView, error) {
	o.mu.Lock()
	list, err := o.load()
	o.mu.Unlock()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	out := make([]keyView, len(list))
	var wg sync.WaitGroup
	for i, k := range list {
		out[i] = keyView{ID: k.ID, Label: k.Label, Status: "unknown"}
		wg.Add(1)
		go func() {
			defer wg.Done()
			secret, err := openSecret(k.Sealed)
			if err != nil {
				return
			}
			info, err := o.Check(ctx, string(secret))
			if err == nil {
				out[i].Status, out[i].Limit, out[i].Remaining, out[i].Expires = "ok", info.Limit, info.Remaining, info.Expires
			} else if errors.Is(err, errKeyRejected) {
				out[i].Status = "rejected"
			}
		}()
	}
	wg.Wait()
	return out, nil
}

// StartLogin returns OpenRouter's page for creating a key, where the user sets
// its budget and expiry, and the state that identifies this login.
func (o *OpenRouter) StartLogin(port string) (page, state string) {
	verifier := randomHex(32)
	state = randomHex(16)
	o.mu.Lock()
	for s, l := range o.logins {
		if time.Since(l.started) > loginTTL {
			delete(o.logins, s)
		}
	}
	o.logins[state] = &orLogin{verifier: verifier, started: time.Now()}
	o.mu.Unlock()
	sum := sha256.Sum256([]byte(verifier))
	q := url.Values{
		"callback_url":          {"http://localhost:" + port + "/openrouter/callback"},
		"code_challenge":        {base64.RawURLEncoding.EncodeToString(sum[:])},
		"code_challenge_method": {"S256"},
		"state":                 {state},
		"key_label":             {"Sparky Terminal"},
		"limit":                 {newKeyLimit},
		"expiration":            {newKeyExpiry},
	}
	return o.base + "/auth?" + q.Encode(), state
}

// LoginStatus reports a login as pending, done with the id of the saved key, or failed.
func (o *OpenRouter) LoginStatus(state string) map[string]any {
	o.mu.Lock()
	defer o.mu.Unlock()
	l := o.logins[state]
	switch {
	case l == nil || l.keyID == "" && l.err == "" && time.Since(l.started) > loginTTL:
		return map[string]any{"error": "the OpenRouter login expired"}
	case l.err != "":
		return map[string]any{"error": l.err}
	}
	return map[string]any{"key": l.keyID}
}

// Callback receives the browser after the user approved. It can't require
// Sparky's cookie, because the login happens in the user's own browser. The
// unguessable state takes its place and is accepted once.
func (o *OpenRouter) Callback(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	o.mu.Lock()
	l := o.logins[q.Get("state")]
	verifier := ""
	if l != nil && time.Since(l.started) <= loginTTL {
		verifier, l.verifier = l.verifier, ""
	}
	o.mu.Unlock()
	if verifier == "" || q.Get("code") == "" {
		callbackPage(w, http.StatusBadRequest, "No key was added", "The login was cancelled, has expired, or was already used. Start again in Sparky.")
		return
	}
	id, err := o.exchange(r.Context(), q.Get("code"), verifier)
	o.mu.Lock()
	if err != nil {
		l.err = err.Error()
	} else {
		l.keyID = id
	}
	o.mu.Unlock()
	if err != nil {
		callbackPage(w, http.StatusBadGateway, "No key was added", err.Error())
		return
	}
	callbackPage(w, http.StatusOK, "Key added", "You can close this page and go back to Sparky.")
}

func (o *OpenRouter) exchange(ctx context.Context, code, verifier string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	body, _ := json.Marshal(map[string]string{"code": code, "code_verifier": verifier, "code_challenge_method": "S256"})
	req, err := http.NewRequestWithContext(ctx, "POST", o.base+"/api/v1/auth/keys", bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return "", errors.New("could not reach OpenRouter")
	}
	defer res.Body.Close()
	var out struct{ Key string }
	if json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&out); res.StatusCode != http.StatusOK || out.Key == "" {
		return "", fmt.Errorf("OpenRouter did not issue a key (%s)", res.Status)
	}
	return o.Save(out.Key)
}

func callbackPage(w http.ResponseWriter, code int, title, text string) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.WriteHeader(code)
	fmt.Fprintf(w, `<!DOCTYPE html><meta charset="utf-8"><title>Sparky Terminal</title><body style="font:16px system-ui;margin:20vh auto;max-width:30em;text-align:center"><h1>%s</h1><p>%s</p>`,
		html.EscapeString(title), html.EscapeString(text))
}

/* ---------------- sandbox ---------------- */

// sandboxStart prepares a container for Pi in dir. It returns the command that
// starts it, the environment that command needs, and a function that ends the
// container, which would otherwise outlive a closed terminal.
func sandboxStart(dir, secret string, resume bool) (cmdline string, env []string, end func(), err error) {
	docker, err := exec.LookPath("docker")
	if err != nil {
		return "", nil, nil, errors.New("OpenRouter sessions run in a sandbox that needs Docker. Install Docker Desktop and try again")
	}
	// The build context holds only these files. The tag follows their contents, so a change is rebuilt.
	build := filepath.Join(filepath.Dir(cfgPath), "sandbox")
	if err := os.MkdirAll(build, 0o755); err != nil {
		return "", nil, nil, err
	}
	sum := sha256.New()
	for _, f := range []string{"Dockerfile", mediaCommandName, "SKILL.md"} {
		text, err := sandboxFS.ReadFile("sandbox/" + f)
		if err != nil {
			return "", nil, nil, err
		}
		text = bytes.ReplaceAll(text, []byte("\r\n"), []byte("\n")) // depends on how git checked it out
		if err := os.WriteFile(filepath.Join(build, f), text, 0o644); err != nil {
			return "", nil, nil, err
		}
		sum.Write(text)
	}
	tag := sum.Sum(nil)
	name := "sparky-pi-" + randomHex(6)
	env = []string{
		"OPENROUTER_API_KEY=" + secret,
		"SPARKY_DOCKER=" + docker,
		"SPARKY_BUILD=" + build,
		"SPARKY_IMAGE=sparky-pi:" + hex.EncodeToString(tag[:6]),
		"SPARKY_NAME=" + name,
		"SPARKY_MOUNT=" + dir + ":/workspace",
		"SPARKY_STATE=" + sandboxVolume(dir) + ":/home/node/.pi/agent",
		"SPARKY_RESUME=",
	}
	if resume {
		env[len(env)-1] += "--continue"
	}
	return sandboxCommand(), env, func() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, docker, "rm", "-f", name)
		hideWindow(cmd)
		cmd.Run() // fails if the container is already gone
	}, nil
}

// sandboxVolume names the volume with Pi's settings and conversations. Each
// folder has its own, so a session can't read what was said in another folder.
func sandboxVolume(dir string) string {
	dir = filepath.Clean(dir)
	if runtime.GOOS == "windows" {
		dir = strings.ToLower(dir)
	}
	sum := sha256.Sum256([]byte(dir))
	return "sparky-pi-" + hex.EncodeToString(sum[:8])
}
