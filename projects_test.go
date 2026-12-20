package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestCommandName(t *testing.T) {
	for in, want := range map[string]string{
		"codex --full-auto": "codex", `& "C:\Program Files\x\aider.exe" -m y`: "aider", "./tool.sh a": "tool.sh",
	} {
		if got := commandName(in); got != want {
			t.Errorf("commandName(%q) = %q, want %q", in, got, want)
		}
	}
}

// Profiles from the config must not pick up fields of the default ones.
func TestConfigProfilesReplaceDefaults(t *testing.T) {
	dir := t.TempDir()
	for _, k := range []string{"APPDATA", "XDG_CONFIG_HOME", "HOME"} {
		t.Setenv(k, dir)
	}
	loadConfig() // writes the defaults
	if len(cfg.Profiles) != 5 {
		t.Fatalf("defaults = %v", cfg.Profiles)
	}
	os.WriteFile(cfgPath, []byte(`{"profiles":[{"name":"Shell"},{"name":"A","run":"a"},{"name":"B","run":"b"}]}`), 0o644)
	loadConfig()
	if len(cfg.Profiles) != 3 || cfg.Profiles[2] != (Profile{Name: "B", Run: "b"}) {
		t.Fatalf("profiles = %+v", cfg.Profiles)
	}
	os.WriteFile(cfgPath, []byte(`{"fontSize":15}`), 0o644)
	loadConfig()
	if len(cfg.Profiles) != 5 || cfg.FontSize != 15 {
		t.Fatalf("defaults were lost: %+v", cfg)
	}
}

