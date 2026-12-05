// What: the web's checks before decision 11's requests (pages/account-forms.ts): CHANGE PASSWORD's three boxes and the
// reset page's four, each refusal with what to do next, and a reset code's expiry in local words.
// Why: a typo in the second box shouldn't cost a request (or one of ten counted tries).
// How to tell it works: `npm test -w apps/web`. What makes it stale: the password rule changing in packages/shared.
import { describe, expect, it } from "vitest";
import { codeExpiryWords, passwordFormProblem, resetFormProblem } from "./account-forms";

describe("CHANGE PASSWORD's checks", () => {
  it("asks for the current one, a long enough new one typed twice, different from the current", () => {
    expect(passwordFormProblem({ current: "", next: "a new password", again: "a new password" })?.text).toBe("Type your current password.");
    expect(passwordFormProblem({ current: "old password", next: "short", again: "short" })?.text).toBe("Passwords need at least 10 characters.");
    const mismatch = passwordFormProblem({ current: "old password", next: "a new password", again: "a new passwrod" });
    expect(mismatch).toEqual({ text: "The two new passwords don't match.", next: "Type the new password again in both boxes." });
    expect(passwordFormProblem({ current: "same password", next: "same password", again: "same password" })?.next).toMatch(/haven't used/);
    expect(passwordFormProblem({ current: "old password", next: "a new password", again: "a new password" })).toBeUndefined();
  });
});

describe("the reset page's checks", () => {
  it("asks for the email, the code (saying where codes come from) and the new password twice", () => {
    expect(resetFormProblem({ email: " ", code: "X", next: "a new password", again: "a new password" })?.text).toBe("Type the email you sign in with.");
    expect(resetFormProblem({ email: "a@b.co", code: "", next: "a new password", again: "a new password" })?.next).toMatch(/site admin/);
    expect(resetFormProblem({ email: "a@b.co", code: "X", next: "a new password", again: "other password" })?.text).toBe("The two new passwords don't match.");
    expect(resetFormProblem({ email: "a@b.co", code: "X", next: "a new password", again: "a new password" })).toBeUndefined();
  });
});

describe("a code's expiry in words", () => {
  it("today, tomorrow, or the date", () => {
    const now = new Date(2027, 0, 1, 9, 0).getTime();
    expect(codeExpiryWords(new Date(2027, 0, 1, 21, 30).toISOString(), now)).toMatch(/^until .+ today$/);
    expect(codeExpiryWords(new Date(2027, 0, 2, 9, 0).toISOString(), now)).toMatch(/^until .+ tomorrow$/);
    expect(codeExpiryWords(new Date(2027, 0, 5, 9, 0).toISOString(), now)).not.toMatch(/today|tomorrow/);
  });
});
