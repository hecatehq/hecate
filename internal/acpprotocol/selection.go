// Package acpprotocol selects ACP versions for Hecate-owned endpoints.
package acpprotocol

import (
	"os"
	"strings"
)

type Mode uint8

const (
	Auto Mode = iota
	V1
	V2
)

// Selection is read when a peer starts. A per-endpoint setting takes
// precedence over the old global switch. Invalid settings stay on v1.
func Selection(key string) Mode {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(key))) {
	case "auto":
		return Auto
	case "v1":
		return V1
	case "v2":
		return V2
	case "":
		switch strings.TrimSpace(os.Getenv("HECATE_EXPERIMENTAL_ACP_V2")) {
		case "":
			return Auto
		case "1":
			return V2
		}
	}
	return V1
}
