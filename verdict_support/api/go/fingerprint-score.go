// Vercel Go function: IP/device fingerprint similarity scoring.
// Self-contained (Vercel compiles each api file alone); canonical tested
// version: go-engine/fingerprint.go - keep in sync.
package handler
import (
	"encoding/json"
	"io"
	"math"
	"net/http"
	"strings"
)

type fingerprint struct {
	UserAgent           string `json:"userAgent"`
	Language            string `json:"language"`
	Timezone            string `json:"timezone"`
	Platform            string `json:"platform"`
	ScreenWidth         int    `json:"screenWidth"`
	ScreenHeight        int    `json:"screenHeight"`
	HardwareConcurrency int    `json:"hardwareConcurrency"`
}

func screenBucket(width, height int) string {
	if width <= 0 || height <= 0 {
		return ""
	}
	shape := "landscape"
	if float64(width)/float64(height) < 0.9 {
		shape = "portrait"
	}
	size := "large"
	if width*height < 900_000 {
		size = "small"
	}
	return shape + ":" + size
}

func browserFamily(userAgent string) string {
	lower := strings.ToLower(userAgent)
	switch {
	case strings.Contains(lower, "edg"):
		return "edge"
	case strings.Contains(lower, "firefox"):
		return "firefox"
	case strings.Contains(lower, "chrome") || strings.Contains(lower, "chromium"):
		return "chrome"
	case strings.Contains(lower, "safari"):
		return "safari"
	case lower == "":
		return ""
	default:
		return "other"
	}
}

func similarity(a, b fingerprint) float64 {
	total := 0.0
	score := 0.0
	add := func(weight float64, same bool) {
		total += weight
		if same {
			score += weight
		}
	}
	add(2.0, a.Platform != "" && strings.EqualFold(a.Platform, b.Platform))
	add(2.0, a.Timezone != "" && a.Timezone == b.Timezone)
	add(1.5, screenBucket(a.ScreenWidth, a.ScreenHeight) != "" && screenBucket(a.ScreenWidth, a.ScreenHeight) == screenBucket(b.ScreenWidth, b.ScreenHeight))
	add(1.5, a.HardwareConcurrency > 0 && a.HardwareConcurrency == b.HardwareConcurrency)
	add(1.0, a.Language != "" && strings.EqualFold(a.Language, b.Language))
	add(1.0, browserFamily(a.UserAgent) != "" && browserFamily(a.UserAgent) == browserFamily(b.UserAgent))
	if total == 0 {
		return 0
	}
	return math.Round((score/total)*1000) / 1000
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func Handler(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "engine": "go-fingerprint"})
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "Use GET for health or POST with two fingerprints."})
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 20_000))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "The request could not be read."})
		return
	}
	var payload struct {
		A fingerprint `json:"a"`
		B fingerprint `json:"b"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Send JSON shaped as {\"a\":{...},\"b\":{...}}."})
		return
	}
	score := similarity(payload.A, payload.B)
	writeJSON(w, http.StatusOK, map[string]any{"engine": "go-fingerprint", "similarity": score, "sameDevice": score >= 0.8})
}
