package agentadapters

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"strings"
	"weak"
)

// A v2 entity is named within its own native session. An activity owner only
// captures immutable, durable callbacks. It must never retain the Run callback,
// the turn itself, or attachment bodies.
type v2Scope struct{ session, kind, id string }
type v2ActivityOwner struct {
	message string
	emit    func(string, Activity)
	closed  func(string)
}

type v2ActivityRoute struct {
	owner *v2ActivityOwner
	// A completed tool can receive a final patch while the same prompt is
	// active. Keep identity without retaining the durable callback graph.
	origin         weak.Pointer[v2ActivityOwner]
	scopeID, token string
	last           Activity
}

type ActivityTarget struct{ MessageID, ActivityID string }

func (c *acpV2Connection) rootLocked(id string) string {
	for v := c.views[id]; v != nil; v = c.views[id] {
		if v.parent == "" {
			return id
		}
		id = v.parent
	}
	return ""
}

func (c *acpV2Connection) allowsStopLocked(k v2Scope) bool {
	root := c.rootLocked(k.session)
	if c.disconnected || root == "" || c.views[root].replaying || c.views[root].resuming || c.views[k.session].replaying || c.views[k.session].dormant {
		return false
	}
	switch k.kind {
	case "terminal":
		t := c.terminals[k.session+"\x00"+k.id]
		return t != nil && !t.exited && t.cancellable
	case "tool_call":
		t := c.tools[k.session+"\x00"+k.id]
		return isV2SupportMarker(v2Fields(t["capabilities"])["cancel"]) && !v2FinalStatus(v2String(t["status"]))
	case "subagent":
		v := c.views[k.id]
		return v != nil && v.parent == k.session && v.cancellable && v.state != "idle"
	}
	return false
}

func v2FinalStatus(status string) bool {
	switch status {
	case "completed", "failed", "cancelled", "idle":
		return true
	}
	return false
}

func (c *acpV2Connection) labelActivityLocked(sessionID string, a Activity) Activity {
	if v := c.views[sessionID]; v != nil && v.parent != "" {
		// A length delimiter keeps arbitrary, nested entity keys distinct.
		a.ID = fmt.Sprintf("child:%d:%s:%s", len(sessionID), sessionID, a.ID)
		a.Title = firstNonEmpty(v.title, "Subagent") + " · " + a.Title
	}
	return a
}

func (c *acpV2Connection) childRouteLocked(id string) *v2ActivityRoute {
	if v := c.views[id]; v != nil && v.parent != "" {
		return c.routes[v2Scope{v.parent, "subagent", id}]
	}
	return nil
}

// emitScopedActivity serializes callback delivery with connection teardown.
// It returns the live turn only if this entity belongs to that very turn.
func (c *acpV2Connection) emitScopedActivity(key v2Scope, a Activity) *acpTurn {
	c.deliveryMu.Lock()
	defer c.deliveryMu.Unlock()
	turn := c.client.currentTurn()
	redactors := c.client.promptStageRedactors(turn)
	c.mu.Lock()
	if c.disconnected {
		c.mu.Unlock()
		return nil
	}
	if v := c.views[key.session]; v == nil || v.replaying || v.dormant {
		c.mu.Unlock()
		return nil
	}
	a = c.labelActivityLocked(key.session, a)
	for _, r := range redactors {
		a = r.redactActivity(a)
	}
	if c.routes == nil {
		c.routes = map[v2Scope]*v2ActivityRoute{}
	}
	route := c.routes[key]
	if route != nil && route.owner == nil {
		switch {
		case key.kind == "subagent" && !v2FinalStatus(a.Status):
			// A child can receive a new delegation after becoming idle.
			route = nil
		case key.kind == "tool_call" && v2FinalStatus(a.Status) && turn != nil && route.origin.Value() == turn.v2Owner:
			// A fresh one-shot scope keeps late previews ordered without
			// sending more events to a callback after its closing marker.
			route.owner = turn.v2Owner
			route.scopeID = rand.Text()
		default:
			c.mu.Unlock()
			return nil
		}
	}
	if route == nil {
		var owner *v2ActivityOwner
		if parent := c.childRouteLocked(key.session); parent != nil {
			owner = parent.owner
		} else if turn != nil {
			owner = turn.v2Owner
		}
		if owner == nil {
			c.mu.Unlock()
			return nil
		}
		route = &v2ActivityRoute{owner: owner, origin: weak.Make(owner), scopeID: rand.Text()}
		if key.kind == "terminal" && owner.emit == nil && turn != nil && turn.v2Owner == owner {
			if emit, closed, _ := turn.terminalCallbacks(); emit != nil {
				// Older callers can bind a durable terminal callback without
				// providing the more general v2 activity sink.
				sink := *owner
				sink.emit = func(_ string, a Activity) { emit(a) }
				sink.closed = closed
				route.scopeID = strings.TrimPrefix(a.ID, "terminal:")
				route.owner = &sink
			}
		}
		c.routes[key] = route
	}
	owner := route.owner
	if turn != nil && owner != turn.v2Owner {
		turn = nil
	}
	done := v2FinalStatus(a.Status)
	if !done && c.allowsStopLocked(key) {
		if route.token == "" {
			route.token = rand.Text()
		}
	} else {
		route.token = ""
	}
	route.last = a
	if done {
		route.owner = nil
		route.last = Activity{}
	}
	c.mu.Unlock()
	if owner.emit != nil {
		owner.emit(route.scopeID, a)
		if done && owner.closed != nil {
			owner.closed(route.scopeID)
		}
	} else if turn != nil {
		turn.emitActivity(a)
	}
	return turn
}

