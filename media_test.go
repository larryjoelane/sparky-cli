package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Tests that open a terminal don't need the command. Copying the test program for them makes
// Windows hold on to it, probably to scan it, and "go test" then fails to delete it.
func TestMain(m *testing.M) {
	mediaProgram = func() (string, error) { return "", errors.New("no command in this test") }
	os.Exit(m.Run())
}

// useRealCommand builds Sparky, without its window, for the command to be a copy of.
func useRealCommand(t *testing.T) {
	t.Helper()
	program := filepath.Join(t.TempDir(), "sparky.exe")
	build := exec.Command("go", "build", "-tags", "headless", "-o", program, ".")
	build.Env = append(os.Environ(), "CGO_ENABLED=0")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
	old := mediaProgram
	mediaProgram = func() (string, error) { return program, nil }
	t.Cleanup(func() { mediaProgram = old })
}

const fluxKlein, otherModel, mediaSecret = "black-forest-labs/flux-3-image-klein", "maker/other", "sk-or-v1-media-3333"

type mediaSetup struct {
	t      *testing.T
	home   string
	server *httptest.Server
	router *OpenRouter
	asked  []map[string]any // what OpenRouter was asked for
	answer func(w http.ResponseWriter)
}

func imageAnswer(w http.ResponseWriter) {
	w.Write([]byte(`{"data":[{"b64_json":"UE5H","media_type":"image/png"}],"usage":{"cost":0.4}}`))
}

// newMediaSetup starts Sparky's server with a stand-in for OpenRouter and a home folder of its own.
func newMediaSetup(t *testing.T) *mediaSetup {
	s := &mediaSetup{t: t, home: t.TempDir(), answer: imageAnswer}
	t.Setenv("HOME", s.home)
	t.Setenv("USERPROFILE", s.home)
	for _, dir := range []string{".claude", ".gemini/config", "work"} {
		os.MkdirAll(filepath.Join(s.home, dir), 0o755)
	}
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/images/models" {
			w.Write([]byte(`{"data":[{"id":"` + fluxKlein + `"},{"id":"` + otherModel + `"}]}`))
			return
		}
		if r.URL.Path != "/api/v1/images" || r.Header.Get("Authorization") != "Bearer "+mediaSecret {
			http.Error(w, "no", 401)
			return
		}
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		s.asked = append(s.asked, body)
		s.answer(w)
	}))
	oldURL, oldPath, oldCfg := openRouterURL, cfgPath, cfg
	openRouterURL, cfgPath = fake.URL, filepath.Join(s.home, "settings", "config.json")
	cfg = Config{Shell: defaultShell(), ContextDir: s.home, Media: defaultMedia()}
	s.router = NewOpenRouter()
	terms := NewTermManager()
	s.server = httptest.NewServer(newMux(&Workspace{}, terms, "tok"))
	t.Cleanup(func() {
		terms.KillAll()
		s.server.Close()
		fake.Close()
		openRouterURL, cfgPath, cfg = oldURL, oldPath, oldCfg
	})
	return s
}

func (s *mediaSetup) call(method, target, body string, want int) string {
	s.t.Helper()
	req, _ := http.NewRequest(method, s.server.URL+target, strings.NewReader(body))
	req.Header.Set("Cookie", "adt=tok")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		s.t.Fatal(err)
	}
	defer res.Body.Close()
	text, _ := io.ReadAll(res.Body)
	if res.StatusCode != want {
		s.t.Fatalf("%s %s: %d %s", method, target, res.StatusCode, text)
	}
	return string(text)
}

func (s *mediaSetup) turnOn(limit string, models ...string) {
	s.t.Helper()
	id, err := s.router.Save(mediaSecret)
	if err != nil {
		s.t.Fatal(err)
	}
	list, _ := json.Marshal(models)
	s.call("POST", "/api/media", `{"key":"`+id+`","limit":`+limit+`,"models":`+string(list)+`}`, 200)
}

func (s *mediaSetup) skills() (found int) {
	for _, agent := range []string{".claude", ".gemini/config"} {
		if _, err := os.Stat(filepath.Join(s.home, agent, "skills", "sparky-media", "SKILL.md")); err == nil {
			found++
		}
	}
	return found
}

