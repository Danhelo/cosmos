import { useState, type ReactNode } from "react";

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Run an async action with busy/error/done state for a form. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const run = async (action: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      await action();
      if (success) setDone(success);
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, done, run, setError };
}

/** A form's outcome: the error (announced) or a short confirmation. */
export function Feedback({ error, done }: { error?: string; done?: string }) {
  if (error)
    return (
      <p className="error-text" role="alert">
        {error}
      </p>
    );
  if (done)
    return (
      <p className="ok-text small" role="status">
        {done}
      </p>
    );
  return null;
}

/** A note that a section is read-only for the caller. */
export function ReadOnly({ children }: { children: ReactNode }) {
  return (
    <div className="notice small" role="note">
      {children}
    </div>
  );
}
