import { summarizeActionError } from '../src/utils/errors';

describe('summarizeActionError', () => {
  it('uses the last Python/Jython exception line and keeps bounded traceback detail', () => {
    const trace = 'Traceback (most recent call last):\n  File "recipe.py", line 1\nInnerError: inner\n  File "recipe.py", line 8\nValueError: bad value';
    const result = summarizeActionError(Object.assign(new Error(trace), { detail: trace }));
    expect(result).toEqual({ summary: 'bad value', technical: trace });
  });

  it('extracts the JSON message while retaining raw diagnostics, but omits identical plain text', () => {
    const body = JSON.stringify({ error: 'RuntimeException', message: 'Action failed' });
    expect(summarizeActionError(Object.assign(new Error('old bounded message'), {
      detail: body
    }))).toEqual({ summary: 'Action failed', technical: body });
    expect(summarizeActionError(Object.assign(new Error('No route'), { detail: 'No route' })))
      .toEqual({ summary: 'No route', technical: '' });
    expect(summarizeActionError(new Error('No route'))).toEqual({ summary: 'No route', technical: '' });
  });

  it('bounds long tracebacks and treats HTML as text for escaped template rendering', () => {
    const raw = '<img src=x onerror=boom>\n' + 'line\n'.repeat(1800) + 'ValueError: final';
    const result = summarizeActionError(Object.assign(new Error('legacy'), { detail: raw }));
    expect(result.summary).toBe('final');
    expect(result.technical).toHaveLength(8000);
    expect(result.technical).toContain('<img src=x onerror=boom>');
  });
});