func TestMediaSettings(t *testing.T) {
	s := newMediaSetup(t)
	if s.skills() != 0 {
		t.Fatal("agents were told about images before they were turned on")
	}
	s.turnOn("1", fluxKlein)
	if s.skills() != 2 {
		t.Fatal("Claude and Antigravity were not told about images")
	}
	id := mediaConfig().Key
	for _, bad := range []string{
		`{"key":"unknown","limit":1,"models":["` + fluxKlein + `"]}`,
		`{"key":"` + id + `","limit":0,"models":["` + fluxKlein + `"]}`,
		`{"key":"` + id + `","limit":1,"models":[" "]}`,
		`{"key":"` + id + `","limit":1,"models":["maker/typo"]}`,
	} {
		s.call("POST", "/api/media", bad, 400)
	}
	own := filepath.Join(s.home, ".claude", "skills", "sparky-media", "SKILL.md")
	os.WriteFile(own, []byte("the user's own"), 0o644)
	s.call("POST", "/api/media", `{"key":"","limit":1,"models":["`+fluxKlein+`"]}`, 200)
	if b, _ := os.ReadFile(own); string(b) != "the user's own" || s.skills() != 1 {
		t.Fatal("turning images off must remove Sparky's files and no others")
	}
}

func TestMediaPass(t *testing.T) {
	s := newMediaSetup(t)
	media := NewMedia(s.router)
	pass, revoke := media.Issue("Claude", s.home)
	ask := func(pass string) int {
		r := httptest.NewRequest("GET", "/media/models", nil)
		r.Header.Set("Authorization", "Bearer "+pass)
		w := httptest.NewRecorder()
		media.ServeHTTP(w, r)
		return w.Code
	}
	if ask(pass) != 403 {
		t.Fatal("images work while they are turned off")
	}
	s.turnOn("1", fluxKlein)
	if ask(pass) != 200 || ask("") != 403 || ask("guess") != 403 {
		t.Fatal("only the pass may work")
	}
	revoke()
	if ask(pass) != 403 {
		t.Fatal("the pass outlived its session")
	}
	// A pass opens nothing else, and the window's cookie is no pass.
	r := httptest.NewRequest("GET", s.server.URL+"/media/models", nil)
	r.RequestURI = ""
	r.Header.Set("Cookie", "adt=tok")
	if res, err := http.DefaultClient.Do(r); err != nil || res.StatusCode != 403 {
		t.Fatal("asked without a pass")
	}
}

