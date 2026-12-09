const focusRevisions = new WeakMap<Document, { revision: number }>();

function focusRevision(document: Document) {
  const existing = focusRevisions.get(document);
  if (existing) return existing;
  const state = { revision: 0 };
  // A newer control can also lose focus to <body>. Keep that intervening focus
  // move observable without retaining elements or listeners per request.
  document.addEventListener('focusin', () => { state.revision += 1; }, true);
  focusRevisions.set(document, state);
  return state;
}

export function captureFocusRestoration(owner: HTMLElement, origin: Element | null, afterConfirmation = false) {
  const document = owner.ownerDocument;
  if (!(origin instanceof HTMLElement) || !owner.contains(origin)) return null;
  // Only callers that owned focus before opening their dialog may recapture
  // from <body> after it closes, while the original control is still disabled.
  if (document.activeElement !== origin && !(afterConfirmation && document.activeElement === document.body)) return null;

  const state = focusRevision(document);
  const revision = state.revision;
  return (disabledFallback?: HTMLElement | null) => {
    if (state.revision !== revision || !origin.isConnected || !owner.contains(origin)) return;
    const disabled = origin.matches(':disabled') || origin.getAttribute('aria-disabled') === 'true';
    const active = document.activeElement;
    if (active !== document.body && !(active === origin && disabled)) return;
    const target = disabled ? disabledFallback : origin;
    if (target?.isConnected && owner.contains(target) && !target.closest('[hidden], [inert]')) {
      target.focus({ preventScroll: true });
    }
  };
}
