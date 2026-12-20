package main

import (
	"os"
	"sync"
	"syscall"
	"testing"
	"time"
)

// A shell that is still starting can miss the pseudo console's close request.
// Close must not return while it is alive, or it lingers and locks its folder.
func TestCloseEndsStartingShell(t *testing.T) {
	const rounds, parallel = 8, 5
	for r := 0; r < rounds; r++ {
		var wg sync.WaitGroup
		for i := 0; i < parallel; i++ {
			wg.Add(1)
			go func(delay time.Duration) {
				defer wg.Done()
				p, err := startPty("cmd.exe", t.TempDir(), os.Environ(), 80, 25)
				if err != nil {
					t.Error(err)
					return
				}
				go func() { // drain output, as a session does
					b := make([]byte, 4096)
					for {
						if _, err := p.Read(b); err != nil {
							return
						}
					}
				}()
				const synchronize, terminate = 0x100000, 0x1
				h, err := syscall.OpenProcess(synchronize|terminate, false, uint32(p.(*winPty).c.Pid()))
				if err != nil {
					p.Close()
					t.Error(err)
					return
				}
				defer syscall.CloseHandle(h)
				time.Sleep(delay)
				p.Close()
				if ev, _ := syscall.WaitForSingleObject(h, 0); ev != syscall.WAIT_OBJECT_0 {
					t.Errorf("shell closed after %v is still running", delay)
					syscall.TerminateProcess(h, 1)
					syscall.WaitForSingleObject(h, 3000)
				}
			}(time.Duration(i*10) * time.Millisecond)
		}
		wg.Wait()
	}
}
