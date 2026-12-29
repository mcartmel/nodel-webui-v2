import { MAX_API_COLLECTION_ITEMS } from '../../api/codecs/nodel-codecs';
import type { NodelRemoteBindings } from '../../api/nodel-types';
import { isRecord } from '../../utils/records';
import { javaSimpleNameKey } from './local-simple-name';

const sectionNames = ['actions', 'events'] as const;
type BindingSectionName = typeof sectionNames[number];
export type DeclaredAliasKeys = Readonly<Record<BindingSectionName, ReadonlySet<string>>>;

const projectedAliasKeys = new WeakMap<NodelRemoteBindings, DeclaredAliasKeys>();

/** Declarations are inspection evidence, not part of the saved bindings body. */
export const projectedDeclaredAliasKeys = (bindings: NodelRemoteBindings) => projectedAliasKeys.get(bindings);

export function isUndeclaredAlias(keys: DeclaredAliasKeys | undefined, kind: 'action' | 'event', alias: string): boolean {
  return keys !== undefined && isUndeclaredAliasKey(keys, kind, javaSimpleNameKey(alias));
}

export function isUndeclaredAliasKey(keys: DeclaredAliasKeys, kind: 'action' | 'event', key: string): boolean {
  return !keys[kind === 'action' ? 'actions' : 'events'].has(key);
}

/** Whether saved bindings contain at least one alias in either declared section. */
export function hasConfiguredAliases(bindings: NodelRemoteBindings): boolean {
  return sectionNames.some((section) => isRecord(bindings[section]) && Object.keys(bindings[section]).length > 0);
}

function declaredAliasKeys(schema: unknown): DeclaredAliasKeys | undefined {
  if (!isRecord(schema) || schema.type !== 'object' || !isRecord(schema.properties)) return undefined;

  const properties = schema.properties;
  if (Object.keys(properties).some((key) => !sectionNames.includes(key as BindingSectionName))) return undefined;
  const result: Record<BindingSectionName, Set<string>> = { actions: new Set(), events: new Set() };
  for (const sectionName of sectionNames) {
    if (!Object.hasOwn(properties, sectionName)) continue;
    const section = properties[sectionName];
    if (!isRecord(section) || section.type !== 'object' || !isRecord(section.properties)) return undefined;
    const count = Object.keys(section.properties).length;
    if (count > MAX_API_COLLECTION_ITEMS) return undefined;
    for (const [alias, definition] of Object.entries(section.properties)) {
      if (!alias || !isRecord(definition) || definition.type !== 'object' || !isRecord(definition.properties)) return undefined;
      const fields = definition.properties;
      const endpointName = sectionName === 'actions' ? 'action' : 'event';
      if (!isRecord(fields.node) || fields.node.type !== 'string' || !isRecord(fields[endpointName])
        || fields[endpointName].type !== 'string') return undefined;
      const key = javaSimpleNameKey(alias);
      if (!key) return undefined;
      result[sectionName].add(key);
    }
  }
  return result;
}

/** Filter saved aliases only when a complete, trusted Remote schema is available. */
export function declaredBindings(bindings: NodelRemoteBindings, schema: unknown): NodelRemoteBindings {
  const declared = declaredAliasKeys(schema);
  if (!declared) return bindings;

  const result: NodelRemoteBindings = { ...bindings };
  for (const sectionName of sectionNames) {
    const saved = bindings[sectionName];
    if (!isRecord(saved)) continue;
    const aliases = declared[sectionName];
    result[sectionName] = Object.fromEntries(Object.entries(saved).filter(([alias]) => aliases.has(javaSimpleNameKey(alias))));
  }
  projectedAliasKeys.set(result, declared);
  return result;
}
