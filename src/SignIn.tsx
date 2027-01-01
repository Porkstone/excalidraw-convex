import { useState } from "react";
import { ConvexError } from "convex/values";
import {
  useSignInWithUsernamePassword,
  useSignUpWithUsernamePassword,
} from "@convex-dev/auth/methods/username-password/react";
import { api } from "../convex/_generated/api";

const ERRORS: Record<string, string> = {
  USER_NOT_FOUND: "There is no account with this username.",
  INVALID_CREDENTIALS: "The password is wrong.",
  RATE_LIMITED: "Too many attempts. Try again later.",
  USERNAME_TAKEN: "This username is taken.",
  PASSWORD_TOO_SHORT: "The password needs at least 10 characters.",
  PASSWORD_TOO_COMMON: "This password is too common.",
};

export function SignIn({ message }: { message?: string }) {
  const [isNew, setIsNew] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { signIn, pending: signingIn } = useSignInWithUsernamePassword(
    api.auth,
  );
  const { signUp, pending: signingUp } = useSignUpWithUsernamePassword(
    api.auth,
  );
  const pending = signingIn || signingUp;

  return (
    <form
      className="sign-in"
      onSubmit={async (event) => {
        event.preventDefault();
        setError(null);
        const data = new FormData(event.currentTarget);
        const credentials = {
          username: String(data.get("username")),
          password: String(data.get("password")),
        };
        const result = await (isNew ? signUp : signIn)(credentials);
        if (result.status === "error") {
          const { userError } = result;
          const code =
            userError.error === "OTHER_ERROR" &&
            userError.cause instanceof ConvexError
              ? userError.cause.data.code
              : userError.error;
          setError(ERRORS[code] ?? `That didn’t work (${code}).`);
        }
      }}
    >
      <h1>Drawings</h1>
      {message && <p>{message}</p>}
      <label>
        Username
        <input name="username" autoComplete="username" required />
      </label>
      <label>
        Password
        <input
          name="password"
          type="password"
          autoComplete={isNew ? "new-password" : "current-password"}
          required
        />
      </label>
      {error && <p role="alert">{error}</p>}
      <button className="primary" disabled={pending}>
        {isNew ? "Create account" : "Sign in"}
      </button>
      <button type="button" className="link" onClick={() => setIsNew(!isNew)}>
        {isNew ? "I already have an account" : "I’m new here"}
      </button>
    </form>
  );
}
