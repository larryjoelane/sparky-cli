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

func TestFolderName(t *testing.T) {
	for in, want := range map[string]string{
		"my app": "my app", "../../evil": "..-..-evil", `a\b:c`: "a-b-c", "..": "project", "": "project",
		"nul": "_nul", "COM1.txt": "_COM1.txt", "name. ": "name",
	} {
		if got := folderName(in); got != want {
			t.Errorf("folderName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestCommandName(t *testing.T) {
	for in, want := range map[string]string{
		"codex --full-auto": "codex", `& "C:\Program Files\x\aider.exe" -m y`: "aider", "./tool.sh a": "tool.sh",
	} {
		if got := commandName(in); got != want {
			t.Errorf("commandName(%q) = %q, want %q", in, got, want)
		}
	}
}

// Launching from inside an agent folder must land beside it, however often it is repeated.
func TestSessionsNeverNest(t *testing.T) {
	tmp := t.TempDir()
	cfg = Config{ContextDir: filepath.Join(tmp, "ctx"), Custom: []string{"codex --x"},
		Profiles: []Profile{{Name: "Shell"}, {Name: "Claude", Run: "claude"}, {Name: "Antigravity", Run: "agy"}}}
	ps, repo := &Projects{}, filepath.Join(tmp, "app")
	focus := repo // a shell in the repo is focused first
	for _, agent := range []string{"Claude", "Antigravity", "Antigravity", "codex", "Claude", "Antigravity"} {
		_, name := sessionPlace(focus, repo)
		p, _, err := ps.Open(name, agent, focus)
		if err != nil {
			t.Fatal(err)
		}
		if want := filepath.Join(repo, "app", strings.ToLower(agent)); p.Path != want {
			t.Fatalf("%s from %s: %s, want %s", agent, focus, p.Path, want)
		}
		focus = p.Path
	}
	// another name from an agent folder goes beside the first name
	if p, _, err := ps.Open("other", "Antigravity", focus); err != nil || p.Path != filepath.Join(repo, "other", "antigravity") {
		t.Fatalf("other name: %v %v", p.Path, err)
	}
	// nothing focused: the context folder, with a name that stays the same
	if base, name := sessionPlace("", repo); base != filepath.Join(tmp, "ctx") || name != "app" {
		t.Fatalf("no focus: %s %s", base, name)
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
	// a new agent session gets <context>/<name>/<agent>, and the agent really runs there
	a := call("POST", "/api/term", `{"profile":1,"newProject":"demo"}`, 200)
	if a["cwd"] != filepath.Join(ctx, "demo", "agent") {
		t.Fatalf("cwd = %v", a["cwd"])
	}
	for end := time.Now().Add(20 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		if _, err := os.Stat(filepath.Join(ctx, "demo", "agent", "ran.txt")); err == nil {
			break
		}
		if time.Now().After(end) {
			t.Fatal("agent command did not run in the project folder")
		}
	}
	// same name and agent again: the existing folder and project are reused
	b := call("POST", "/api/term", `{"profile":1,"newProject":"demo"}`, 200)
	if b["cwd"] != a["cwd"] || b["project"] != a["project"] || len(list()) != 1 {
		t.Fatalf("reuse: %v vs %v", b, a)
	}
	// same name, different agent: its own folder in the same project name
	id := a["project"].(string)
	f := call("POST", "/api/term", `{"profile":-1,"run":"echo other","newProject":"demo"}`, 200)
	if f["cwd"] != filepath.Join(ctx, "demo", "echo") || f["project"] == id || len(list()) != 2 {
		t.Fatalf("second agent: %v", f)
	}
	// a different, custom CLI in the first project
	c := call("POST", "/api/term", `{"profile":-1,"run":"echo custom","project":"`+id+`"}`, 200)
	if c["cwd"] != a["cwd"] || c["project"] != id || c["name"] != "echo" || len(list()) != 2 {
		t.Fatalf("custom: %v", c)
	}
	if len(cfg.Custom) != 2 || cfg.Custom[0] != "echo custom" {
		t.Fatalf("custom commands = %v", cfg.Custom)
	}
	// an agent in an existing folder: linked once, then reused
	d := call("POST", "/api/term", `{"profile":1,"cwd":"sub"}`, 200)
	e := call("POST", "/api/term", `{"profile":1,"cwd":"sub"}`, 200)
	if d["cwd"] != filepath.Join(repo, "sub") || d["project"] != e["project"] || len(list()) != 3 {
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
	if _, err := os.Stat(filepath.Join(ctx, "demo", "agent", "ran.txt")); err != nil || len(list()) != 2 {
		t.Fatal("remove must only drop the list entry")
	}
	call("POST", "/api/term", `{"profile":1,"project":"nope"}`, 400)
	// a damaged index is reported, never overwritten
	index := filepath.Join(ctx, "projects.json")
	os.WriteFile(index, []byte("{broken"), 0o644)
	call("POST", "/api/term", `{"profile":1,"newProject":"x"}`, 400)
	if b, _ := os.ReadFile(index); string(b) != "{broken" {
		t.Fatal("damaged index was overwritten")
	}
	if _, err := os.Stat(filepath.Join(ctx, "x")); err == nil {
		t.Fatal("left a folder behind after failing")
	}
}
