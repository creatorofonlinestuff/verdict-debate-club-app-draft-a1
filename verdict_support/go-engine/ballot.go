// Package goengine contains the CPU-cheap debate engines served from
// api/go/*.go on Vercel. The api handlers are self-contained copies (Vercel
// compiles each api file alone); this package is the canonical, testable
// version - keep the two in sync.
package goengine

import "sort"

type Ballot struct {
	Judge         string             `json:"judge"`
	Ranks         []string           `json:"ranks"`
	SpeakerPoints map[string]float64 `json:"speakerPoints"`
}

type Standing struct {
	Team    string  `json:"team"`
	Wins    int     `json:"wins"`
	Points  float64 `json:"points"`
	RankSum int     `json:"rankSum"`
}

// Tabulate folds judge ballots into standings: wins first, then speaker
// points, then the lower rank sum, then team name for a stable order.
func Tabulate(ballots []Ballot) []Standing {
	byTeam := map[string]*Standing{}
	get := func(team string) *Standing {
		if standing, ok := byTeam[team]; ok {
			return standing
		}
		standing := &Standing{Team: team}
		byTeam[team] = standing
		return standing
	}
	for _, ballot := range ballots {
		for index, team := range ballot.Ranks {
			if team == "" {
				continue
			}
			standing := get(team)
			standing.RankSum += index + 1
			if index == 0 {
				standing.Wins++
			}
			standing.Points += ballot.SpeakerPoints[team]
		}
	}
	standings := make([]Standing, 0, len(byTeam))
	for _, standing := range byTeam {
		standings = append(standings, *standing)
	}
	sort.SliceStable(standings, func(i, j int) bool {
		a, b := standings[i], standings[j]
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
	return standings
}
