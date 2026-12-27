package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// sparky-media is the command agents use. It is a copy of Sparky under another
// name, so there is nothing else to install. Pi's container has its own version
// in sandbox/sparky-media, which takes the same arguments.
const mediaCommandName = "sparky-media"

const mediaUsage = `usage:
  sparky-media models
  sparky-media image --out FILE [--model ID] [--aspect 16:9] [--size 1K] [--force] "what the image shows"
`

func isMediaCommand(program string) bool {
	name := strings.ToLower(filepath.Base(program))
	return strings.TrimSuffix(name, ".exe") == mediaCommandName
}

var installMedia sync.Mutex

var mediaProgram = os.Executable // tests use another one

// installMediaCommand puts the command in a folder of its own and returns that folder.
func installMediaCommand() (string, error) {
	installMedia.Lock()
	defer installMedia.Unlock()
	self, err := mediaProgram()
	if err != nil {
		return "", err
	}
	program, err := os.ReadFile(self)
	if err != nil {
		return "", err
	}
	name := mediaCommandName
	if runtime.GOOS == "windows" {
		name += ".exe"
		if err := makeConsoleProgram(program); err != nil {
			return "", err
		}
	}
	dir := filepath.Join(filepath.Dir(cfgPath), "bin")
	file := filepath.Join(dir, name)
	if old, err := os.ReadFile(file); err == nil && bytes.Equal(old, program) {
		return dir, nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	tmp := file + "." + randomHex(4) + ".tmp"
	if err := os.WriteFile(tmp, program, 0o755); err != nil {
		return "", err
	}
	defer os.Remove(tmp) // no-op once renamed
	return dir, os.Rename(tmp, file)
}

// makeConsoleProgram marks a Windows program as a console program. Sparky itself is
// a window program, and shells neither wait for those nor show what they print.
func makeConsoleProgram(program []byte) error {
	const headerAt, subsystemAt, console = 0x3C, 4 + 20 + 68, 3
	if len(program) < headerAt+4 {
		return errors.New("not a Windows program")
	}
	pe := int(binary.LittleEndian.Uint32(program[headerAt:]))
	if pe < 0 || pe+subsystemAt+2 > len(program) || string(program[pe:pe+4]) != "PE\x00\x00" {
		return errors.New("not a Windows program")
	}
	binary.LittleEndian.PutUint16(program[pe+subsystemAt:], console)
	return nil
}

// mediaCommand runs the command and returns its exit code.
func mediaCommand(args []string, stdout, stderr io.Writer) int {
	err := runMediaCommand(args, stdout)
	if errors.Is(err, flag.ErrHelp) {
		fmt.Fprint(stdout, mediaUsage)
		return 0
	}
	if err != nil {
		fmt.Fprintln(stderr, "sparky-media:", err)
		return 1
	}
	return 0
}

func runMediaCommand(args []string, stdout io.Writer) error {
	if len(args) == 0 {
		return flag.ErrHelp
	}
	switch args[0] {
	case "models":
		var got modelsReply
		if err := askSparky("GET", "/media/models", nil, &got); err != nil {
			return err
		}
		fmt.Fprintf(stdout, "%s\nThe first is the default. This session has spent $%.4f of $%.2f.\n", strings.Join(got.Models, "\n"), got.Spent, got.Limit)
		return nil
	case "image":
		return makeImage(args[1:], stdout)
	case "help", "-h", "--help":
		return flag.ErrHelp
	}
	return fmt.Errorf("unknown command %q\n%s", args[0], mediaUsage)
}

func makeImage(args []string, stdout io.Writer) error {
	fs := flag.NewFlagSet("image", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	var req imageRequest
	fs.StringVar(&req.Model, "model", "", "")
	fs.StringVar(&req.Aspect, "aspect", "", "")
	fs.StringVar(&req.Size, "size", "", "")
	out := fs.String("out", "", "")
	force := fs.Bool("force", false, "")
	words := []string{}
	for { // options may also come after the prompt
		if err := fs.Parse(args); err != nil {
			return err
		}
		if fs.NArg() == 0 {
			break
		}
		words = append(words, fs.Arg(0))
		args = fs.Args()[1:]
	}
	if len(words) != 1 {
		return errors.New("give one prompt, in quotes")
	}
	req.Prompt = words[0]
	if *out == "" {
		return errors.New("--out is needed: the file to save the image in")
	}
	req.Format = imageFormat(*out)
	if req.Format == "" {
		return errors.New("--out must end with .png, .jpg, .jpeg or .webp")
	}
	if _, err := os.Stat(*out); err == nil && !*force {
		return fmt.Errorf("%s already exists. Use --force to replace it", *out)
	}
	// Made before asking, so nobody pays for an image that can't be saved.
	tmp, err := os.CreateTemp(filepath.Dir(*out), ".sparky-media-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name()) // no-op once renamed
	defer tmp.Close()

	var got imageReply
	if err := askSparky("POST", "/media/image", req, &got); err != nil {
		return err
	}
	if _, err := tmp.Write(got.Image); err != nil {
		return err
	}
	if err := errors.Join(tmp.Chmod(0o644), tmp.Close()); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), *out); err != nil {
		return err
	}
	fmt.Fprintf(stdout, "saved %s (%s, %d KB)\n", *out, got.Type, (len(got.Image)+1023)/1024)
	fmt.Fprintf(stdout, "cost: $%.4f, source: OpenRouter; model: %s; this session: $%.4f of $%.2f\n", got.Cost, got.Model, got.Spent, got.Limit)
	if got.Type != "image/"+req.Format {
		fmt.Fprintf(stdout, "note: the model made %s, which doesn't match the file's name\n", got.Type)
	}
	if got.Note != "" {
		fmt.Fprintln(stdout, "note:", got.Note)
	}
	return nil
}

func imageFormat(file string) string {
	switch strings.ToLower(filepath.Ext(file)) {
	case ".png":
		return "png"
	case ".jpg", ".jpeg":
		return "jpeg"
	case ".webp":
		return "webp"
	}
	return ""
}

func askSparky(method, path string, body, reply any) error {
	base := os.Getenv("SPARKY_MEDIA_URL")
	if base == "" {
		return errors.New("this only works in a terminal that was started by Sparky")
	}
	data := []byte{}
	if body != nil {
		var err error
		if data, err = json.Marshal(body); err != nil {
			return err
		}
	}
	req, err := http.NewRequest(method, base+path, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+os.Getenv("SPARKY_MEDIA_PASS"))
	client := &http.Client{Timeout: 6 * time.Minute}
	res, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("could not reach Sparky: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		text, _ := io.ReadAll(io.LimitReader(res.Body, 2000))
		return errors.New(strings.TrimSpace(string(text)))
	}
	return json.NewDecoder(res.Body).Decode(reply)
}
