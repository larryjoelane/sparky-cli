package main

import (
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

//go:embed web
var webFS embed.FS

type Profile struct {
	Name  string `json:"name"`
	Run   string `json:"run"`             // typed into the shell after it starts ("" = plain shell)
	Shell string `json:"shell,omitempty"` // override the shell for this profile
	// Resume marks agents that continue an earlier conversation. They are only
	// offered for existing folders, since a new project has nothing to continue.
	Resume bool `json:"resume,omitempty"`
}

type Config struct {
	Shell      string      `json:"shell"`
	FontFamily string      `json:"fontFamily"`
	FontSize   int         `json:"fontSize"`
	Profiles   []Profile   `json:"profiles"`
	LastRoot   string      `json:"lastRoot"`
	Recent     []string    `json:"recent"`
	ContextDir string      `json:"contextDir"`     // where the list of agent sessions is kept
	Custom     []string    `json:"customCommands"` // recently used custom commands
	Media      MediaConfig `json:"media"`
}

var (
	cfgMu   sync.Mutex
	cfg     Config
	cfgPath string
)

func loadConfig() {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	cfgPath = filepath.Join(dir, "sparky-terminal", "config.json")
	cfg = Config{
		Shell:      defaultShell(),
		FontFamily: `"Cascadia Mono", "Cascadia Code", Consolas, "JetBrains Mono", monospace`,
		FontSize:   14,
		Profiles: []Profile{
			{Name: "Shell"},
			{Name: "Claude", Run: "claude"},
			{Name: "Claude (continue)", Run: "claude --continue", Resume: true},
			{Name: "Antigravity", Run: "agy"},
			{Name: "Antigravity (continue)", Run: "agy --continue", Resume: true},
		},
		ContextDir: "~/sparky",
		Media:      defaultMedia(),
	}
	if b, err := os.ReadFile(cfgPath); err == nil {
		// Decoding onto the default profiles would leak their fields, such as
		// Resume, into the user's profiles at the same position.
		defaults := cfg.Profiles
		cfg.Profiles = nil
		if err := json.Unmarshal(b, &cfg); err != nil {
			log.Printf("config %s: %v", cfgPath, err)
		}
		if cfg.Profiles == nil {
			cfg.Profiles = defaults
		}
	}
	saveConfig()
}

func saveConfig() {
	os.MkdirAll(filepath.Dir(cfgPath), 0o755)
	b, _ := json.MarshalIndent(cfg, "", "  ")
	os.WriteFile(cfgPath, b, 0o644)
}

func rememberRoot(root string) {
	cfgMu.Lock()
	defer cfgMu.Unlock()
	cfg.LastRoot = root
	rec := []string{root}
	for _, r := range cfg.Recent {
		if !strings.EqualFold(r, root) && len(rec) < 12 {
			rec = append(rec, r)
		}
	}
	cfg.Recent = rec
	saveConfig()
}

func rememberCustom(run string) {
	cfgMu.Lock()
	defer cfgMu.Unlock()
	list := []string{run}
	for _, c := range cfg.Custom {
		if c != run && len(list) < 10 {
			list = append(list, c)
		}
	}
	cfg.Custom = list
	saveConfig()
}

func main() {
	if isMediaCommand(os.Args[0]) {
		os.Exit(mediaCommand(os.Args[1:], os.Stdout, os.Stderr))
	}
	if code, ok := subcommand(os.Args[1:]); ok {
		os.Exit(code)
	}
	browser := flag.Bool("browser", false, "open in the default browser instead of a native window")
	port := flag.Int("port", 0, "port to listen on (default: random)")
	debug := flag.Bool("debug", false, "enable webview devtools")
	serve := flag.Bool("serve", false, "only start the server and print its URL")
	flag.Parse()

	loadConfig()
	ws := &Workspace{}
	root := flag.Arg(0)
	if root == "" {
		if wd, err := os.Getwd(); err == nil && !isHomeOrSystemDir(wd) {
			root = wd
		} else if cfg.LastRoot != "" {
			root = cfg.LastRoot
		} else {
			root, _ = os.UserHomeDir()
		}
	}
	if err := ws.SetRoot(root); err != nil {
		home, _ := os.UserHomeDir()
		ws.SetRoot(home)
	}
	rememberRoot(ws.Root())

	if err := os.MkdirAll(contextDir(), 0o755); err != nil {
		log.Printf("context folder: %v", err)
	}

	terms := NewTermManager()
	defer terms.KillAll()

	tok := make([]byte, 16)
	rand.Read(tok)
	token := hex.EncodeToString(tok)

	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", *port))
	if err != nil {
		log.Fatal(err)
	}
	srv := &http.Server{Handler: newMux(ws, terms, token)}
	go srv.Serve(ln)
	url := fmt.Sprintf("http://%s/?t=%s", ln.Addr().String(), token)

	if *browser || *serve {
		fmt.Println("sparky:", url)
		if !*serve {
			openExternal(url)
		}
		select {}
	}

	openWindow(url, ws.Root(), *debug)
}

func isHomeOrSystemDir(p string) bool {
	home, _ := os.UserHomeDir()
	p = filepath.Clean(p)
	if strings.EqualFold(p, filepath.Clean(home)) {
		return true
	}
	if exe, err := os.Executable(); err == nil && strings.EqualFold(filepath.Dir(exe), p) {
		return true // launched by double-click / shortcut: prefer the last folder
	}
	lp := strings.ToLower(p)
	return strings.HasPrefix(lp, `c:\windows`) || p == "/" || len(p) <= 3
}

func newMux(ws *Workspace, terms *TermManager, token string) http.Handler {
	mux := http.NewServeMux()
	projects := &Projects{}
	router := NewOpenRouter()
	media := NewMedia(router)
	static, _ := fs.Sub(webFS, "web")
	mux.Handle("/", http.FileServer(http.FS(static)))

	mux.HandleFunc("GET /api/state", func(w http.ResponseWriter, r *http.Request) {
		cfgMu.Lock()
		defer cfgMu.Unlock()
		sep := string(filepath.Separator)
		writeJSON(w, map[string]any{"root": ws.Root(), "sep": sep, "config": cfg, "configPath": cfgPath, "terms": terms.List()})
	})
	mux.HandleFunc("POST /api/root", func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Path string }
		json.NewDecoder(r.Body).Decode(&req)
		if err := ws.SetRoot(ws.Folder(req.Path)); err != nil {
			httpErr(w, err)
			return
		}
		rememberRoot(ws.Root())
		writeJSON(w, map[string]any{"root": ws.Root()})
	})
	mux.HandleFunc("GET /api/list", func(w http.ResponseWriter, r *http.Request) {
		es, err := ws.List(r.URL.Query().Get("path"))
		if err != nil {
			httpErr(w, err)
			return
		}
		writeJSON(w, es)
	})
	mux.HandleFunc("GET /api/files", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, ws.Files())
	})
	mux.HandleFunc("GET /api/grep", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		ms, trunc, err := ws.Grep(q.Get("q"), q.Get("case") == "1", q.Get("regex") == "1")
		if err != nil {
			httpErr(w, err)
			return
		}
		if ms == nil {
			ms = []Match{}
		}
		writeJSON(w, map[string]any{"matches": ms, "truncated": trunc})
	})
	mux.HandleFunc("GET /api/file", func(w http.ResponseWriter, r *http.Request) {
		p, err := ws.Resolve(r.URL.Query().Get("path"))
		if err != nil {
			httpErr(w, err)
			return
		}
		st, err := os.Stat(p)
		if err != nil {
			httpErr(w, err)
			return
		}
		if st.Size() > 20<<20 {
			writeJSON(w, map[string]any{"tooLarge": true, "size": st.Size()})
			return
		}
		b, err := os.ReadFile(p)
		if err != nil {
			httpErr(w, err)
			return
		}
		if isBinary(b) {
			writeJSON(w, map[string]any{"binary": true, "size": st.Size()})
			return
		}
		writeJSON(w, map[string]any{"content": string(b), "mtime": st.ModTime().UnixNano(), "abs": p})
	})
	mux.HandleFunc("PUT /api/file", func(w http.ResponseWriter, r *http.Request) {
		p, err := ws.Resolve(r.URL.Query().Get("path"))
		if err != nil {
			httpErr(w, err)
			return
		}
		b, err := io.ReadAll(r.Body)
		if err != nil {
			httpErr(w, err)
			return
		}
		mode := os.FileMode(0o644)
		if st, err := os.Stat(p); err == nil {
			mode = st.Mode().Perm()
		}
		os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, b, mode); err != nil {
			httpErr(w, err)
			return
		}
		st, _ := os.Stat(p)
		writeJSON(w, map[string]any{"mtime": st.ModTime().UnixNano()})
	})
	mux.HandleFunc("POST /api/stat", func(w http.ResponseWriter, r *http.Request) {
		var paths []string
		json.NewDecoder(r.Body).Decode(&paths)
		out := map[string]int64{}
		for _, rel := range paths {
			if p, err := ws.Resolve(rel); err == nil {
				if st, err := os.Stat(p); err == nil {
					out[rel] = st.ModTime().UnixNano()
					continue
				}
			}
			out[rel] = -1
		}
		writeJSON(w, out)
	})
	mux.HandleFunc("POST /api/fs", func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Op, Path, To string }
		json.NewDecoder(r.Body).Decode(&req)
		p, err := ws.Resolve(req.Path)
		if err != nil || p == ws.Root() {
			httpErr(w, fmt.Errorf("invalid path"))
			return
		}
		switch req.Op {
		case "mkdir":
			err = os.MkdirAll(p, 0o755)
		case "newfile":
			if _, e := os.Stat(p); e == nil {
				err = fmt.Errorf("%s already exists", req.Path)
			} else {
				os.MkdirAll(filepath.Dir(p), 0o755)
				err = os.WriteFile(p, nil, 0o644)
			}
		case "rename":
			var to string
			if to, err = ws.Resolve(req.To); err == nil {
				if _, e := os.Stat(to); e == nil {
					err = fmt.Errorf("%s already exists", req.To)
				} else {
					os.MkdirAll(filepath.Dir(to), 0o755)
					err = os.Rename(p, to)
				}
			}
		case "delete":
			err = os.RemoveAll(p)
		default:
			err = fmt.Errorf("unknown op %q", req.Op)
		}
		if err != nil {
			httpErr(w, err)
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("POST /api/term", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Profile    int
			Cwd        string // workspace-relative folder to start in
			Folder     string // folder to start in, used exactly as given even outside the workspace; wins over Cwd
			Create     bool   // create Folder if it doesn't exist
			Project    string // id of the project to start in; wins over Folder and Cwd
			Run        string // custom command, instead of the profile's
			Key        string // id of a saved OpenRouter key: run Pi in a sandbox instead of a profile
			Resume     bool   // with Key: continue the folder's last conversation
			Cols, Rows int
		}
		json.NewDecoder(r.Body).Decode(&req)
		cfgMu.Lock()
		shell, prof := cfg.Shell, Profile{Name: "Shell"}
		if req.Profile >= 0 && req.Profile < len(cfg.Profiles) {
			prof = cfg.Profiles[req.Profile]
		}
		cfgMu.Unlock()
		if prof.Shell != "" {
			shell = prof.Shell
		}
		if req.Run = strings.TrimSpace(req.Run); req.Run != "" {
			if strings.ContainsAny(req.Run, "\r\n") {
				httpErr(w, fmt.Errorf("the command must be a single line"))
				return
			}
			if req.Run != prof.Run {
				prof.Name, prof.Run = commandName(req.Run), req.Run
			}
		}
		if req.Key != "" {
			prof = Profile{Name: openRouterAgent}
		}
		dir := ws.Root()
		if req.Folder != "" {
			dir = ws.Folder(req.Folder)
		} else if req.Cwd != "" {
			p, err := ws.Resolve(req.Cwd)
			if err != nil {
				httpErr(w, err)
				return
			}
			dir = p
		}
		// Every agent session belongs to a project.
		var proj Project
		var err error
		switch {
		case req.Project != "":
			proj, err = projects.Get(req.Project)
			dir = proj.Path
		case prof.Run != "" || req.Key != "":
			proj, err = projects.ForDir(dir)
		}
		if err != nil {
			httpErr(w, err)
			return
		}
		if req.Create && req.Project == "" {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				httpErr(w, err)
				return
			}
		}
		if st, err := os.Stat(dir); err != nil || !st.IsDir() {
			httpErr(w, fmt.Errorf("folder not found: %s", dir))
			return
		}
		var s *Session
		pass, revoke := media.Issue(prof.Name, dir)
		_, port, _ := net.SplitHostPort(r.Host)
		if req.Key != "" {
			var secret, cmdline string
			var env []string
			var end func()
			if secret, err = router.Secret(req.Key); err == nil {
				cmdline, env, end, err = sandboxStart(dir, secret, req.Resume)
			}
			if err == nil {
				env = append(env, mediaSandboxEnv(port, pass)...)
				both := func() { revoke(); end() }
				s, err = terms.start(&Session{Name: prof.Name, Cwd: dir, Project: proj.ID, Key: req.Key, end: both}, cmdline, env, req.Cols, req.Rows)
			}
		} else {
			s, err = terms.start(&Session{Name: prof.Name, Cwd: dir, Project: proj.ID, Run: prof.Run, end: revoke}, shell, mediaEnv(port, pass), req.Cols, req.Rows)
		}
		if err != nil {
			revoke()
			httpErr(w, err)
			return
		}
		if proj.ID != "" {
			agent := ""
			if prof.Run != "" || req.Key != "" {
				agent = prof.Name
			}
			if err := projects.Touch(proj, agent); err != nil {
				terms.Kill(s.ID)
				httpErr(w, fmt.Errorf("could not save the project: %w", err))
				return
			}
		}
		if req.Run != "" && req.Profile < 0 {
			rememberCustom(req.Run)
		}
		writeJSON(w, map[string]any{"id": s.ID, "name": s.Name, "cwd": s.Cwd, "project": s.Project, "run": s.Run, "key": s.Key})
	})
	mux.HandleFunc("GET /api/openrouter/keys", func(w http.ResponseWriter, r *http.Request) {
		list, err := router.List(r.Context())
		if err != nil {
			httpErr(w, err)
			return
		}
		writeJSON(w, list)
	})
	mux.HandleFunc("POST /api/openrouter/keys", func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Key string }
		json.NewDecoder(r.Body).Decode(&req)
		req.Key = strings.TrimSpace(req.Key)
		if _, err := router.Check(r.Context(), req.Key); err != nil {
			httpErr(w, err)
			return
		}
		id, err := router.Save(req.Key)
		if err != nil {
			httpErr(w, err)
			return
		}
		writeJSON(w, map[string]any{"key": id})
	})
	mux.HandleFunc("DELETE /api/openrouter/keys", func(w http.ResponseWriter, r *http.Request) {
		if err := router.Remove(r.URL.Query().Get("id")); err != nil {
			httpErr(w, err)
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("POST /api/openrouter/login", func(w http.ResponseWriter, r *http.Request) {
		_, port, err := net.SplitHostPort(r.Host)
		if err != nil {
			httpErr(w, err)
			return
		}
		page, state := router.StartLogin(port)
		writeJSON(w, map[string]any{"url": page, "state": state})
	})
	mux.HandleFunc("GET /api/openrouter/login", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, router.LoginStatus(r.URL.Query().Get("state")))
	})
	mux.HandleFunc("GET /api/media", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, mediaConfig())
	})
	mux.HandleFunc("POST /api/media", func(w http.ResponseWriter, r *http.Request) {
		var req MediaConfig
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			httpErr(w, err)
			return
		}
		if err := media.Configure(r.Context(), req); err != nil {
			httpErr(w, err)
			return
		}
		writeJSON(w, mediaConfig())
	})
	mux.HandleFunc("GET /api/projects", func(w http.ResponseWriter, r *http.Request) {
		list, err := projects.List()
		if err != nil {
			httpErr(w, err)
			return
		}
		writeJSON(w, map[string]any{"dir": contextDir(), "projects": list})
	})
	// The full path of a typed folder, and whether it exists yet.
	mux.HandleFunc("GET /api/folder", func(w http.ResponseWriter, r *http.Request) {
		p := ws.Folder(r.URL.Query().Get("path"))
		st, err := os.Stat(p)
		if err == nil && !st.IsDir() {
			httpErr(w, fmt.Errorf("%s is not a folder", p))
			return
		}
		if err != nil && !os.IsNotExist(err) {
			httpErr(w, err)
			return
		}
		writeJSON(w, map[string]any{"path": p, "exists": err == nil})
	})
	mux.HandleFunc("PATCH /api/projects", func(w http.ResponseWriter, r *http.Request) {
		var req struct{ ID, Name string }
		json.NewDecoder(r.Body).Decode(&req)
		if err := projects.Rename(req.ID, req.Name); err != nil {
			httpErr(w, err)
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("DELETE /api/projects", func(w http.ResponseWriter, r *http.Request) {
		if err := projects.Remove(r.URL.Query().Get("id")); err != nil {
			httpErr(w, err)
			return
		}
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("DELETE /api/term", func(w http.ResponseWriter, r *http.Request) {
		id, _ := strconv.Atoi(r.URL.Query().Get("id"))
		terms.Kill(id)
		writeJSON(w, map[string]any{"ok": true})
	})
	mux.HandleFunc("GET /ws/term", terms.ServeWS)

	// Auth: the launch URL carries ?t=token, which is swapped for a cookie.
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" && r.URL.Path == "/openrouter/callback" {
			router.Callback(w, r) // checks its own one-time state
			return
		}
		if strings.HasPrefix(r.URL.Path, "/media/") {
			media.ServeHTTP(w, r) // checks the pass of the session that asks
			return
		}
		if t := r.URL.Query().Get("t"); t != "" && subtle.ConstantTimeCompare([]byte(t), []byte(token)) == 1 {
			http.SetCookie(w, &http.Cookie{Name: "adt", Value: token, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode})
			if r.URL.Path == "/" {
				http.Redirect(w, r, "/", http.StatusFound)
				return
			}
		} else if c, err := r.Cookie("adt"); err != nil || subtle.ConstantTimeCompare([]byte(c.Value), []byte(token)) != 1 {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		mux.ServeHTTP(w, r)
	})
}

// Folder turns a folder typed by the user into a full path. Relative paths
// start at the open folder. Unlike Resolve, it may point anywhere.
func (w *Workspace) Folder(p string) string {
	p = expandHome(strings.Trim(strings.TrimSpace(p), `"`))
	if !filepath.IsAbs(p) {
		p = filepath.Join(w.Root(), p)
	}
	return filepath.Clean(p)
}

func expandHome(p string) string {
	if p == "~" || strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`) {
		home, _ := os.UserHomeDir()
		return filepath.Join(home, p[1:])
	}
	return p
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

func httpErr(w http.ResponseWriter, err error) {
	http.Error(w, err.Error(), http.StatusBadRequest)
}
