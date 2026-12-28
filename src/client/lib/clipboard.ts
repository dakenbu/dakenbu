import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";

// Share feedback for the private links on the two live invitation screens.
// The URL stays in the caller. A failed copy must leave manual selection available.
export function useInviteCopy() {
  const [copied, setCopied] = useState<boolean>();
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(undefined), 2500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return { copied, Icon: copied ? Check : Copy, copy: (url: string) => copyToClipboard(url).then(setCopied) };
}

/**
 * Safely copy text to clipboard with fallback and graceful error handling.
 * Returns true if copied, false if browser permissions blocked clipboard access.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
