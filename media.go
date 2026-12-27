package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
)

// Image models can't run an agent, but agents can ask Sparky for an image. Sparky
// calls OpenRouter with the user's key, so the agent never sees that key. Each
// session gets a pass that works for nothing else and ends with the session.

type MediaConfig struct {
	Key    string   `json:"key"`    // id of the saved OpenRouter key that pays, "" turns images off
	Models []string `json:"models"` // the models agents may use; the first is the default
	Limit  float64  `json:"limit"`  // US dollars for each session
}

func defaultMedia() MediaConfig {
	return MediaConfig{Models: []string{"black-forest-labs/flux-3-image-klein"}, Limit: 1}
}

func mediaConfig() MediaConfig {
	cfgMu.Lock()
	defer cfgMu.Unlock()
	return cfg.Media
}

type mediaPass struct {
	agent, folder string

	mu      sync.Mutex // held during a request, so that two at once can't both pass the limit
	spent   float64
	unknown bool // a request may have been charged without Sparky learning the cost
}

type Media struct {
	router *OpenRouter
	mu     sync.Mutex
	passes map[string]*mediaPass
}

func NewMedia(router *OpenRouter) *Media {
	return &Media{router: router, passes: map[string]*mediaPass{}}
}

// Issue makes the pass of a new session. The returned function ends it.
func (m *Media) Issue(agent, folder string) (pass string, revoke func()) {
	pass = randomHex(16)
	m.mu.Lock()
	defer m.mu.Unlock()
	m.passes[pass] = &mediaPass{agent: agent, folder: folder}
	return pass, func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		delete(m.passes, pass)
	}
}

type imageRequest struct {
	Model  string `json:"model"`
	Prompt string `json:"prompt"`
	Aspect string `json:"aspect_ratio,omitempty"`
	Size   string `json:"resolution,omitempty"`
	Format string `json:"output_format,omitempty"`
}

type imageReply struct {
	Model string  `json:"model"`
	Image []byte  `json:"image"`
	Type  string  `json:"type"`
	Cost  float64 `json:"cost"`
	Spent float64 `json:"spent"` // by this session, including this image
	Limit float64 `json:"limit"`
	Note  string  `json:"note,omitempty"`
}

type modelsReply struct {
	Models []string `json:"models"`
	Spent  float64  `json:"spent"`
	Limit  float64  `json:"limit"`
}

// ServeHTTP answers sessions. It needs their pass instead of the window's cookie.
func (m *Media) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	m.mu.Lock()
	pass := m.passes[strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")]
	m.mu.Unlock()
	if pass == nil {
		http.Error(w, "this pass is not valid. It ends with the Sparky session it was made for", http.StatusForbidden)
		return
	}
	set := mediaConfig()
	if set.Key == "" {
		http.Error(w, "images are turned off. The user can turn them on in Sparky, under + and Image Models", http.StatusForbidden)
		return
	}
	switch r.Method + " " + r.URL.Path {
	case "GET /media/models":
		pass.mu.Lock()
		defer pass.mu.Unlock()
		writeJSON(w, modelsReply{set.Models, pass.spent, set.Limit})
	case "POST /media/image":
		var req imageRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(&req); err != nil {
			httpErr(w, err)
			return
		}
		reply, err := m.image(r.Context(), pass, set, req)
		if err != nil {
			httpErr(w, err)
			return
		}
		writeJSON(w, reply)
	default:
		http.NotFound(w, r)
	}
}

func (m *Media) image(ctx context.Context, pass *mediaPass, set MediaConfig, req imageRequest) (imageReply, error) {
	if req.Model == "" {
		req.Model = set.Models[0]
	}
	if !slices.Contains(set.Models, req.Model) {
		return imageReply{}, fmt.Errorf("the user has not allowed %s. Allowed: %s", req.Model, strings.Join(set.Models, ", "))
	}
	if strings.TrimSpace(req.Prompt) == "" {
		return imageReply{}, errors.New("describe the image")
	}
	secret, err := m.router.Secret(set.Key)
	if err != nil {
		return imageReply{}, err
	}

	pass.mu.Lock()
	defer pass.mu.Unlock()
	if pass.unknown {
		return imageReply{}, errors.New("the cost of an earlier request is unknown, so the spending limit can't be checked. The user can start a new session to continue")
	}
	if pass.spent >= set.Limit {
		return imageReply{}, fmt.Errorf("this session has reached its limit: $%.4f of $%.2f", pass.spent, set.Limit)
	}
	got, err := m.router.Image(ctx, secret, req)
	if errors.Is(err, errCostUnknown) {
		pass.unknown = true
		recordMedia(pass, req.Model, nil)
	}
	if err != nil {
		return imageReply{}, err
	}
	pass.spent += got.Cost
	got.Model, got.Spent, got.Limit = req.Model, pass.spent, set.Limit
	if err := recordMedia(pass, req.Model, &got.Cost); err != nil {
		got.Note = "Sparky could not record this cost: " + err.Error()
	}
	return got, nil
}

func mediaUsageFile() string { return filepath.Join(contextDir(), "media-usage.jsonl") }

var mediaUsageMu sync.Mutex

