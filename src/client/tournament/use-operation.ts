import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { LiveCommand, LiveReply } from "../../shared/tournament/live";
import { perform, refusal, statusCommand } from "./transport";

// Each operation belongs to the lifetime of the component using this hook.
// A combined screen keeps its player's application above the director.
export function useOperation(onLoginDenied?: () => void) {
  const active = useRef<{
    op: AbortController;
    handoff?: AbortController;
    matchId?: string;
    onClosed?: () => void;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const cancel = useCallback(() => {
    active.current?.op.abort();
    active.current = null;
  }, []);
  useLayoutEffect(() => cancel, [cancel]);
  const pendingMatch = useCallback(() => active.current?.matchId, []);
  const reset = useCallback((reason: "closed" | "signed-out") => {
    // Only a confirmed closure or deletion disposes the staged seat.
    // A sign-out or page reload may still permit authenticated recovery.
    const discard = reason === "closed" ? active.current?.onClosed : undefined;
    cancel();
    discard?.();
    setBusy(false);
    setChecking(false);
    setError("");
  }, [cancel]);
  const handoff = useCallback(() => {
    if (active.current) active.current.handoff?.abort();
    else setError("");
  }, []);
  const run = useCallback(async (input: LiveCommand, success: (result: LiveReply) => void,
    rejected?: (reply: LiveReply, queried: boolean) => boolean | void, onClosed?: () => void,
    confirmSuccess?: (signal: AbortSignal, checking: () => void) => Promise<boolean>) => {
    if (active.current) return;
    const op = new AbortController();
    const transfer = input.action === "apply" ? new AbortController() : undefined;
    active.current = {op, handoff: transfer, onClosed, matchId: input.action === "apply" ? input.matchId : undefined};
    setBusy(true);
    setError("");
    try {
      const signal = transfer ? AbortSignal.any([op.signal, transfer.signal]) : op.signal;
      let queried = false;
      const checking = () => { queried = true; setChecking(true); };
      let result: LiveReply;
      try {
        result = await perform(input, signal, checking);
      } catch (error) {
        // A takeover may precede the original application's HTTP reply.
        // Stop waiting for it and query the exact operation immediately.
        // An unmount or logout instead cancels both transports.
        if (op.signal.aborted || !transfer?.signal.aborted) throw error;
        const query = statusCommand(input);
        if (!query) throw error;
        checking();
        result = await perform(query, op.signal, checking);
      }
      if (op.signal.aborted) return;
      if (result.status === "denied" || result.status === "pending" || result.status === "closed") {
        if (!rejected?.(result, queried)) setError(refusal(result, input.action));
      } else {
        if (confirmSuccess && !await confirmSuccess(op.signal, checking)) return;
        if (!op.signal.aborted) success(result);
      }
    } catch {
      if (!op.signal.aborted) setError("通信が途切れました。接続を確認してください。");
    } finally {
      if (!op.signal.aborted) {
        active.current = null;
        setBusy(false);
        setChecking(false);
      }
    }
  }, []);
  return { run, busy, checking, error, setError, handoff, reset, pendingMatch, onLoginDenied };
}
