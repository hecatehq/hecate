package agentadapters

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
)

// The SDK drains earlier notifications before returning a response, but a
// notification following session/new can also overtake the caller. Buffer only
// during that window, and bind it only once the peer confirms its session ID.
// updateMu serializes setup transitions with the FIFO notification handler.
func (c *acpV2Connection) receiveUpdate(ctx context.Context, raw json.RawMessage) error {
	var p struct {
		ID     string                     `json:"sessionId"`
		Update map[string]json.RawMessage `json:"update"`
	}
	if json.Unmarshal(raw, &p) != nil || !validV2ID(p.ID) || p.Update == nil {
		return errors.New("invalid ACP session update")
	}
	kind := v2String(p.Update["sessionUpdate"])
	c.mu.Lock()
	v := c.views[p.ID]
	if v == nil {
		if c.creating && len(raw)+c.earlyBytes <= 1<<20 {
			c.earlyUpdates = append(c.earlyUpdates, raw)
			c.earlyBytes += len(raw)
		}
		c.mu.Unlock()
		return nil
	}
	if v.dormant {
		c.mu.Unlock()
		return nil
	}
	if v.startSync {
		// Retire the root's previous projection only when the replacement
		// starts. A rejection can leave the root's original state intact.
		replay := v.replayExpected
		if replay {
			c.mu.Unlock()
			c.releaseRoutes(p.ID)
			c.mu.Lock()
			if c.views[p.ID] != v || c.disconnected {
				c.mu.Unlock()
				return nil
			}
		}
		c.clearChildrenLocked(p.ID)
		if replay {
			c.clearEntitiesLocked(p.ID)
			v = c.viewLocked(p.ID)
		}
		v.startSync = false
		v.resuming = true
		v.replaying = replay
		v.replayExpected = replay
		v.state = ""
		v.stopReason = ""
		v.background = nil
	}
	if kind == "replay_complete" {
		if v.resuming && !v.replaying {
			v.invalidReplay = true
		}
		v.replaying = false
		c.mu.Unlock()
		return nil
	}
	if kind == "state_update" && v.replaying {
		v.invalidReplay = true
		c.mu.Unlock()
		return nil
	}
	c.mu.Unlock()
	if kind == "state_update" {
		c.updateState(p.ID, p.Update)
		return nil
	}
	return c.projectUpdate(ctx, p.ID, p.Update)
}

func (c *acpV2Connection) beginSetup(id string, replay bool) error {
	c.updateMu.Lock()
	defer c.updateMu.Unlock()
	if id == "" {
		c.creating = true
		return nil
	}
	c.mu.Lock()
	if !validV2ID(id) || c.isChildLocked(id) || c.prompts[id] != nil {
		c.mu.Unlock()
		return errors.New("cannot resume a child or replace an active prompt")
	}
	v := c.viewLocked(id)
	v.resuming = true
	v.startSync = true
	v.replayExpected = replay
	// A resume revokes every descendant's state and capabilities, even
	// when rejected. Keep only the parent links so that a known child ID
	// can never become an independent root through a failed resume.
	for child, prior := range c.views {
		if child != id && c.rootLocked(child) == id {
			*prior = v2SessionView{parent: prior.parent, dormant: true}
			c.clearOutputsLocked(child)
		}
	}
	c.mu.Unlock()
	c.retireRoutes(id, true)
	return nil
}

func (c *acpV2Connection) endSetup(ctx context.Context, id string, success bool) error {
	c.updateMu.Lock()
	defer c.updateMu.Unlock()
	if c.creating {
		pending := c.earlyUpdates
		c.earlyUpdates = nil
		c.earlyBytes = 0
		c.creating = false
		if !success {
			return nil
		}
		c.mu.Lock()
		if !validV2ID(id) || c.views[id] != nil {
			c.mu.Unlock()
			return errors.New("invalid or duplicate ACP v2 session ID")
		}
		c.viewLocked(id).state = "idle"
		c.mu.Unlock()
		for _, raw := range pending {
			if err := c.receiveUpdate(ctx, raw); err != nil {
				return err
			}
		}
		return nil
	}
	c.mu.Lock()
	root := c.views[id]
	complete := root != nil && !root.startSync && root.state != ""
	if root != nil && !success && root.startSync && root.state != "" {
		root.resuming = false
		root.startSync = false
		root.replayExpected = false
		c.mu.Unlock()
		return nil
	}
	for key, v := range c.views {
		if c.rootLocked(key) != id {
			continue
		}
		complete = complete && !v.replaying && !v.invalidReplay
		v.resuming = false
		v.replayExpected = false
	}
	if success && complete {
		// Capabilities observed after the replay marker become usable only
		// at the successful response. Never revive a pre-resume token.
		for key, route := range c.routes {
			if route.owner != nil && c.rootLocked(key.session) == id {
				route.token = ""
				if c.allowsStopLocked(key) {
					route.token = rand.Text()
				}
			}
		}
	}
	c.mu.Unlock()
	if !success || !complete {
		c.forget(id)
		return errors.New("incomplete ACP v2 session resume")
	}
	return nil
}
