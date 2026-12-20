package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

// Project is a folder that agent sessions run in. New ones are created inside
// the context folder; a project can also point at a folder somewhere else.
type Project struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Path     string `json:"path"`
	Agent    string `json:"agent"` // the last agent launched here
	Created  int64  `json:"created"`
	LastUsed int64  `json:"lastUsed"`
	Missing  bool   `json:"missing,omitempty"` // computed when listing
}

// Projects keeps its index in <context folder>/projects.json. The file is read
// on every operation so that several Sparky windows can share it.
type Projects struct{ mu sync.Mutex }

func contextDir() string {
	cfgMu.Lock()
	dir := cfg.ContextDir
	cfgMu.Unlock()
	if dir == "" {
		dir = "~/sparky"
	}
	dir = expandHome(dir)
	if !filepath.IsAbs(dir) {
		home, _ := os.UserHomeDir()
		dir = filepath.Join(home, dir)
	}
	return filepath.Clean(dir)
}

func (ps *Projects) load() ([]Project, error) {
	list := []Project{}
	file := filepath.Join(contextDir(), "projects.json")
	b, err := os.ReadFile(file)
	if errors.Is(err, os.ErrNotExist) {
		return list, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &list); err != nil {
		return nil, fmt.Errorf("%s: %w", file, err)
	}
	return list, nil
}

func (ps *Projects) store(list []Project) error {
	dir := contextDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(list, "", "  ")
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(dir, ".projects-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name()) // no-op once renamed
	_, err = f.Write(b)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), filepath.Join(dir, "projects.json"))
}

// List returns every project, most recently used first.
func (ps *Projects) List() ([]Project, error) {
	ps.mu.Lock()
	defer ps.mu.Unlock()
	list, err := ps.load()
	if err != nil {
		return nil, err
	}
	for i := range list {
		st, err := os.Stat(list[i].Path)
		list[i].Missing = err != nil || !st.IsDir()
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].LastUsed > list[j].LastUsed })
	return list, nil
}

func (ps *Projects) Get(id string) (Project, error) {
	ps.mu.Lock()
	defer ps.mu.Unlock()
	list, err := ps.load()
	if err != nil {
		return Project{}, err
	}
	for _, p := range list {
		if p.ID == id {
			return p, nil
		}
	}
	return Project{}, errors.New("no such project")
}

// sessionPlace decides where a named agent session goes: in <base>/<name>/<agent>.
// folder is the focused session's folder, or empty for the context folder. When
// folder is itself an agent folder (<base>/<name>/<agent>), its own base and name
// are returned, so another agent lands beside it and never inside it. name is the
// suggested name; accepting it opens the same place every time.
func sessionPlace(folder, root string) (base, name string) {
	if folder == "" {
		return contextDir(), folderName(filepath.Base(root))
	}
	folder = filepath.Clean(folder)
	if isAgentFolder(filepath.Base(folder)) {
		named := filepath.Dir(folder)
		if parent := filepath.Dir(named); parent != named {
			return parent, filepath.Base(named)
		}
	}
	return folder, folderName(filepath.Base(folder))
}

// agentFolder is the name of the folder an agent's sessions run in.
func agentFolder(agent string) string { return folderName(strings.ToLower(agent)) }

// isAgentFolder reports whether name is the folder of a configured agent or of
// a recently used custom command.
func isAgentFolder(name string) bool {
	cfgMu.Lock()
	defer cfgMu.Unlock()
	for _, p := range cfg.Profiles {
		if p.Run != "" && strings.EqualFold(name, agentFolder(p.Name)) {
			return true
		}
	}
	for _, c := range cfg.Custom {
		if strings.EqualFold(name, agentFolder(commandName(c))) {
			return true
		}
	}
	return false
}

