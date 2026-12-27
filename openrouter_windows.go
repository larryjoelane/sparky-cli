//go:build windows

package main

import (
	"encoding/base64"
	"encoding/binary"
	"errors"
	"syscall"
	"unicode/utf16"
	"unsafe"
)

var (
	crypt32       = syscall.NewLazyDLL("crypt32.dll")
	protectData   = crypt32.NewProc("CryptProtectData")
	unprotectData = crypt32.NewProc("CryptUnprotectData")
	localFree     = syscall.NewLazyDLL("kernel32.dll").NewProc("LocalFree")
)

type dataBlob struct {
	size uint32
	data *byte
}

func dpapi(proc *syscall.LazyProc, in []byte) ([]byte, error) {
	if len(in) == 0 {
		return nil, errors.New("no data")
	}
	src, out := dataBlob{uint32(len(in)), &in[0]}, dataBlob{}
	const uiForbidden = 0x1
	ok, _, err := proc.Call(uintptr(unsafe.Pointer(&src)), 0, 0, 0, 0, uiForbidden, uintptr(unsafe.Pointer(&out)))
	if ok == 0 {
		return nil, err
	}
	defer localFree.Call(uintptr(unsafe.Pointer(out.data)))
	return append([]byte(nil), unsafe.Slice(out.data, out.size)...), nil
}

// sealSecret encrypts with the Windows account, so only this user can read it.
func sealSecret(b []byte) ([]byte, error) { return dpapi(protectData, b) }
func openSecret(b []byte) ([]byte, error) { return dpapi(unprotectData, b) }

// Everything variable comes from the environment, never from the script's text,
// so a folder name can't be run as a command.
const sandboxScript = `
$d = $env:SPARKY_DOCKER
& $d info *> $null
if ($LASTEXITCODE) {
  Write-Host 'Starting Docker Desktop. This can take a few minutes...'
  & $d desktop start *> $null
  & $d info *> $null
  if ($LASTEXITCODE) { Write-Host 'Docker is not running. Start Docker Desktop, then press Enter.'; exit 1 }
}
& $d image inspect $env:SPARKY_IMAGE *> $null
if ($LASTEXITCODE) {
  Write-Host 'Building the sandbox. This happens once and can take a few minutes...'
  & $d build -t $env:SPARKY_IMAGE $env:SPARKY_BUILD
  if ($LASTEXITCODE) { exit 1 }
}
$pi = @('pi'); if ($env:SPARKY_SKILL) { $pi += $env:SPARKY_SKILL -split ' ' }; if ($env:SPARKY_RESUME) { $pi += $env:SPARKY_RESUME }
& $d run --rm -it --init --name $env:SPARKY_NAME --cap-drop ALL --security-opt no-new-privileges -e OPENROUTER_API_KEY -e SPARKY_MEDIA_URL -e SPARKY_MEDIA_PASS -e TERM=xterm-256color -e COLORTERM=truecolor -v $env:SPARKY_MOUNT -v $env:SPARKY_STATE $env:SPARKY_IMAGE @pi
exit $LASTEXITCODE
`

func sandboxCommand() string {
	u := utf16.Encode([]rune(sandboxScript))
	b := make([]byte, 0, len(u)*2)
	for _, c := range u {
		b = binary.LittleEndian.AppendUint16(b, c)
	}
	return "powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -EncodedCommand " + base64.StdEncoding.EncodeToString(b)
}