// releaseRoutes is used on session teardown and transport loss. A lost
// connection proves nothing about the outcome of unfinished work.
func (c *acpV2Connection) releaseRoutes(root string) {
	c.retireRoutes(root, false)
}

func (c *acpV2Connection) retireRoutes(root string, childrenOnly bool) {
	c.deliveryMu.Lock()
	defer c.deliveryMu.Unlock()
	c.mu.Lock()
	var active []*v2ActivityRoute
	for key, route := range c.routes {
		if root != "" && c.rootLocked(key.session) != root {
			continue
		}
		if childrenOnly && key.session == root && key.kind != "subagent" {
			continue
		}
		if route.owner != nil {
			active = append(active, route)
		}
		delete(c.routes, key)
	}
	if root == "" {
		c.disconnected = true
	}
	c.mu.Unlock()
	for _, r := range active {
		if r.owner.emit != nil {
			a := r.last
			a.Status = "unknown"
			r.owner.emit(r.scopeID, a)
			if r.owner.closed != nil {
				r.owner.closed(r.scopeID)
			}
		}
	}
}
func (c *acpV2Connection) disconnectV2() { c.releaseRoutes("") }

func (m *SessionManager) v2Session(id string) (*acpV2Connection, string) {
	if m == nil {
		return nil, ""
	}
	m.mu.Lock()
	s := m.sessions[id]
	m.mu.Unlock()
	return s.v2Session()
}

func (s *acpSession) v2Session() (*acpV2Connection, string) {
	if s == nil {
		return nil, ""
	}
	c, _ := s.conn.(*acpV2Connection)
	return c, s.nativeID
}

// ActivityStops projects live capabilities onto the exact originating message.
// The opaque value is short-lived, never persisted, and cannot start work.
func (m *SessionManager) ActivityStops(sessionID string) map[ActivityTarget]string {
	return activityStops(m.v2Session(sessionID))
}

func activityStops(c *acpV2Connection, root string) map[ActivityTarget]string {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	var result map[ActivityTarget]string
	for k, r := range c.routes {
		if r.owner == nil || r.owner.message == "" || c.rootLocked(k.session) != root {
			continue
		}
		if result == nil {
			result = map[ActivityTarget]string{}
		}
		target := ActivityTarget{r.owner.message, strings.TrimSpace(r.last.ID)}
		if _, ambiguous := result[target]; ambiguous || !c.allowsStopLocked(k) {
			result[target] = ""
		} else {
			result[target] = r.token
		}
	}
	return result
}

var ErrActivityNotActive = errors.New("activity is no longer cancellable")

func (m *SessionManager) CancelActivity(ctx context.Context, sessionID string, target ActivityTarget, token string) error {
	c, root := m.v2Session(sessionID)
	if c == nil || root == "" || token == "" || target.MessageID == "" || target.ActivityID == "" {
		return ErrActivityNotActive
	}
	var key v2Scope
	c.mu.Lock()
	for k, r := range c.routes {
		if r.token != token || r.owner == nil || r.owner.message != target.MessageID || strings.TrimSpace(r.last.ID) != target.ActivityID {
			continue
		}
		if c.rootLocked(k.session) == root && c.allowsStopLocked(k) {
			key = k
		}
		break
	}
	c.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	switch key.kind {
	case "terminal":
		return c.CancelTerminal(ctx, key.session, key.id)
	case "tool_call":
		return c.CancelToolCall(ctx, key.session, key.id)
	case "subagent":
		return c.cancelChild(ctx, root, key.id)
	}
	return ErrActivityNotActive
}
