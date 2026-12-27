//go:build headless && !windows

package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRunAgent(t *testing.T) {
	dir := t.TempDir()
	log := filepath.Join(t.TempDir(), "out.log")
	run := func(args ...string) (int, string) {
		var out bytes.Buffer
		code := runAgent(append([]string{"-dir", dir, "-log", log}, args...), &out)
		return code, out.String()
	}
	// arguments arrive unchanged, the output is complete, and the exit code is the command's
	odd := `it's $HOME "x" ; echo no`
	code, out := run("--", "sh", "-c", `pwd; tty >/dev/null && echo terminal; printf '%s\n' "$1"; seq 20000; exit 7`, "sh", odd)
	if code != 7 || !strings.Contains(out, dir) || !strings.Contains(out, "terminal") || !strings.Contains(out, odd) || !strings.HasSuffix(strings.TrimSpace(out), "20000") {
		t.Fatalf("code %d, %d bytes: %.200s", code, len(out), out)
	}
	if b, _ := os.ReadFile(log); string(b) != out {
		t.Fatal("log differs from the output")
	}
	if code, _ := run("--", "/does/not/exist"); code == 0 {
		t.Fatal("missing command succeeded")
	}
	if code, _ := run(); code != exitUsage {
		t.Fatalf("no command: %d", code)
	}
}

// A timeout must also end what the agent started.
func TestRunAgentTimeout(t *testing.T) {
	start := time.Now()
	code := runAgent([]string{"-dir", t.TempDir(), "-timeout", "1s", "--", "sh", "-c", "sleep 98765 & sleep 98765"}, &bytes.Buffer{})
	if code != exitTimeout || time.Since(start) > 10*time.Second {
		t.Fatalf("code %d after %v", code, time.Since(start))
	}
	for end := time.Now().Add(5 * time.Second); ; time.Sleep(50 * time.Millisecond) {
		out, _ := exec.Command("sh", "-c", "cat /proc/[0-9]*/cmdline 2>/dev/null | tr '\\0' ' '").Output()
		if !strings.Contains(string(out), "sleep 98765 ") || strings.Count(string(out), "sleep 98765 ") == 0 {
			return
		}
		if time.Now().After(end) {
			t.Fatalf("still running: %s", out)
		}
	}
}