// recordMedia adds a line to the list of what images cost. A nil cost is unknown.
func recordMedia(pass *mediaPass, model string, cost *float64) error {
	line, err := json.Marshal(map[string]any{
		"time": time.Now().UTC().Format(time.RFC3339), "agent": pass.agent, "folder": pass.folder,
		"model": model, "cost": cost, "source": "OpenRouter",
	})
	if err != nil {
		return err
	}
	mediaUsageMu.Lock()
	defer mediaUsageMu.Unlock()
	f, err := os.OpenFile(mediaUsageFile(), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(append(line, '\n'))
	return errors.Join(err, f.Close())
}

/* ---------------- OpenRouter's image API ---------------- */

var errCostUnknown = errors.New("the answer from OpenRouter was lost, so it is not known if the image was charged")

// Image makes one image. OpenRouter doesn't charge for requests that it answers with an error.
func (o *OpenRouter) Image(ctx context.Context, secret string, req imageRequest) (imageReply, error) {
	var none imageReply
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	body, err := json.Marshal(req)
	if err != nil {
		return none, err
	}
	r, err := http.NewRequestWithContext(ctx, "POST", o.base+"/api/v1/images", bytes.NewReader(body))
	if err != nil {
		return none, err
	}
	r.Header.Set("Authorization", "Bearer "+secret)
	r.Header.Set("Content-Type", "application/json")
	res, err := http.DefaultClient.Do(r)
	var opErr *net.OpError
	if errors.As(err, &opErr) && opErr.Op == "dial" {
		return none, errors.New("could not reach OpenRouter")
	}
	if err != nil {
		return none, errCostUnknown
	}
	defer res.Body.Close()
	var out struct {
		Data []struct {
			Image []byte `json:"b64_json"`
			Type  string `json:"media_type"`
		}
		Usage struct{ Cost *float64 }
		Error struct{ Message string }
	}
	err = json.NewDecoder(io.LimitReader(res.Body, 128<<20)).Decode(&out)
	if res.StatusCode != http.StatusOK {
		return none, fmt.Errorf("OpenRouter answered %s. %s", res.Status, out.Error.Message)
	}
	if err != nil || out.Usage.Cost == nil || len(out.Data) == 0 || len(out.Data[0].Image) == 0 {
		return none, errCostUnknown
	}
	img := out.Data[0]
	if img.Type == "" {
		img.Type = http.DetectContentType(img.Image)
	}
	return imageReply{Image: img.Image, Type: img.Type, Cost: *out.Usage.Cost}, nil
}

// ImageModels lists the ids of every image model on OpenRouter.
func (o *OpenRouter) ImageModels(ctx context.Context) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "GET", o.base+"/api/v1/images/models", nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("could not reach OpenRouter: %w", err)
	}
	defer res.Body.Close()
	var out struct{ Data []struct{ ID string } }
	if err := json.NewDecoder(io.LimitReader(res.Body, 16<<20)).Decode(&out); err != nil || res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("OpenRouter did not list its image models (%s)", res.Status)
	}
	ids := []string{}
	for _, d := range out.Data {
		ids = append(ids, d.ID)
	}
	return ids, nil
}

/* ---------------- settings ---------------- */

// Configure checks and saves the user's choices, and tells the agents about the command.
func (m *Media) Configure(ctx context.Context, set MediaConfig) error {
	if set.Key != "" {
		if _, err := m.router.Secret(set.Key); err != nil {
			return err
		}
	}
	if set.Limit <= 0 {
		return errors.New("the limit must be more than $0")
	}
	models := []string{}
	for _, id := range set.Models {
		if id = strings.TrimSpace(id); id != "" && !slices.Contains(models, id) {
			models = append(models, id)
		}
	}
	if len(models) == 0 {
		return errors.New("allow at least one model")
	}
	if !slices.Equal(models, mediaConfig().Models) {
		known, err := m.router.ImageModels(ctx)
		if err != nil {
			return err
		}
		for _, id := range models {
			if !slices.Contains(known, id) {
				return fmt.Errorf("%s is not an image model on OpenRouter", id)
			}
		}
	}
	set.Models = models
	if err := writeMediaSkills(set.Key != ""); err != nil {
		return err
	}
	cfgMu.Lock()
	defer cfgMu.Unlock()
	cfg.Media = set
	saveConfig()
	return nil
}

const skillMark = "Written by Sparky"

// writeMediaSkills tells Claude and Antigravity about the command, or removes that again.
// Agents that aren't installed are skipped, and so are files that Sparky didn't write.
func writeMediaSkills(on bool) error {
	text, err := sandboxFS.ReadFile("sandbox/SKILL.md")
	if err != nil {
		return err
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	for _, agent := range []string{filepath.Join(home, ".claude"), filepath.Join(home, ".gemini", "config")} {
		if st, err := os.Stat(agent); err != nil || !st.IsDir() {
			continue
		}
		dir := filepath.Join(agent, "skills", mediaCommandName)
		file := filepath.Join(dir, "SKILL.md")
		old, err := os.ReadFile(file)
		if err == nil && !bytes.Contains(old, []byte(skillMark)) {
			continue
		}
		if !on {
			if err == nil {
				os.Remove(file)
				os.Remove(dir) // only succeeds when nothing else is in it
			}
			continue
		}
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(file, text, 0o644); err != nil {
			return err
		}
	}
	return nil
}

/* ---------------- what a session gets ---------------- */

// mediaEnv lets a session on this computer use the command.
func mediaEnv(port, pass string) []string {
	env := []string{"SPARKY_MEDIA_URL=http://127.0.0.1:" + port, "SPARKY_MEDIA_PASS=" + pass}
	if dir, err := installMediaCommand(); err == nil {
		env = append(env, "PATH="+dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	}
	return env
}

// mediaSandboxEnv is the same for a container, which has its own copy of the command.
func mediaSandboxEnv(port, pass string) []string {
	skill := ""
	if mediaConfig().Key != "" {
		skill = "--skill /opt/sparky-media"
	}
	return []string{"SPARKY_MEDIA_URL=http://host.docker.internal:" + port, "SPARKY_MEDIA_PASS=" + pass, "SPARKY_SKILL=" + skill}
}
