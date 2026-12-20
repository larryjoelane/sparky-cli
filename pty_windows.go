//go:build windows

package main

import (
	"context"
	"os"
	"os/exec"
	"sync"
	"syscall"

	"github.com/UserExistsError/conpty"
)

// conpty frees its handles on every Close and never checks them afterwards, so
// closing twice or resizing after Close corrupts the heap. winPty guards both.
type winPty struct {
	c      *conpty.ConPty
	proc   syscall.Handle // our own handle to the shell, 0 if it could not be opened
	mu     sync.Mutex
	closed bool
}

const (
	processTerminate = 0x1
	synchronize      = 0x100000
	closeGraceMs     = 2000 // how long a shell may take to exit before it is ended
)

func startPty(cmdline, dir string, env []string, cols, rows int) (Pty, error) {
	c, err := conpty.Start(cmdline,
		conpty.ConPtyDimensions(cols, rows),
		conpty.ConPtyWorkDir(dir),
		conpty.ConPtyEnv(env))
	if err != nil {
		return nil, err
	}
	// conpty still holds the process here, so the id can't have been reused.
	proc, err := syscall.OpenProcess(processTerminate|synchronize, false, uint32(c.Pid()))
	if err != nil {
		proc = 0
	}
	return &winPty{c: c, proc: proc}, nil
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

// Close asks the shell to exit by closing its console, and ends it if it doesn't.
// A shell that is still starting can miss the request; it would otherwise stay
// running without a window and keep its folder locked.
func (p *winPty) Close() error {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return nil
	}
	p.closed = true
	err := p.c.Close()
	if p.proc != 0 {
		if ev, _ := syscall.WaitForSingleObject(p.proc, closeGraceMs); ev != syscall.WAIT_OBJECT_0 {
			syscall.TerminateProcess(p.proc, 1)
			syscall.WaitForSingleObject(p.proc, closeGraceMs)
		}
		syscall.CloseHandle(p.proc)
		p.proc = 0
	}
	return err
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
