package goengine

import "testing"

func TestTabulateRanksWinsThenSpeakerPoints(t *testing.T) {
	standings := Tabulate([]Ballot{
		{Judge: "j1", Ranks: []string{"alpha", "beta"}, SpeakerPoints: map[string]float64{"alpha": 75, "beta": 74}},
		{Judge: "j2", Ranks: []string{"beta", "alpha"}, SpeakerPoints: map[string]float64{"alpha": 76.5, "beta": 76}},
	})
	if len(standings) != 2 {
		t.Fatalf("expected 2 standings, got %d", len(standings))
	}
	if standings[0].Team != "alpha" || standings[0].Wins != 1 || standings[0].RankSum != 3 {
		t.Fatalf("unexpected first standing: %+v", standings[0])
	}
	if standings[0].Points != 151.5 || standings[1].Points != 150 {
		t.Fatalf("speaker points not folded: %+v", standings)
	}
}

func TestTabulateEmptyAndMalformedBallots(t *testing.T) {
	if got := Tabulate(nil); len(got) != 0 {
		t.Fatalf("expected no standings, got %+v", got)
	}
	standings := Tabulate([]Ballot{{Judge: "j", Ranks: []string{"", "solo"}, SpeakerPoints: nil}})
	if len(standings) != 1 || standings[0].Team != "solo" || standings[0].RankSum != 2 {
		t.Fatalf("unexpected standings: %+v", standings)
	}
}
