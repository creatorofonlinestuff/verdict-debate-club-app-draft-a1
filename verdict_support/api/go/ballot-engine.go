// Vercel Go function: debate round ballot tabulation.
// Self-contained (Vercel compiles each api file alone); canonical tested
// version: go-engine/ballot.go - keep in sync.
package handler
import (
	"encoding/json"
	"io"
	"net/http"
	"sort"
)

type ballot struct {
	Judge         string             `json:"judge"`
	Ranks         []string           `json:"ranks"`
	SpeakerPoints map[string]float64 `json:"speakerPoints"`
}

type standing struct {
	Team    string  `json:"team"`
	Wins    int     `json:"wins"`
	Points  float64 `json:"points"`
	RankSum int     `json:"rankSum"`
}

func tabulate(ballots []ballot) []standing {
	byTeam := map[string]*standing{}
	get := func(team string) *standing {
		if current, ok := byTeam[team]; ok {
			return current
		}
		created := &standing{Team: team}
		byTeam[team] = created
		return created
	}
	for _, item := range ballots {
		for index, team := range item.Ranks {
			if team == "" {
				continue
			}
			row := get(team)
			row.RankSum += index + 1
			if index == 0 {
				row.Wins++
			}
			row.Points += item.SpeakerPoints[team]
		}
	}
	result := make([]standing, 0, len(byTeam))
	for _, row := range byTeam {
		result = append(result, *row)
	}
	sort.SliceStable(result, func(i, j int) bool {
		a, b := result[i], result[j]
		if a.Wins != b.Wins {
			return a.Wins > b.Wins
		}
		if a.Points != b.Points {
			return a.Points > b.Points
		}
		if a.RankSum != b.RankSum {
			return a.RankSum < b.RankSum
		}
		return a.Team < b.Team
	})
	return result
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func Handler(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "engine": "go-ballot"})
		return
	}
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "Use GET for health or POST with ballots."})
		return
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, 200_000))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "The request could not be read."})
		return
	}
	var payload struct {
		Ballots []ballot `json:"ballots"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Send JSON shaped as {\"ballots\":[{\"judge\",\"ranks\",\"speakerPoints\"}]}."})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"engine": "go-ballot", "standings": tabulate(payload.Ballots)})
}
