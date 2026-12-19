package goengine

import (
	"math"
	"strings"
)

type Fingerprint struct {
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
	ratio := float64(width) / float64(height)
	shape := "landscape"
	if ratio < 0.9 {
		shape = "portrait"
	}
	return shape + ":" + map[bool]string{true: "small", false: "large"}[width*height < 900_000]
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

// Similarity returns 0..1 for how likely two fingerprints are the same device.
// Setup signals (platform, timezone, screen shape, cores) weigh more than a
// version-bumped user agent, so a browser update does not look like a new
// device while a genuinely different machine does.
func Similarity(a, b Fingerprint) float64 {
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
