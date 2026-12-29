import { localNodeKey, type LocalBindingKind } from './local-graph';
import type { AddressDecision } from './binding-address-comparison';
import type { BindingHealthState } from './binding-health';
import { presencePresentation } from './topology-presentation';

/** Display-only, session-local evidence. Never use these strings as request or link authority. */
export interface AddressDiagnostics {
  readonly state: AddressDecision['state'];
  readonly reason: AddressDecision['reason'];
  readonly selected?: string;
  readonly checkedAt?: number;
  readonly alternatives: readonly {
    readonly address: string;
    readonly host: 'reachable' | 'unreachable' | 'unknown' | 'checking';
    readonly source?: 'probe' | 'get';
    readonly configuration: AddressDecision['evidence'][number]['outcome'];
  }[];
}

export type PresenceAlert = 'missing' | 'lost' | 'unresolved';
export const presenceLabels: Readonly<Record<PresenceAlert, string>> = {
  missing: presencePresentation('missing').label, lost: presencePresentation('lost').label, unresolved: presencePresentation('unresolved').label
};
export interface WiringSample {
  kind: LocalBindingKind;
  alias: string;
  targetKey: string;
  endpoint: string;
  state: string;
  status: BindingHealthState;
  reason: string;
  fault: boolean;
  checkedAt: number;
}

/** Exact assignment identity within a canonical owner. Match Java SimpleNames. */
export function assignmentDiagnosticKey({ kind, alias, targetKey, endpoint }: Pick<WiringSample, 'kind' | 'alias' | 'targetKey' | 'endpoint'>): string {
  return JSON.stringify([kind, localNodeKey(alias), targetKey, localNodeKey(endpoint)]);
}
export interface OwnerDiagnostics {
  name: string;
  address?: AddressDiagnostics | undefined;
  presence?: PresenceAlert | undefined;
  lastConfirmedAt?: number | undefined;
  lastAttempt?: number | undefined;
  lastRead?: number | undefined;
  checking?: boolean | undefined;
  unavailable?: boolean | undefined;
  eligible: number;
  samples: readonly WiringSample[];
}
export interface TopologyDiagnostics {
  readonly owners: ReadonlyMap<string, OwnerDiagnostics>;
  /** Whether runtime assignment checks are configured, independent of scan progress. */
  readonly healthEnabled?: boolean;
  readonly background: boolean;
  readonly scanning: boolean;
  readonly lastInventory: number | undefined;
  readonly lastPass: number | undefined;
  readonly complete: boolean;
  refresh(key?: string): void;
  inspect(key?: string, bindingOwner?: string): void;
  remember?(key: string, name: string): void;
  clearPresence?(): Promise<boolean>;
  forgetPresence?(key: string): void;
  forgetPresenceMany?(keys: ReadonlySet<string>, cutoff?: number): Promise<boolean>;
  setBackground(value: boolean): void;
  subscribe(listener: (changedKeys: ReadonlySet<string>) => void): () => void;
}
