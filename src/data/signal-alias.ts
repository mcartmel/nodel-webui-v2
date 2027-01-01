import { javaSimpleNameKey } from '../experiments/konva-canvas/local-simple-name';

const aliasKeys = new Map<string, string>();
const MAX_ALIAS_KEYS = 2_000;

export function signalAliasKey(name: string): string {
  const cached = aliasKeys.get(name);
  if (cached !== undefined) {
    return cached;
  }

  const simpleKey = javaSimpleNameKey(name);
  const key = simpleKey ? `simple:${simpleKey}` : `opaque:${name}`;
  if (aliasKeys.size >= MAX_ALIAS_KEYS) {
    aliasKeys.clear();
  }
  aliasKeys.set(name, key);
  return key;
}
