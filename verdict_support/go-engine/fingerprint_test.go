package goengine

import "testing"

func TestSimilarityIdentifiesTheSameMachine(t *testing.T) {
	base := Fingerprint{UserAgent: "Mozilla/5.0 Chrome/130", Language: "en-IN", Timezone: "Asia/Kolkata", Platform: "Win32", ScreenWidth: 1920, ScreenHeight: 1080, HardwareConcurrency: 8}
	updated := base
	updated.UserAgent = "Mozilla/5.0 Chrome/131"
	if score := Similarity(base, updated); score < 0.8 {
		t.Fatalf("a browser update should stay the same device, got %v", score)
	}
}

func TestSimilaritySeparatesDifferentMachines(t *testing.T) {
	a := Fingerprint{UserAgent: "Mozilla/5.0 Chrome/130", Language: "en-IN", Timezone: "Asia/Kolkata", Platform: "Win32", ScreenWidth: 1920, ScreenHeight: 1080, HardwareConcurrency: 8}
	b := Fingerprint{UserAgent: "Mozilla/5.0 Safari/17", Language: "fr-FR", Timezone: "Europe/Paris", Platform: "MacIntel", ScreenWidth: 1366, ScreenHeight: 768, HardwareConcurrency: 4}
	if score := Similarity(a, b); score > 0.35 {
		t.Fatalf("different machines scored too high: %v", score)
	}
}

func TestSimilarityHandlesEmptyInput(t *testing.T) {
	if score := Similarity(Fingerprint{}, Fingerprint{}); score != 0 {
		t.Fatalf("expected 0 for empty fingerprints, got %v", score)
	}
}
