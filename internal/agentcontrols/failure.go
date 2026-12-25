package agentcontrols

// FailureKind is Hecate's classification of a failed External Agent turn,
// never a peer-provided action, command, URL or arbitrary error string.
type FailureKind string

const (
	FailureAppUnapproved            FailureKind = "app_unapproved"
	FailureAppChanged               FailureKind = "app_changed"
	FailureAppUnavailable           FailureKind = "app_unavailable"
	FailureAuthRequired             FailureKind = "auth_required"
	FailureRemoteCredentialRequired FailureKind = "remote_credential_required"
	FailureNativeSessionMissing     FailureKind = "native_session_missing"
)
