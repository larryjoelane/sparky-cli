//go:build windows

package main

import (
	"context"
	"os"
	"os/exec"
	"sync"

	"github.com/UserExistsError/conpty"
)

// conpty frees its handles on every Close and never checks them afterwards, so
// closing twice or resizing after Close corrupts the heap. winPty guards both.
type winPty struct {
	c      *conpty.ConPty
	mu     sync.Mutex
	closed bool
}

func startPty(cmdline, dir string, env []string, cols, rows int) (Pty, error) {
	c, err := conpty.Start(cmdline,
		conpty.ConPtyDimensions(cols, rows),
		conpty.ConPtyWorkDir(dir),
		conpty.ConPtyEnv(env))
	if err != nil {
		return nil, err
	}
	return &winPty{c: c}, nil
}

func (p *winPty) Read(b []byte) (int, error)  { return p.c.Read(b) }
func (p *winPty) Write(b []byte) (int, error) { return p.c.Write(b) }
func (p *winPty) Resize(cols, rows int) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return os.ErrClosed
	}
	return p.c.Resize(cols, rows)
}
func (p *winPty) Close() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return nil
	}
	p.closed = true
	return p.c.Close()
}
func (p *winPty) Wait() (int, error) {
	code, err := p.c.Wait(context.Background())
	return int(code), err
}

func defaultShell() string {
	if p, err := exec.LookPath("pwsh.exe"); err == nil {
		return `"` + p + `" -NoLogo`
	}
	return "powershell.exe -NoLogo"
}

func openExternal(url string) {
	cmd := exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	cmd.Env = os.Environ()
	_ = cmd.Start()
}
