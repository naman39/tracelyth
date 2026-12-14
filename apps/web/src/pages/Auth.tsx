import { PASSWORD_MIN_LENGTH } from "@tracelyth/shared";
import { type FormEvent, useState } from "react";
import { useAuth } from "@/auth";
import { Button, Field } from "@/components/ui";
import { Wordmark } from "@/components/Wordmark";
import { ApiError } from "@/lib/api";
import { Link, navigate } from "@/lib/router";

export function AuthPage({ mode }: { mode: "login" | "signup" }) {
  const auth = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "");
    const password = String(form.get("password") ?? "");
    setBusy(true);
    setError(null);
    try {
      if (mode === "login") await auth.login(email, password);
      else await auth.signup(email, password, String(form.get("invite") ?? ""));
      navigate("/", { replace: true });
    } catch (e) {
      setError(messageFor(e, mode));
    } finally {
      setBusy(false);
    }
  }

  const isLogin = mode === "login";
  return (
    <main className="grid min-h-screen lg:grid-cols-[1fr_minmax(420px,40%)]">
      <section className="hidden flex-col justify-between bg-ink p-12 text-white lg:flex">
        <Wordmark inverted />
        <div className="max-w-md">
          <div aria-hidden className="tape mb-8 h-4 w-40 rounded-[2px]" />
          <p className="font-bold text-[40px] leading-[1.1]">Every action leaves a trace.</p>
          <p className="mt-4 text-lg text-white/70">
            See what your agents did, step by step, and which tool calls were stopped before they
            ran.
          </p>
        </div>
        <p className="text-sm text-white/50">Built for GenHacks 2026</p>
      </section>

      <section className="flex flex-col justify-center px-6 py-12 sm:px-12">
        <div className="mx-auto w-full max-w-sm">
          <div className="mb-10 lg:hidden">
            <Wordmark />
          </div>
          <h1 className="font-bold text-[28px]">{isLogin ? "Log in" : "Create your account"}</h1>
          <p className="mt-2 text-graphite">
            {isLogin ? (
              <>
                New here?{" "}
                <Link to="/signup" className="text-cobalt underline-offset-4 hover:underline">
                  Create an account
                </Link>
              </>
            ) : (
              <>
                Sign-up needs an invite code.{" "}
                <Link to="/login" className="text-cobalt underline-offset-4 hover:underline">
                  Log in instead
                </Link>
              </>
            )}
          </p>

          <form onSubmit={submit} className="mt-8 space-y-5" noValidate={false}>
            <Field label="Email" name="email" type="email" autoComplete="email" required />
            <Field
              label="Password"
              name="password"
              type="password"
              autoComplete={isLogin ? "current-password" : "new-password"}
              minLength={isLogin ? 1 : PASSWORD_MIN_LENGTH}
              hint={isLogin ? undefined : `At least ${PASSWORD_MIN_LENGTH} characters`}
              required
            />
            {!isLogin && <Field label="Invite code" name="invite" autoComplete="off" required />}
            {error && (
              <p role="alert" className="text-alarm">
                {error}
              </p>
            )}
            <Button type="submit" variant="primary" className="w-full" disabled={busy}>
              {busy ? "Checking…" : isLogin ? "Log in" : "Create account"}
            </Button>
          </form>
        </div>
      </section>
    </main>
  );
}

function messageFor(error: unknown, mode: "login" | "signup"): string {
  if (!(error instanceof ApiError)) return "Something went wrong. Try again.";
  if (error.code === "rate_limited") return "Too many attempts. Wait a minute, then try again.";
  if (mode === "login" && error.status === 401) return "That email and password don't match.";
  if (mode === "signup" && error.code === "conflict")
    return "An account with this email already exists. Log in instead.";
  if (mode === "signup" && error.status === 403)
    return error.message.includes("disabled")
      ? "Sign-up is turned off on this server."
      : "That invite code isn't valid.";
  if (error.code === "validation_failed")
    return mode === "signup"
      ? `Check the email address, and use a password of at least ${PASSWORD_MIN_LENGTH} characters.`
      : "Enter your email and password.";
  return error.message;
}
