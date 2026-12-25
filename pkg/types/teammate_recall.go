package types

import "errors"

var ErrTeammateRecallStale = errors.New("private lessons or their destination changed; start fresh or review again")

// TeammateRecall is a frozen grant for one native task, not a second copy
// of the notebook. Revalidate it at admission and every provider dispatch.
// Neither the digest nor the provider instance belongs in public receipts.
type TeammateRecall struct {
	Provider string
	Model    string
	Instance ProviderInstanceIdentity
	Lessons  []TeammateLessonRef
	Bytes    int
	Digest   string
}

type TeammateLessonRef struct {
	ID       string
	Scope    string
	Reason   string
	Version  int
	Selected bool
}

// TeammateDelivery accounts for the complete selection as a unit. An
// attempt without a confirmed send means disclosure is uncertain.
type TeammateDelivery struct {
	Attempts int
	Sent     int
	Withheld int
}