// Runs the same checks on the command for this computer and on the one in Pi's container.
func TestMediaCommand(t *testing.T) {
	useRealCommand(t) // before the home folder changes, which holds Go's cache
	for _, version := range []string{"this computer", "container"} {
		t.Run(version, func(t *testing.T) {
			s := newMediaSetup(t)
			s.turnOn("0.7", fluxKlein, otherModel)
			var command []string
			if version == "container" {
				node, err := exec.LookPath("node")
				if err != nil {
					t.Skip("needs node")
				}
				script, _ := filepath.Abs("sandbox/sparky-media")
				command = []string{node, script}
			} else {
				dir, err := installMediaCommand()
				if err != nil {
					t.Fatal(err)
				}
				command = []string{filepath.Join(dir, mediaCommandName)}
			}
			media := NewMedia(s.router)
			server := httptest.NewServer(media)
			defer server.Close()
			pass, _ := media.Issue("Claude", s.home)
			work := filepath.Join(s.home, "work")
			run := func(want string, args ...string) {
				t.Helper()
				cmd := exec.Command(command[0], append(command[1:], args...)...)
				cmd.Dir = work
				cmd.Env = append(os.Environ(), "SPARKY_MEDIA_URL="+server.URL, "SPARKY_MEDIA_PASS="+pass)
				out, _ := cmd.CombinedOutput()
				if !strings.Contains(string(out), want) {
					t.Fatalf("%v: wanted %q in:\n%s", args, want, out)
				}
			}
			files := func() int { list, _ := os.ReadDir(work); return len(list) }

			run(otherModel, "models")
			run("must end with", "image", "--out", "a.txt", "x")
			run("--out is needed", "image", "x")
			run("one prompt", "image", "--out", "a.png", "two", "prompts")
			run("has not allowed", "image", "--out", "a.png", "--model", "maker/costly", "x")
			run("sparky-media:", "image", "--out", "missing/a.png", "x")
			if len(s.asked) != 0 || files() != 0 {
				t.Fatalf("a refused request reached OpenRouter or left a file: %v", s.asked)
			}

			prompt := `a "neon" cabinet & 100% $HOME 'glow' é`
			run("cost: $0.4000, source: OpenRouter; model: "+fluxKlein+"; this session: $0.4000 of $0.70",
				"image", "--out", "a.png", prompt, "--aspect", "16:9", "--size", "1K")
			if b, _ := os.ReadFile(filepath.Join(work, "a.png")); string(b) != "PNG" {
				t.Fatalf("saved: %q", b)
			}
			got := s.asked[0]
			if got["prompt"] != prompt || got["model"] != fluxKlein || got["aspect_ratio"] != "16:9" || got["resolution"] != "1K" || got["output_format"] != "png" {
				t.Fatalf("asked: %v", got)
			}
			run("already exists", "image", "--out", "a.png", "x")
			run("doesn't match the file's name", "image", "--out", "a.jpg", "--model", otherModel, "x")
			run("reached its limit", "image", "--out", "b.png", "x")
			if len(s.asked) != 2 || files() != 2 {
				t.Fatalf("%d requests and %d files instead of 2 and 2", len(s.asked), files())
			}
			usage, _ := os.ReadFile(mediaUsageFile())
			if strings.Count(string(usage), `"cost":0.4`) != 2 || strings.Contains(string(usage), "sk-or") {
				t.Fatalf("recorded: %s", usage)
			}
		})
	}
}

func TestMediaCostIsNeverGuessed(t *testing.T) {
	s := newMediaSetup(t)
	s.turnOn("1", fluxKlein)
	media := NewMedia(s.router)
	pass := &mediaPass{agent: "Claude", folder: s.home}
	ask := func() string {
		_, err := media.image(t.Context(), pass, mediaConfig(), imageRequest{Prompt: "x"})
		if err == nil {
			return ""
		}
		return err.Error()
	}
	s.answer = func(w http.ResponseWriter) {
		w.WriteHeader(502)
		w.Write([]byte(`{"error":{"message":"blocked by the provider"}}`))
	}
	if e := ask(); !strings.Contains(e, "blocked by the provider") {
		t.Fatal(e)
	}
	s.answer = imageAnswer // an error is not charged, so the session can go on
	if e := ask(); e != "" {
		t.Fatal(e)
	}
	s.answer = func(w http.ResponseWriter) { w.Write([]byte(`{"data":[{"b64_json":"UE5H"}],"usage":{}}`)) }
	if e := ask(); e != errCostUnknown.Error() {
		t.Fatal(e)
	}
	s.answer = imageAnswer
	if e := ask(); !strings.Contains(e, "cost of an earlier request is unknown") {
		t.Fatal(e)
	}
	usage, _ := os.ReadFile(mediaUsageFile())
	if !strings.Contains(string(usage), `"cost":null`) {
		t.Fatalf("recorded: %s", usage)
	}
}

// An agent's terminal can run the command without knowing where it is.
func TestMediaInTerminal(t *testing.T) {
	useRealCommand(t)
	s := newMediaSetup(t)
	s.turnOn("1", fluxKlein)
	work, _ := json.Marshal(filepath.Join(s.home, "work"))
	s.call("POST", "/api/term", `{"profile":-1,"folder":`+string(work)+`,"run":"sparky-media image --out term.png cabinet"}`, 200)
	file := filepath.Join(s.home, "work", "term.png")
	for end := time.Now().Add(40 * time.Second); time.Now().Before(end); time.Sleep(200 * time.Millisecond) {
		if b, err := os.ReadFile(file); err == nil && string(b) == "PNG" {
			return
		}
	}
	t.Fatalf("no image; OpenRouter was asked %d times", len(s.asked))
}
