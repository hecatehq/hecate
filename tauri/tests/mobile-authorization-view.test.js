import { describe, expect, it } from "bun:test";

import { authorizationView } from "../mobile/authorization-view.js";

describe("mobile browser authorization view", () => {
  it("only offers sign-in when signed out, including after an expired session", () => {
    expect(authorizationView({ signed_in: false, approval_page_available: true })).toEqual({
      showSignIn: true,
      showCancel: false,
      canReopen: false,
    });
  });

  it("allows cancellation while the validated browser page is still pending", () => {
    expect(authorizationView({ authorizing: true })).toEqual({
      showSignIn: false,
      showCancel: true,
      canReopen: false,
    });
  });

  it("offers a second browser handoff only for a pending, validated page", () => {
    const pending = { authorizing: true, approval_page_available: true };
    expect(authorizationView(pending)).toEqual({
      showSignIn: false,
      showCancel: true,
      canReopen: true,
    });
    expect(authorizationView({ ...pending, signed_in: true })).toEqual({
      showSignIn: false,
      showCancel: false,
      canReopen: false,
    });
  });
});
