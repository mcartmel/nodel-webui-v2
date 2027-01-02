export type NodelAttributeValueType = 'boolean' | 'presence-or-text' | 'string' | 'binding' | 'enum' | 'enum-or-string' | 'number' | 'integer' | 'template-data';
export type ComponentAudience = 'custom' | 'core' | 'internal';
export type ComponentRegistration = 'eager' | 'lazy' | 'auto-host';
export type ComponentCompletion = 'recommended' | 'advanced' | 'hidden';
export type AttributeConsumption = 'observed' | 'initialization' | 'parent' | 'contextual-child' | 'wildcard';
export type AttributeLifecycle = 'dynamic' | 'initialization';

export interface NodelNumericConstraint {
  integer?: boolean;
  normalizesToInteger?: boolean;
  min?: number;
  exclusiveMin?: boolean;
  max?: number;
  unit?: string;
  clamp?: boolean;
}

export interface NodelAttributeDefinition {
  name: string;
  description: string;
  values?: string[];
  valueType?: NodelAttributeValueType;
  syntax?: string;
  numeric?: NodelNumericConstraint;
  defaultValue?: string;
  defaultDescription?: string;
  common?: boolean;
  legacy?: string;
  completable?: boolean;
  signalReference?: ComponentSignalReferenceContract;
}

export type ComponentArgumentType = 'string' | 'number' | 'boolean' | 'json';
export interface ComponentAttributeMatch {
  attribute: string;
  values: string[];
  normalize?: 'trim-lowercase';
}
export interface ComponentArgumentRule {
  kind: 'argument';
  attribute: string;
  argTypeAttribute?: string;
  defaultValue?: string;
  alternatives?: Array<{ attribute: string; defaultValue?: string }>;
}
interface ComponentRange { min: number; max: number; }

export type ComponentPayloadRule =
  | { kind: 'number'; min: string; max: string; step?: string; argType?: string; argTypes?: ComponentArgumentType[]; rangeDefaults?: { attribute: string; values: Record<string, ComponentRange>; fallback: ComponentRange } }
  | { kind: 'boolean' }
  | { kind: 'scalar'; valueType: ComponentArgumentType }
  | ComponentArgumentRule
  | { kind: 'choice'; source: 'options' | 'children'; open: boolean; childTag?: string; valueAttribute?: string; fallbackAttributes?: string[]; textFallback?: 'static-unless-bound'; argTypeAttribute?: string; optionsAttribute?: string; dynamicTarget?: string; deselectAttribute?: string; formatAttribute?: string; picker?: { attribute: string; value: string; excludesAny?: string[] } }
  | { kind: 'structured'; valueType: 'object' | 'array' }
  | { kind: 'default'; rule: ComponentArgumentRule | Extract<ComponentPayloadRule, { kind: 'choice' }>; unlessPresent?: string[] }
  | { kind: 'conditional'; when: ComponentAttributeMatch; then: ComponentPayloadRule; otherwise: ComponentPayloadRule }
  | { kind: 'none'; reason: string }
  | { kind: 'ambiguous'; reason: string };

export type ComponentSignalReferenceContract =
  | { kind: 'visibility'; payload?: ComponentPayloadRule; bindingAttributes?: string[] }
  | { kind: 'confirmation'; defaultAlias: string; payload?: ComponentPayloadRule };

export interface NodelElementDefinition {
  name: string;
  description: string;
  attributes: NodelAttributeDefinition[];
  snippet?: string;
  catalogue?: boolean;
  defaultSignalTarget?: string;
  aggregateSignalTargets?: string[];
}

export interface ComponentAttributeContract extends NodelAttributeDefinition {
  completion: ComponentCompletion;
  consumption: AttributeConsumption;
  lifecycle: AttributeLifecycle;
  consumer?: string;
}

export interface ComponentActionBindingContract {
  attribute: string;
  phases: string[];
  defaultPhase?: string;
  payloads?: Record<string, ComponentPayloadRule>;
}

export interface ComponentSignalTargetContract {
  name: string;
  aggregations: Array<'any' | 'all'>;
  payload?: ComponentPayloadRule;
}

export interface ComponentSignalBindingContract {
  attribute: string;
  defaultTarget?: string;
  targets: ComponentSignalTargetContract[];
}

export interface ComponentEventContract {
  name: string;
  description: string;
  bubbles: boolean;
  composed: boolean;
  detailFields: string[];
}

export interface ComponentCompositionContract {
  requiredParent?: string;
  requiredDirectChildren?: string[];
  advisoryDirectChildren?: string[];
}

export interface ComponentOwnedChildActions {
  tag: string;
  phases: string[];
  mode?: ComponentAttributeMatch;
}

export interface ComponentActionContext {
  defaultPhase: string;
  phases: string[];
  when?: ComponentAttributeMatch;
  alsoWhen?: ComponentAttributeMatch;
  requiresAny?: string[];
  excludesAny?: string[];
}

export interface ComponentActionGuard {
  phases?: string[];
  when?: ComponentAttributeMatch;
  notWhen?: ComponentAttributeMatch;
  requiresAll?: string[];
  excludesAny?: string[];
  nonEmpty?: string[];
  strictBindings?: boolean;
}

export interface ComponentDirectionalActions {
  action: string;
  actions: string;
  modeAttribute: string;
  modes: Record<string, string[]>;
  defaultMode: string;
  directions: Array<{
    action: string;
    actions: string;
    argument: ComponentArgumentRule;
    availability?: { attribute: string; excludedValues: string[]; includedValues: string[]; anyAttributes: string[] };
  }>;
}

export interface ComponentContract extends Omit<NodelElementDefinition, 'attributes'> {
  audience: ComponentAudience;
  registration: ComponentRegistration;
  completion: ComponentCompletion;
  attributes: ComponentAttributeContract[];
  actionBindings: ComponentActionBindingContract[];
  signalBindings: ComponentSignalBindingContract[];
  events: ComponentEventContract[];
  composition?: ComponentCompositionContract;
  ownedChildActions?: ComponentOwnedChildActions[];
  actionContexts?: ComponentActionContext[];
  actionGuards?: ComponentActionGuard[];
  directionalActions?: ComponentDirectionalActions;
}

export interface ComponentContractDocument {
  schemaVersion: 1;
  packageVersion: string;
  commonAttributes: ComponentAttributeContract[];
  elements: ComponentContract[];
  styles: ComponentContractStyles;
}

export interface ComponentStyleDefinition { name: string; description: string; }
export interface ComponentContractStyles {
  semanticClasses: ComponentStyleDefinition[];
  stateClasses: ComponentStyleDefinition[];
  tailwindUtilities: ComponentStyleDefinition[];
}

export interface ComponentContractDiff {
  breaking: string[];
  additive: string[];
  informational: string[];
  operational: string[];
}
