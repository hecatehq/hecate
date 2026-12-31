export function authorizationView(status) {
  const signedIn = status?.signed_in === true;
  const authorizing = !signedIn && status?.authorizing === true;
  return {
    showSignIn: !signedIn && !authorizing,
    showCancel: authorizing,
    canReopen: authorizing && status.approval_page_available === true,
  };
}
