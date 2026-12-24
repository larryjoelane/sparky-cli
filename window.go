//go:build !headless

package main

import (
	"strings"

	webview "github.com/webview/webview_go"
)

// The desktop app has no subcommands: its argument is a folder, even one named "run".
func subcommand([]string) (code int, ok bool) { return 0, false }

func openWindow(url, root string, debug bool) {
	w := webview.New(debug)
	defer w.Destroy()
	w.SetTitle("Sparky Terminal — " + root)
	w.SetSize(1500, 950, webview.HintNone)
	w.Bind("openExternal", func(u string) {
		if strings.HasPrefix(u, "http://") || strings.HasPrefix(u, "https://") {
			openExternal(u)
		}
	})
	w.Bind("setTitle", func(t string) { w.SetTitle(t) })
	w.Navigate(url)
	w.Run()
}
