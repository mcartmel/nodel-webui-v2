import { responseError } from '../src/api/http-transport';
import { summarizeActionError } from '../src/utils/errors';

describe('HTTP error transport details', () => {
  it('preserves bounded raw JSON bodies non-enumerably while retaining the legacy message', async () => {
    const body = JSON.stringify({
      error: 'RuntimeException',
      message: 'org.python.core.PyException: Traceback (most recent call last):\n  File "recipe.py", line 7, in run\nValueError: bad value',
      cause: { error: 'PyException' }
    });
    const error = await responseError(new Response(body, { status: 500, statusText: 'Internal Server Error' }));
    expect(error.message).toBe('org.python.core.PyException: Traceback (most recent call last): File "recipe.py", line 7, in run ValueError: bad value');
    expect((error as Error & { detail: string }).detail).toBe(body);
    expect(Object.keys(error)).not.toContain('detail');
  });

  it('preserves plain text line breaks in detail and caps raw transport detail at 8000 characters', async () => {
    const body = 'one\ntwo\n' + 'x'.repeat(9000) + '\nValueError: actionable tail';
    const error = await responseError(new Response(body, { status: 502 }));
    expect((error as Error & { detail: string }).detail).toHaveLength(8000);
    expect((error as Error & { detail: string }).detail.startsWith('one\ntwo\n')).toBe(true);
    expect(error.message).toBe('one two ' + 'x'.repeat(492));
    expect(summarizeActionError(error)).toMatchObject({ summary: 'actionable tail' });
    expect(summarizeActionError(error).technical).toContain('ValueError: actionable tail');
  });

  it('preserves a JSON traceback tail for summaries alongside bounded raw diagnostics', async () => {
    const trace = `${'trace line\n'.repeat(1100)}ValueError: actionable JSON tail`;
    const body = JSON.stringify({ error: 'RuntimeException', cause: { message: 'Original <code> cause' }, message: trace });
    const error = await responseError(new Response(body, { status: 500 }));
    const raw = (error as Error & { detail: string }).detail;
    expect(raw).toHaveLength(8000);
    expect(error.message).toBe(trace.replace(/\s+/g, ' ').trim().slice(0, 500));
    expect(summarizeActionError(error)).toEqual({ summary: 'actionable JSON tail', technical: raw });
    expect(raw).toContain('"cause":{"message":"Original <code> cause"}');
  });

  it('retains distinct raw JSON diagnostics even without cause or stackTrace', async () => {
    const body = JSON.stringify({ error: 'RuntimeException', message: 'permission denied' });
    const error = await responseError(new Response(body, { status: 500 }));
    expect(error.message).toBe('permission denied');
    expect(summarizeActionError(error)).toEqual({ summary: 'permission denied', technical: body });
  });

  it('retains distinct bounded raw cause/stack details when the JSON message is already the summary', async () => {
    const body = JSON.stringify({
      message: 'permission denied',
      cause: '<script>alert(1)</script>',
      stackTrace: 'ValueError: permission denied'
    });
    const error = await responseError(new Response(body, { status: 500 }));
    expect(summarizeActionError(error)).toEqual({ summary: 'permission denied', technical: body });
  });
});
