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

// Project is a folder that agent sessions run in: always the exact folder the
// user chose, never one made up from a name or the agent.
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
