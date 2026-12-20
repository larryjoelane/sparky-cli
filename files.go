package main

import (
	"bufio"
	"bytes"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"
)

var skipDirs = map[string]bool{
	".git": true, "node_modules": true, ".next": true, ".nuxt": true, "dist": true,
	"build": true, "out": true, "target": true, "bin": true, "obj": true,
	".venv": true, "venv": true, "__pycache__": true, ".cache": true, ".turbo": true,
	".idea": true, ".vs": true, "zig-cache": true, ".zig-cache": true, "zig-out": true,
	"coverage": true, ".terraform": true,
}

type Workspace struct {
	mu   sync.RWMutex
	root string

	cacheMu   sync.Mutex
	cacheAt   time.Time
	cacheRoot string
	cache     []string
}

func (w *Workspace) Root() string {
	w.mu.RLock()
	defer w.mu.RUnlock()
	return w.root
}

func (w *Workspace) SetRoot(p string) error {
	abs, err := filepath.Abs(p)
	if err != nil {
		return err
	}
	st, err := os.Stat(abs)
	if err != nil {
		return err
	}
	if !st.IsDir() {
		return errors.New("not a directory")
	}
	w.mu.Lock()
	w.root = abs
	w.mu.Unlock()
	return nil
}

// Resolve maps a workspace-relative slash path to an absolute path inside the root.
func (w *Workspace) Resolve(rel string) (string, error) {
	root := w.Root()
	p := filepath.Join(root, filepath.FromSlash(rel))
	r, err := filepath.Rel(root, p)
	if err != nil || r == ".." || strings.HasPrefix(r, ".."+string(filepath.Separator)) {
		return "", errors.New("path escapes workspace")
	}
	return p, nil
}

type Entry struct {
	Name string `json:"name"`
	Dir  bool   `json:"dir"`
}

func (w *Workspace) List(rel string) ([]Entry, error) {
	p, err := w.Resolve(rel)
	if err != nil {
		return nil, err
	}
	des, err := os.ReadDir(p)
	if err != nil {
		return nil, err
	}
	out := make([]Entry, 0, len(des))
	for _, d := range des {
		if d.Name() == ".git" {
			continue
		}
		isDir := d.IsDir()
		if d.Type()&fs.ModeSymlink != 0 {
			if st, err := os.Stat(filepath.Join(p, d.Name())); err == nil {
				isDir = st.IsDir()
			}
		}
		out = append(out, Entry{d.Name(), isDir})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Dir != out[j].Dir {
			return out[i].Dir
		}
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out, nil
}

// Files returns every file in the workspace (slash paths). Uses git when the
// root is a repo, so .gitignore is respected; otherwise walks the tree.
func (w *Workspace) Files() []string {
	root := w.Root()
	w.cacheMu.Lock()
	defer w.cacheMu.Unlock()
	if w.cacheRoot == root && time.Since(w.cacheAt) < 3*time.Second {
		return w.cache
	}
	files := gitFiles(root)
	if files == nil {
		files = walkFiles(root)
	}
	sort.Strings(files)
	w.cache, w.cacheAt, w.cacheRoot = files, time.Now(), root
	return files
}

func gitFiles(root string) []string {
	if _, err := os.Stat(filepath.Join(root, ".git")); err != nil {
		return nil
	}
	cmd := exec.Command("git", "ls-files", "-z", "--cached", "--others", "--exclude-standard")
	cmd.Dir = root
	hideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	parts := bytes.Split(out, []byte{0})
	files := make([]string, 0, len(parts))
	seen := make(map[string]bool, len(parts))
	for _, p := range parts {
		if len(p) == 0 {
			continue
		}
		s := string(p)
		if seen[s] {
			continue
		}
		seen[s] = true
		if _, err := os.Lstat(filepath.Join(root, filepath.FromSlash(s))); err != nil {
			continue // deleted but still in index
		}
		files = append(files, s)
	}
	return files
}

func walkFiles(root string) []string {
	var files []string
	filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if p != root && skipDirs[d.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if r, err := filepath.Rel(root, p); err == nil {
			files = append(files, filepath.ToSlash(r))
		}
		if len(files) > 200000 {
			return filepath.SkipAll
		}
		return nil
	})
	return files
}

type Match struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Col  int    `json:"col"`
	Text string `json:"text"`
}

const maxMatches = 3000

func (w *Workspace) Grep(q string, caseSensitive, isRegex bool) ([]Match, bool, error) {
	if q == "" {
		return nil, false, nil
	}
	pat := q
	if !isRegex {
		pat = regexp.QuoteMeta(q)
	}
	if !caseSensitive {
		pat = "(?i)" + pat
	}
	re, err := regexp.Compile(pat)
	if err != nil {
		return nil, false, err
	}
	var lit []byte // fast prefilter for plain case-sensitive searches
	if !isRegex && caseSensitive {
		lit = []byte(q)
	}
	root := w.Root()
	files := w.Files()

	jobs := make(chan string, 256)
	var mu sync.Mutex
	var results []Match
	truncated := false
	var wg sync.WaitGroup
	for i := 0; i < runtime.NumCPU(); i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for f := range jobs {
				ms := grepFile(filepath.Join(root, filepath.FromSlash(f)), f, re, lit)
				if len(ms) == 0 {
					continue
				}
				mu.Lock()
				if len(results) < maxMatches {
					results = append(results, ms...)
				} else {
					truncated = true
				}
				mu.Unlock()
			}
		}()
	}
	for _, f := range files {
		mu.Lock()
		stop := len(results) >= maxMatches
		mu.Unlock()
		if stop {
			truncated = true
			break
		}
		jobs <- f
	}
	close(jobs)
	wg.Wait()
	sort.Slice(results, func(i, j int) bool {
		if results[i].Path != results[j].Path {
			return results[i].Path < results[j].Path
		}
		return results[i].Line < results[j].Line
	})
	if len(results) > maxMatches {
		results = results[:maxMatches]
		truncated = true
	}
	return results, truncated, nil
}

func grepFile(abs, rel string, re *regexp.Regexp, lit []byte) []Match {
	st, err := os.Stat(abs)
	if err != nil || st.IsDir() || st.Size() > 4<<20 {
		return nil
	}
	data, err := os.ReadFile(abs)
	if err != nil || isBinary(data) {
		return nil
	}
	if lit != nil && !bytes.Contains(data, lit) {
		return nil
	}
	if lit == nil && !re.Match(data) {
		return nil
	}
	var out []Match
	sc := bufio.NewScanner(bytes.NewReader(data))
	sc.Buffer(make([]byte, 64*1024), 8<<20)
	n := 0
	for sc.Scan() {
		n++
		line := sc.Bytes()
		loc := re.FindIndex(line)
		if loc == nil {
			continue
		}
		text := string(line)
		col := len([]rune(string(line[:loc[0]])))
		if len(text) > 400 {
			start := loc[0] - 100
			if start < 0 {
				start = 0
			}
			text = string(line[start:min(len(line), start+400)])
			col = len([]rune(string(line[start:loc[0]])))
		}
		out = append(out, Match{rel, n, col, strings.TrimRight(text, "\r")})
		if len(out) >= 200 {
			break
		}
	}
	return out
}

func isBinary(b []byte) bool {
	if len(b) > 8000 {
		b = b[:8000]
	}
	return bytes.IndexByte(b, 0) >= 0
}
