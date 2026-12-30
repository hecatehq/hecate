// Signal only. Decisions, identifiers and content stay with the owner.
const changes = new EventTarget();

export function notifyApprovalResolved() {
  changes.dispatchEvent(new Event("resolved"));
}

export function onApprovalResolved(refresh: () => void) {
  changes.addEventListener("resolved", refresh);
  return () => changes.removeEventListener("resolved", refresh);
}