// Drives the HTTP API end to end with real terminals.
func TestAgentSessionsBelongToProjects(t *testing.T) {
	tmp := t.TempDir()
	ctx, repo := filepath.Join(tmp, "ctx"), filepath.Join(tmp, "repo")
	os.MkdirAll(filepath.Join(repo, "sub"), 0o755)
	cfgPath = filepath.Join(tmp, "cfg", "config.json")
	shell := "/bin/sh"
	if runtime.GOOS == "windows" {
		shell = "cmd.exe"
	}
	cfg = Config{Shell: shell, ContextDir: ctx, Profiles: []Profile{{Name: "Shell"}, {Name: "Agent", Run: "echo hi> ran.txt"}}}
	ws := &Workspace{}
	if err := ws.SetRoot(repo); err != nil {
		t.Fatal(err)
	}
	terms := NewTermManager()
	t.Cleanup(func() {
		var all []*Session
		for _, s := range terms.sessions {
			all = append(all, s)
		}
		terms.KillAll()
		for _, s := range all {
			select {
			case <-s.done:
			case <-time.After(5 * time.Second):
			}
		}
		// Windows keeps a folder busy until the processes in it are really gone.
		for end := time.Now().Add(10 * time.Second); os.RemoveAll(tmp) != nil && time.Now().Before(end); {
			time.Sleep(20 * time.Millisecond)
		}
	})
	mux := newMux(ws, terms, "tok")
	call := func(method, url, body string, wantCode int) map[string]any {
		t.Helper()
		r := httptest.NewRequest(method, url, strings.NewReader(body))
		r.Header.Set("Cookie", "adt=tok")
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != wantCode {
			t.Fatalf("%s %s %s: %d %s", method, url, body, w.Code, w.Body)
		}
		out := map[string]any{}
		json.Unmarshal(w.Body.Bytes(), &out)
		return out
	}
	list := func() []any { t.Helper(); return call("GET", "/api/projects", "", 200)["projects"].([]any) }

	// plain shells don't create projects
	if s := call("POST", "/api/term", `{"profile":0}`, 200); s["project"] != "" || len(list()) != 0 {
		t.Fatal("shell created a project")
	}
	// an agent runs in exactly the folder asked for, with nothing added below it
	demo := filepath.Join(tmp, "demo")
	in := func(dir, rest string) string { b, _ := json.Marshal(dir); return `{"folder":` + string(b) + `,` + rest + `}` }
	call("POST", "/api/term", in(demo, `"profile":1`), 400) // missing folders are never made unasked
	if _, err := os.Stat(demo); err == nil {
		t.Fatal("created a folder without being asked")
	}
	a := call("POST", "/api/term", in(demo, `"profile":1,"create":true`), 200)
	if a["cwd"] != demo {
		t.Fatalf("cwd = %v", a["cwd"])
	}
	for end := time.Now().Add(20 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		if _, err := os.Stat(filepath.Join(demo, "ran.txt")); err == nil {
			break
		}
		if time.Now().After(end) {
			t.Fatal("agent command did not run in the project folder")
		}
	}
	// the same folder again: the same place and project, however often it is repeated
	b := call("POST", "/api/term", in(demo, `"profile":1`), 200)
	if b["cwd"] != a["cwd"] || b["project"] != a["project"] || len(list()) != 1 {
		t.Fatalf("reuse: %v vs %v", b, a)
	}
	// a different agent in the same folder shares it
	id := a["project"].(string)
	f := call("POST", "/api/term", in(demo, `"profile":-1,"run":"echo other"`), 200)
	if f["cwd"] != demo || f["project"] != id || len(list()) != 1 {
		t.Fatalf("second agent: %v", f)
	}
	if es, _ := os.ReadDir(demo); len(es) != 1 {
		t.Fatalf("only ran.txt should be in the folder: %v", es)
	}
	// typed folders: relative to the open folder, and files are refused
	if g := call("GET", "/api/folder?path=sub", "", 200); g["path"] != filepath.Join(repo, "sub") || g["exists"] != true {
		t.Fatalf("relative folder: %v", g)
	}
	if g := call("GET", "/api/folder?path=new", "", 200); g["path"] != filepath.Join(repo, "new") || g["exists"] != false {
		t.Fatalf("missing folder: %v", g)
	}
	call("GET", "/api/folder?path=../demo/ran.txt", "", 400)
	// a different, custom CLI in the first project
	c := call("POST", "/api/term", `{"profile":-1,"run":"echo custom","project":"`+id+`"}`, 200)
	if c["cwd"] != a["cwd"] || c["project"] != id || c["name"] != "echo" || len(list()) != 1 {
		t.Fatalf("custom: %v", c)
	}
	if len(cfg.Custom) != 2 || cfg.Custom[0] != "echo custom" {
		t.Fatalf("custom commands = %v", cfg.Custom)
	}
	// an agent in an existing folder: linked once, then reused
	d := call("POST", "/api/term", `{"profile":1,"cwd":"sub"}`, 200)
	e := call("POST", "/api/term", `{"profile":1,"cwd":"sub"}`, 200)
	if d["cwd"] != filepath.Join(repo, "sub") || d["project"] != e["project"] || len(list()) != 2 {
		t.Fatalf("existing folder: %v %v", d, e)
	}
	call("PATCH", "/api/projects", `{"id":"`+id+`","name":"Renamed"}`, 200)
	found := false
	for _, p := range list() {
		m := p.(map[string]any)
		found = found || m["id"] == id && m["name"] == "Renamed" && m["path"] == a["cwd"] && m["agent"] == "echo"
	}
	if !found {
		t.Fatalf("rename: %v", list())
	}
	// removing keeps the files
	call("DELETE", "/api/projects?id="+id, "", 200)
	if _, err := os.Stat(filepath.Join(demo, "ran.txt")); err != nil || len(list()) != 1 {
		t.Fatal("remove must only drop the list entry")
	}
	call("POST", "/api/term", `{"profile":1,"project":"nope"}`, 400)
	// a damaged index is reported, never overwritten
	index := filepath.Join(ctx, "projects.json")
	os.WriteFile(index, []byte("{broken"), 0o644)
	call("POST", "/api/term", in(filepath.Join(tmp, "x"), `"profile":1,"create":true`), 400)
	if b, _ := os.ReadFile(index); string(b) != "{broken" {
		t.Fatal("damaged index was overwritten")
	}
	if _, err := os.Stat(filepath.Join(tmp, "x")); err == nil {
		t.Fatal("left a folder behind after failing")
	}
}
