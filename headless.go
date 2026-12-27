//go:build headless

package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// Exit codes of "sparky run" that are not the agent's own.
const (
	exitTimeout = 124
	exitUsage   = 125
)

func openWindow(string, string, bool) {
	fmt.Fprintln(os.Stderr, "sparky: this build has no window. Use -serve, or: sparky run -- <command>")
	os.Exit(exitUsage)
}

func subcommand(args []string) (code int, ok bool) {
	if len(args) == 0 || args[0] != "run" {
		return 0, false
	}
	return runAgent(args[1:], os.Stdout), true
}

// runAgent runs one command in a Sparky terminal and returns its exit code. With
// -listen, the session can be watched, and typed into, in a browser.
func runAgent(args []string, out io.Writer) int {
	fs := flag.NewFlagSet("sparky run", flag.ContinueOnError)
	dir := fs.String("dir", ".", "folder to run in")
	timeout := fs.Duration("timeout", 10*time.Minute, "end the agent after this long")
	logFile := fs.String("log", "", "also write the output to this file")
	listen := fs.String("listen", "", "address to watch the session on, e.g. 127.0.0.1:7681")
	fs.Usage = func() {
		fmt.Fprintln(fs.Output(), "usage: sparky run [flags] -- command [arguments]")
		fs.PrintDefaults()
	}
	if err := fs.Parse(args); err != nil {
		return exitUsage
	}
	if fs.NArg() == 0 || *timeout <= 0 {
		fs.Usage()
		return exitUsage
	}
	code, err := runSession(*dir, *logFile, *listen, *timeout, fs.Args(), out)
	if err != nil {
		fmt.Fprintln(os.Stderr, "sparky run:", err)
	}
	return code
}

func runSession(dir, logFile, listen string, timeout time.Duration, command []string, out io.Writer) (int, error) {
	dir, err := filepath.Abs(dir)
	if err != nil {
		return exitUsage, err
	}
	ws := &Workspace{}
	if err := ws.SetRoot(dir); err != nil {
		return exitUsage, err
	}
	if logFile != "" {
		f, err := os.Create(logFile)
		if err != nil {
			return exitUsage, err
		}
		defer f.Close()
		out = io.MultiWriter(out, f)
	}
	terms := NewTermManager()
	defer terms.KillAll()

	// Listen before starting, so an address in use is reported without running the agent.
	if listen != "" {
		loadConfig()
		token := randomHex(16)
		ln, err := net.Listen("tcp", listen)
		if err != nil {
			return exitUsage, err
		}
		srv := &http.Server{Handler: newMux(ws, terms, token)}
		go srv.Serve(ln)
		defer srv.Close()
		// Not part of the log: the token lets anyone who can reach the address type into the session.
		fmt.Fprintf(os.Stderr, "sparky: http://%s/?t=%s\n", ln.Addr(), token)
	}

	quoted := make([]string, len(command))
	for i, c := range command {
		quoted[i] = "'" + strings.ReplaceAll(c, "'", `'\''`) + "'"
	}
	s, err := terms.start(&Session{Name: commandName(command[0]), Cwd: dir, tap: out}, strings.Join(quoted, " "), nil, 0, 0)
	if err != nil {
		return exitUsage, err
	}
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(stop)
	select {
	case <-s.exited:
		// Processes the agent left behind may hold the terminal open; the manager closes it shortly.
		select {
		case <-s.done:
		case <-time.After(5 * time.Second):
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.Code, nil
	case <-time.After(timeout):
		return exitTimeout, fmt.Errorf("stopped after %v", timeout)
	case <-stop:
		return 130, errors.New("interrupted")
	}
}
