package main

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
)

func TestOpenRouterKeys(t *testing.T) {
	tmp := t.TempDir()
	cfgPath = filepath.Join(tmp, "config.json")
	const issued, pasted = "sk-or-v1-issued-1111", "sk-or-v1-pasted-2222"
	challenge := ""
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/auth/keys":
			var b map[string]string
			json.NewDecoder(r.Body).Decode(&b)
			sum := sha256.Sum256([]byte(b["code_verifier"]))
			if b["code"] != "good" || base64.RawURLEncoding.EncodeToString(sum[:]) != challenge {
				http.Error(w, "no", 403)
				return
			}
			writeJSON(w, map[string]string{"key": issued})
		case "/api/v1/key":
			if a := r.Header.Get("Authorization"); a != "Bearer "+issued && a != "Bearer "+pasted {
				http.Error(w, "no", 401)
				return
			}
			w.Write([]byte(`{"data":{"limit":10,"limit_remaining":7.5}}`))
		}
	}))
	defer fake.Close()
	old := openRouterURL
	openRouterURL = fake.URL
	defer func() { openRouterURL = old }()

	mux := newMux(&Workspace{}, NewTermManager(), "tok")
	call := func(method, target, body, cookie string, want int) string {
		t.Helper()
		r := httptest.NewRequest(method, target, strings.NewReader(body))
		r.Host = "127.0.0.1:4321"
		r.Header.Set("Cookie", cookie)
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: %d %s", method, target, w.Code, w.Body)
		}
		return w.Body.String()
	}
	login := func() (state string) {
		var l struct{ URL, State string }
		json.Unmarshal([]byte(call("POST", "/api/openrouter/login", "", "adt=tok", 200)), &l)
		u, _ := url.Parse(l.URL)
		q := u.Query()
		if q.Get("callback_url") != "http://localhost:4321/openrouter/callback" || q.Get("limit") == "" || q.Get("expiration") == "" || q.Get("state") != l.State {
			t.Fatalf("login url: %s", l.URL)
		}
		challenge = q.Get("code_challenge")
		return l.State
	}

	call("GET", "/api/openrouter/keys", "", "", 403) // only the callback is open
	call("GET", "/openrouter/callback?state=guess&code=good", "", "", 400)
	st := login()
	if s := call("GET", "/api/openrouter/login?state="+st, "", "adt=tok", 200); s != "{\"key\":\"\"}\n" {
		t.Fatalf("pending: %s", s)
	}
	call("GET", "/openrouter/callback?state="+st+"&code=good", "", "", 200)
	var done struct{ Key string }
	json.Unmarshal([]byte(call("GET", "/api/openrouter/login?state="+st, "", "adt=tok", 200)), &done)
	if done.Key == "" {
		t.Fatal("no key after login")
	}
	call("GET", "/openrouter/callback?state="+st+"&code=good", "", "", 400) // once only
	st = login()
	call("GET", "/openrouter/callback?state="+st+"&code=bad", "", "", 502)
	if s := call("GET", "/api/openrouter/login?state="+st, "", "adt=tok", 200); !strings.Contains(s, "error") {
		t.Fatalf("failed login: %s", s)
	}

	call("POST", "/api/openrouter/keys", `{"key":"wrong"}`, "adt=tok", 400)
	call("POST", "/api/openrouter/keys", `{"key":" `+pasted+` "}`, "adt=tok", 200)
	call("POST", "/api/openrouter/keys", `{"key":"`+pasted+`"}`, "adt=tok", 200) // not saved twice
	list := call("GET", "/api/openrouter/keys", "", "adt=tok", 200)
	if strings.Count(list, `"status":"ok"`) != 2 || !strings.Contains(list, "7.5") || strings.Contains(list, "sk-or") || strings.Contains(list, "sealed") {
		t.Fatalf("list: %s", list)
	}
	if s, err := NewOpenRouter().Secret(done.Key); err != nil || s != issued {
		t.Fatalf("secret: %q %v", s, err)
	}
	if runtime.GOOS == "windows" {
		var saved []OrKey
		b, _ := os.ReadFile(keysFile())
		json.Unmarshal(b, &saved)
		for _, k := range saved {
			if strings.Contains(string(k.Sealed), "sk-or") {
				t.Fatal("key stored in the clear")
			}
		}
	}
	call("DELETE", "/api/openrouter/keys?id="+done.Key, "", "adt=tok", 200)
	if _, err := NewOpenRouter().Secret(done.Key); err == nil {
		t.Fatal("key was not removed")
	}
}

func TestMergeEnvReplaces(t *testing.T) {
	got := mergeEnv([]string{"A=1", "openrouter_api_key=old", "B=2"}, []string{"OPENROUTER_API_KEY=new"})
	if !slices.Equal(got, []string{"A=1", "B=2", "OPENROUTER_API_KEY=new"}) {
		t.Fatal(got)
	}
}

func TestSandboxVolumePerFolder(t *testing.T) {
	if sandboxVolume("/a/b") == sandboxVolume("/a/c") || sandboxVolume("/a/b") != sandboxVolume("/a/b/") {
		t.Fatal("each folder needs exactly one volume")
	}
}
