package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const scrollbackBytes = 1 << 20 // replayed when a view re-attaches (e.g. page reload)

type Session struct {
	ID      int    `json:"id"`
	Name    string `json:"name"`
	Cwd     string `json:"cwd"`
	Exited  bool   `json:"exited"`
	Code    int    `json:"code"`
	Created int64  `json:"created"`
	Project string `json:"project"` // project id, "" for plain terminals
	Run     string `json:"run"`     // command typed into the shell at start
	Key     string `json:"key"`     // id of the OpenRouter key, "" for other sessions

	end     func() // cleans up after the process, may be nil
	endOnce sync.Once

	tap    io.Writer     // also receives the output, may be nil
	exited chan struct{} // closed once Code is known

	pty  Pty
	mu   sync.Mutex
	buf  []byte
	sub  *subscriber
	done chan struct{}
}

type subscriber struct {
	ch   chan []byte
	quit chan struct{}
}

type TermManager struct {
	mu       sync.Mutex
	next     int
	sessions map[int]*Session
}

func NewTermManager() *TermManager { return &TermManager{sessions: map[int]*Session{}} }

func (m *TermManager) Start(name, cmdline, dir, initial, project string, cols, rows int) (*Session, error) {
	return m.start(&Session{Name: name, Cwd: dir, Project: project, Run: initial}, cmdline, nil, cols, rows)
}

func (m *TermManager) start(s *Session, cmdline string, extraEnv []string, cols, rows int) (*Session, error) {
	if cols <= 0 {
		cols = 120
	}
	if rows <= 0 {
		rows = 30
	}
	env := append(os.Environ(), "TERM=xterm-256color", "COLORTERM=truecolor", "TERM_PROGRAM=sparky-terminal")
	env = mergeEnv(env, extraEnv)
	p, err := startPty(cmdline, s.Cwd, env, cols, rows)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	m.next++
	s.ID, s.Created, s.pty, s.done = m.next, time.Now().Unix(), p, make(chan struct{})
	s.exited = make(chan struct{})
	m.sessions[s.ID] = s
	m.mu.Unlock()

	go s.readLoop()
	go func() {
		code, _ := p.Wait()
		s.mu.Lock()
		s.Exited, s.Code = true, code
		s.mu.Unlock()
		close(s.exited)
		// Give the read loop a moment to flush the final output.
		time.Sleep(150 * time.Millisecond)
		p.Close()
		s.cleanup()
	}()
	if initial := s.Run; initial != "" {
		go func() {
			time.Sleep(400 * time.Millisecond) // let the shell print its prompt first
			p.Write([]byte(initial + "\r"))
		}()
	}
	return s, nil
}

// mergeEnv adds variables, replacing existing ones: Windows uses the first of two.
func mergeEnv(env, extra []string) []string {
	out := make([]string, 0, len(env)+len(extra))
	for _, e := range env {
		name, _, _ := strings.Cut(e, "=")
		if !slices.ContainsFunc(extra, func(x string) bool {
			n, _, _ := strings.Cut(x, "=")
			return strings.EqualFold(n, name)
		}) {
			out = append(out, e)
		}
	}
	return append(out, extra...)
}

func (s *Session) cleanup() {
	if s.end != nil {
		s.endOnce.Do(s.end)
	}
}

func (s *Session) readLoop() {
	defer close(s.done)
	b := make([]byte, 64*1024)
	for {
		n, err := s.pty.Read(b)
		if n > 0 {
			data := append([]byte(nil), b[:n]...)
			if s.tap != nil {
				s.tap.Write(data)
			}
			s.mu.Lock()
			s.buf = append(s.buf, data...)
			if len(s.buf) > scrollbackBytes {
				s.buf = append([]byte(nil), s.buf[len(s.buf)-scrollbackBytes*3/4:]...)
			}
			sub := s.sub
			s.mu.Unlock()
			if sub != nil {
				select {
				case sub.ch <- data:
				case <-sub.quit:
				}
			}
		}
		if err != nil {
			return
		}
	}
}

