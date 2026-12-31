import { type ComponentType, type PointerEvent, type ReactNode, useLayoutEffect, useState } from "react";

// React.lazy suspends on its first render even after a speculative import.
// Keep the module as well as the in-flight request so the page can appear
// as soon as it is ready, without committing a Suspense fallback.
export function asyncPage<Props extends object>(
  name: string,
  load: () => Promise<{ default: ComponentType<Props> }>,
  { getGuard, retryTarget, reloadAction }: {
    reloadAction?: (props: Props) => ReactNode;
    getGuard?: (props: Props) => (() => boolean) | undefined;
    retryTarget?: () => HTMLElement | null;
  } = {},
) {
  type PageModule = Awaited<ReturnType<typeof load>>;
  let ready: PageModule | undefined;
  let pending: Promise<PageModule> | undefined;

  function request() {
    return pending ??= load().then(
      module => (ready = module),
      error => { pending = undefined; throw error; },
    );
  }

  function preload() {
    // A failed hint must not interrupt the page the visitor is still on.
    return request().catch(() => undefined);
  }

  function hint() {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (!connection?.saveData) void preload();
  }

  const intent = {
    onFocus: hint,
    onPointerEnter: (event: PointerEvent) => { if (event.pointerType === "mouse") hint(); },
    onPointerDown: (event: PointerEvent) => { if (event.button === 0 && event.isPrimary) hint(); },
  };

  function Page(props: Props) {
    const [page, setPage] = useState<PageModule | null | undefined>(ready);
    const valid = getGuard?.(props);
    useLayoutEffect(() => {
      if (page !== undefined || valid?.() === false) return;
      let current = true;
      // A different participant can take over before the storage event
      // unmounts this view. Check both outcomes of the shared request.
      function settle(result: PageModule | null) {
        if (current && valid?.() !== false) setPage(result);
      }
      void request().then(settle, () => settle(null));
      return () => { current = false; };
    }, [page, valid]);

    if (page === undefined) {
      return (
        <div key="loading" className="min-h-[calc(100svh-5rem)] p-10 text-center text-sm text-ink-muted" aria-busy="true">
          <p className="page-loading" role="status">{name}を読み込み中…</p>
        </div>
      );
    }
    if (!page) return (
      <div key="failed" className="p-10 text-center text-sm">
        <p role="alert">{name}を読み込めませんでした。</p>
        <div className="mt-4 flex flex-wrap justify-center gap-4">
          <button className="btn-keycap px-4 py-2" onClick={event => {
            if (valid?.() === false) return;
            // This button disappears while loading. Only move focus if it
            // would otherwise be lost, never from another control.
            if (document.activeElement === event.currentTarget) retryTarget?.()?.focus({ preventScroll: true });
            setPage(undefined);
          }}>もう一度試す</button>
          {reloadAction?.(props) ?? <button className="font-bold text-pine underline" onClick={() => {
            if (valid?.() !== false) location.reload();
          }}>ページを再読み込み</button>}
        </div>
      </div>
    );
    const Component = page.default;
    return <Component {...props} />;
  }

  return { Page, preload, hint, intent };
}
