export function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError'
    || error instanceof Error && error.name === 'AbortError';
}

export function errorMessage(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message.trim() : '';
  return message || fallback;
}

export function boundedErrorMessage(error: unknown, fallback = 'Listener failed', maxLength = 500) {
  const message = errorMessage(error, fallback).replace(/\s+/g, ' ').trim();
  return message.slice(0, Math.max(0, maxLength));
}

export function apiErrorMessage(error: unknown, fallback: string) {
  return boundedErrorMessage(error, fallback);
}

export const MAX_ACTION_ERROR_DETAIL = 8000;

type ErrorWithActionDetail = Error & {
  detail?: unknown;
  actionDetail?: { tail: string; isJson: boolean };
};

export function summarizeActionError(error: unknown): { summary: string; technical: string } {
  const message = errorMessage(error, 'Action failed');
  const { detail, actionDetail } = error instanceof Error ? error as ErrorWithActionDetail : {};
  const rawBodyDetail = typeof detail === 'string' ? detail : '';
  const rawDetail = rawBodyDetail.slice(0, MAX_ACTION_ERROR_DETAIL);
  const tail = typeof actionDetail?.tail === 'string' ? actionDetail.tail.slice(-MAX_ACTION_ERROR_DETAIL) : '';
  // JSON diagnostics keep the raw envelope even if the prefix is no longer parseable.
  const technical = actionDetail?.isJson ? rawDetail : tail || rawDetail;
  let candidate = rawBodyDetail.slice(-MAX_ACTION_ERROR_DETAIL) || message;

  if (typeof actionDetail?.tail === 'string' && (tail || actionDetail.isJson)) {
    candidate = tail;
  } else if (rawDetail) {
    try {
      const parsed: unknown = JSON.parse(rawDetail);
      if (parsed !== null && typeof parsed === 'object') {
        const record = parsed as Record<string, unknown>;
        const selected = record.message ?? record.error;
        if (typeof selected === 'string') candidate = selected;
      } else if (typeof parsed === 'string') {
        candidate = parsed;
      }
    } catch {
      // Plain text response bodies remain useful technical detail.
    }
  }

  const tracebackLine = candidate.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => /^[\w.$]+(?:Error|Exception):\s*.+$/.test(line)).at(-1);
  const summary = boundedErrorMessage(new Error(tracebackLine
    ? tracebackLine.replace(/^[\w.$]+(?:Error|Exception):\s*/, '')
    : actionDetail?.isJson && candidate ? message : candidate), 'Action failed', 500);
  return { summary, technical: technical === summary ? '' : technical };
}

export function reportBoundedListenerError(eventName: string, error: unknown, source: string) {
  window.dispatchEvent(new CustomEvent(eventName, {
    detail: {
      error,
      message: boundedErrorMessage(error),
      source
    }
  }));
}