// Open returns the project for an agent session named name. The session lives
// in <base>/<name>/<agent>, with base chosen by sessionPlace. An existing folder is reused, so starting
// the same agent under the same name opens the same place; missing folders are
// created. created lists the folders this call made, deepest first, so the
// caller can remove them again if the launch fails. The project is only listed
// once Touch is called, after its first session has started.
// folder is the focused session's folder; empty means the context folder.
func (ps *Projects) Open(name, agent, folder string) (p Project, created []string, err error) {
	ps.mu.Lock()
	defer ps.mu.Unlock()
	list, err := ps.load()
	if err != nil { // don't make folders we can't record
		return Project{}, nil, err
	}
	root, _ := sessionPlace(folder, "")
	dir := filepath.Join(root, folderName(name), agentFolder(agent))
	for _, q := range list {
		if samePath(q.Path, dir) {
			p = q
			break
		}
	}
	if p.ID == "" {
		label := strings.TrimSpace(name)
		if label == "" {
			label = folderName(name)
		}
		p = newProject(label, dir)
	}
	if st, err := os.Stat(dir); err == nil {
		if !st.IsDir() {
			return Project{}, nil, fmt.Errorf("%s is not a folder", dir)
		}
		return p, nil, nil
	}
	// Remember each missing folder between dir and root.
	for d := dir; d != root && filepath.Dir(d) != d; d = filepath.Dir(d) {
		if _, err := os.Stat(d); err == nil {
			break
		}
		created = append(created, d)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Project{}, nil, err
	}
	return p, created, nil
}

// ForDir returns the project for an existing folder, or a new unlisted one.
func (ps *Projects) ForDir(dir string) (Project, error) {
	ps.mu.Lock()
	defer ps.mu.Unlock()
	list, err := ps.load()
	if err != nil {
		return Project{}, err
	}
	for _, p := range list {
		if samePath(p.Path, dir) {
			return p, nil
		}
	}
	return newProject(filepath.Base(dir), dir), nil
}

// Touch records a launch, listing the project if it is new.
func (ps *Projects) Touch(p Project, agent string) error {
	ps.mu.Lock()
	defer ps.mu.Unlock()
	list, err := ps.load()
	if err != nil {
		return err
	}
	i := 0
	for i < len(list) && list[i].ID != p.ID {
		i++
	}
	if i == len(list) {
		list = append(list, p)
	}
	list[i].LastUsed = time.Now().Unix()
	if agent != "" {
		list[i].Agent = agent
	}
	return ps.store(list)
}

// Rename changes the displayed name. The folder keeps its name, because agents
// find earlier conversations by folder path.
func (ps *Projects) Rename(id, name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return errors.New("name is empty")
	}
	ps.mu.Lock()
	defer ps.mu.Unlock()
	list, err := ps.load()
	if err != nil {
		return err
	}
	for i := range list {
		if list[i].ID == id {
			list[i].Name = name
			return ps.store(list)
		}
	}
	return errors.New("no such project")
}

// Remove takes a project off the list. Its files are never touched.
func (ps *Projects) Remove(id string) error {
	ps.mu.Lock()
	defer ps.mu.Unlock()
	list, err := ps.load()
	if err != nil {
		return err
	}
	for i := range list {
		if list[i].ID == id {
			return ps.store(append(list[:i], list[i+1:]...))
		}
	}
	return nil
}

func newProject(name, dir string) Project {
	b := make([]byte, 8)
	rand.Read(b)
	return Project{ID: hex.EncodeToString(b), Name: name, Path: dir, Created: time.Now().Unix()}
}

func samePath(a, b string) bool {
	a, b = filepath.Clean(a), filepath.Clean(b)
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}

// folderName turns a project name into a single safe folder name.
func folderName(name string) string {
	s := strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '-'
		}
		return r
	}, name)
	if r := []rune(s); len(r) > 80 {
		s = string(r[:80])
	}
	s = strings.TrimRight(strings.TrimSpace(s), " .")
	if s == "" {
		return "project"
	}
	// Windows reserves device names, with or without an extension.
	stem := strings.ToUpper(strings.TrimSpace(strings.SplitN(s, ".", 2)[0]))
	switch stem {
	case "CON", "PRN", "AUX", "NUL":
		return "_" + s
	}
	if len(stem) == 4 && (strings.HasPrefix(stem, "COM") || strings.HasPrefix(stem, "LPT")) && stem[3] >= '0' && stem[3] <= '9' {
		return "_" + s
	}
	return s
}

// commandName picks a tab name for a custom command line.
func commandName(run string) string {
	s := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(run), "&"))
	if strings.HasPrefix(s, `"`) {
		s = strings.SplitN(s[1:], `"`, 2)[0]
	} else if f := strings.Fields(s); len(f) > 0 {
		s = f[0]
	}
	s = s[strings.LastIndexAny(s, `/\`)+1:]
	if strings.HasSuffix(strings.ToLower(s), ".exe") {
		s = s[:len(s)-4]
	}
	if s == "" {
		return "Custom"
	}
	return s
}