func (m *TermManager) Get(id int) *Session {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[id]
}

func (m *TermManager) List() []Session {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := []Session{}
	for _, s := range m.sessions {
		s.mu.Lock()
		out = append(out, Session{ID: s.ID, Name: s.Name, Cwd: s.Cwd, Exited: s.Exited, Code: s.Code, Created: s.Created, Project: s.Project, Run: s.Run, Key: s.Key})
		s.mu.Unlock()
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (m *TermManager) Kill(id int) {
	m.mu.Lock()
	s := m.sessions[id]
	delete(m.sessions, id)
	m.mu.Unlock()
	if s != nil {
		s.pty.Close()
		s.cleanup()
	}
}

func (m *TermManager) KillAll() {
	m.mu.Lock()
	ids := make([]int, 0, len(m.sessions))
	for id := range m.sessions {
		ids = append(ids, id)
	}
	m.mu.Unlock()
	// At the same time, since closing a stuck shell takes a moment.
	var wg sync.WaitGroup
	for _, id := range ids {
		wg.Add(1)
		go func() {
			defer wg.Done()
			m.Kill(id)
		}()
	}
	wg.Wait()
}

// ServeWS attaches a websocket view to a session. Binary frames carry terminal
// bytes in both directions; text frames carry JSON control messages.
func (m *TermManager) ServeWS(w http.ResponseWriter, r *http.Request) {
	id, _ := strconv.Atoi(r.URL.Query().Get("id"))
	s := m.Get(id)
	if s == nil {
		http.Error(w, "no such session", 404)
		return
	}
	c, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	c.SetReadLimit(16 << 20)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	sub := &subscriber{ch: make(chan []byte, 512), quit: make(chan struct{})}
	s.mu.Lock()
	if old := s.sub; old != nil {
		close(old.quit)
	}
	replay := append([]byte(nil), s.buf...)
	s.sub = sub
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		if s.sub == sub {
			s.sub = nil
		}
		s.mu.Unlock()
		select {
		case <-sub.quit:
		default:
			close(sub.quit)
		}
	}()

	// writer
	go func() {
		defer cancel()
		if len(replay) > 0 {
			if c.Write(ctx, websocket.MessageBinary, replay) != nil {
				return
			}
		}
		for {
			select {
			case data := <-sub.ch:
				// coalesce whatever else is already queued into one frame
				for more := true; more && len(data) < 256*1024; {
					select {
					case d := <-sub.ch:
						data = append(data, d...)
					default:
						more = false
					}
				}
				if c.Write(ctx, websocket.MessageBinary, data) != nil {
					return
				}
			case <-s.done:
				// drain remaining output, then report exit
				for {
					select {
					case d := <-sub.ch:
						c.Write(ctx, websocket.MessageBinary, d)
						continue
					default:
					}
					break
				}
				time.Sleep(200 * time.Millisecond)
				s.mu.Lock()
				code := s.Code
				s.mu.Unlock()
				msg, _ := json.Marshal(map[string]any{"type": "exit", "code": code})
				c.Write(ctx, websocket.MessageText, msg)
				return
			case <-sub.quit:
				c.Close(websocket.StatusNormalClosure, "replaced")
				return
			case <-ctx.Done():
				return
			}
		}
	}()

	// reader
	for {
		typ, data, err := c.Read(ctx)
		if err != nil {
			return
		}
		if typ == websocket.MessageBinary {
			s.pty.Write(data)
			continue
		}
		var msg struct {
			Type string `json:"type"`
			Cols int    `json:"cols"`
			Rows int    `json:"rows"`
		}
		if json.Unmarshal(data, &msg) == nil && msg.Type == "resize" && msg.Cols > 0 && msg.Rows > 0 {
			s.pty.Resize(msg.Cols, msg.Rows)
		}
	}
}
