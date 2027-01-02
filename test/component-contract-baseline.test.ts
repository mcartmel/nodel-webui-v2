// @vitest-environment node

import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import {
  componentContractDocument,
  diffComponentContracts,
  validateComponentContract
} from '../src/component-contract';
import type {
  ComponentAttributeContract,
  ComponentContractDiff,
  ComponentContractDocument,
  NodelAttributeDefinition,
  NodelElementDefinition
} from '../src/component-contract';

interface StageZeroSnapshot {
  packageVersion: string;
  commonAttributes: NodelAttributeDefinition[];
  elements: NodelElementDefinition[];
}

interface ReviewedBaseline {
  baseline: string;
  golden: string;
  serializedSha256: string;
  reviewedDiff: ComponentContractDiff;
  contractAnnotations: Record<string, unknown>;
}

function annotateAttribute(attribute: NodelAttributeDefinition, current: ComponentAttributeContract | undefined, completion: ComponentAttributeContract['completion']): ComponentAttributeContract {
  return {
    ...attribute,
    valueType: attribute.valueType ?? 'string',
    completion: current?.completion ?? completion,
    consumption: current?.consumption ?? 'observed',
    lifecycle: current?.lifecycle ?? 'dynamic',
    ...(current?.consumer ? { consumer: current.consumer } : {})
  };
}

function legacySurfaceDocument(snapshot: StageZeroSnapshot): ComponentContractDocument {
  const current = componentContractDocument(snapshot.packageVersion);
  const currentElements = new Map(current.elements.map((element) => [element.name, element]));
  return {
    ...current,
    commonAttributes: snapshot.commonAttributes.map((attribute) => annotateAttribute(
      attribute,
      current.commonAttributes.find((candidate) => candidate.name === attribute.name),
      'recommended'
    )),
    elements: snapshot.elements.map((element) => {
      const canonical = currentElements.get(element.name);
      if (!canonical) throw new Error(`Stage 0 contains an unknown element: ${element.name}`);
      return {
        ...canonical,
        description: element.description,
        ...(element.catalogue === undefined ? {} : { catalogue: element.catalogue }),
        ...(element.snippet === undefined ? {} : { snippet: element.snippet }),
        attributes: element.attributes.map((attribute) => annotateAttribute(
          attribute,
          canonical.attributes.find((candidate) => candidate.name === attribute.name),
          canonical.completion
        ))
      };
    })
  };
}

function annotationSummary(document: ComponentContractDocument) {
  const attributes = document.elements.flatMap((element) => element.attributes);
  const count = (values: string[], value: string) => values.filter((candidate) => candidate === value).length;
  const audiences = document.elements.map((element) => element.audience);
  const registrations = document.elements.map((element) => element.registration);
  const completions = document.elements.map((element) => element.completion);
  const consumptions = attributes.map((attribute) => attribute.consumption);
  return {
    elements: document.elements.length,
    attributes: attributes.length,
    audiences: { custom: count(audiences, 'custom'), core: count(audiences, 'core'), internal: count(audiences, 'internal') },
    registrations: { eager: count(registrations, 'eager'), lazy: count(registrations, 'lazy'), 'auto-host': count(registrations, 'auto-host') },
    completion: { recommended: count(completions, 'recommended'), advanced: count(completions, 'advanced'), hidden: count(completions, 'hidden') },
    consumption: {
      observed: count(consumptions, 'observed'),
      initialization: count(consumptions, 'initialization'),
      parent: count(consumptions, 'parent'),
      'contextual-child': count(consumptions, 'contextual-child'),
      wildcard: count(consumptions, 'wildcard')
    },
    actionBindings: document.elements.reduce((total, element) => total + element.actionBindings.length, 0),
    signalBindings: document.elements.reduce((total, element) => total + element.signalBindings.length, 0),
    signalTargets: document.elements.reduce((total, element) => total + element.signalBindings.reduce((subtotal, binding) => subtotal + binding.targets.length, 0), 0),
    events: document.elements.reduce((total, element) => total + element.events.length, 0),
    compositionRules: document.elements.filter((element) => element.composition).length,
    commonAttributes: document.commonAttributes.length,
    styles: Object.fromEntries(Object.entries(document.styles).map(([category, styles]) => [category, styles.length]))
  };
}

describe('Stage 1 reviewed component API baseline', () => {
  it('matches the reviewed Stage 0 API diff and canonical annotation counts', async () => {
    const fixtureRoot = resolve(process.cwd(), 'test/fixtures');
    const reviewed = JSON.parse(await readFile(resolve(fixtureRoot, 'production-refinement-stage1-api-diff.json'), 'utf8')) as ReviewedBaseline;
    const stageZero = JSON.parse(await readFile(resolve(fixtureRoot, reviewed.baseline), 'utf8')) as StageZeroSnapshot;
    const goldenSource = await readFile(resolve(fixtureRoot, reviewed.golden), 'utf8');
    const golden = JSON.parse(goldenSource) as ComponentContractDocument;
    const current = componentContractDocument(golden.packageVersion);
    expect(diffComponentContracts(legacySurfaceDocument(stageZero), current)).toEqual(reviewed.reviewedDiff);
    expect(annotationSummary(current)).toEqual(reviewed.contractAnnotations);
    expect(validateComponentContract(golden)).toEqual([]);
    const goldenDiff = diffComponentContracts(golden, current);
    // The independent Mk3 inventory tests lock the individual binding columns.
    // Here review the legacy authoring diff separately from added binding metadata.
    const metadataAddition = /\.(?:payloads\.[^.]+|payload|signalReference|ownedChildActions|actionContexts|actionGuards|directionalActions): added$/;
    const additions = goldenDiff.additive.filter((entry) => metadataAddition.test(entry));
    expect(additions.filter((entry) => entry.includes('.payloads.'))).toHaveLength(current.elements.flatMap((element) => element.actionBindings).flatMap(({ phases }) => phases).length);
    expect(additions.filter((entry) => entry.endsWith('.payload: added'))).toHaveLength(153); // New targets are reported as targets, not as separate payload entries.
    expect(additions.filter((entry) => entry.endsWith('.signalReference: added'))).toHaveLength(10);
    expect(additions.filter((entry) => /\.(?:ownedChildActions|actionContexts|actionGuards|directionalActions): added$/.test(entry))).toEqual([
      'elements.nodel-fader.actionGuards: added', 'elements.nodel-pad.directionalActions: added', 'elements.nodel-palette.actionContexts: added', 'elements.nodel-palette.ownedChildActions: added',
      'elements.nodel-segmented.ownedChildActions: added', 'elements.nodel-select.ownedChildActions: added', 'elements.nodel-shortcut.actionGuards: added', 'elements.nodel-stepper.actionGuards: added'
    ]);
    const addedTargets = (tag: string, attr: string, names: string) => names.split(' ').map((name) => `elements.nodel-${tag}.signalBindings.${attr}.targets.${name}: added`);
    expect({ ...goldenDiff, additive: goldenDiff.additive.filter((entry) => !metadataAddition.test(entry)) }).toEqual({
      breaking: [],
      additive: [
        'elements.nodel-app.attributes.background-brightness: added',
        'elements.nodel-app.attributes.background-color: added',
        'elements.nodel-app.attributes.background-image-fit: added',
        'elements.nodel-app.attributes.background-image-position: added',
        'elements.nodel-app.attributes.background-image: added',
        'elements.nodel-app.attributes.background-pattern-scale: added',
        'elements.nodel-app.attributes.background-pattern-strength: added',
        'elements.nodel-app.attributes.background-pattern: added',
        ...addedTargets('button', 'join', 'disabled label'),
        'elements.nodel-button.signalBindings.join.targets.active.aggregations: added all',
        'elements.nodel-button.signalBindings.join.targets.active.aggregations: added any',
        'elements.nodel-fader.attributes.readout-position: added',
        'elements.nodel-fader.attributes.visual: added',
        ...addedTargets('fader', 'join', 'disabled label'),
        'elements.nodel-icon.signalBindings.signal.targets.alt: added',
        'elements.nodel-icon.signalBindings.signal.targets.family: added',
        'elements.nodel-icon.signalBindings.signal.targets.label: added',
        'elements.nodel-icon.signalBindings.signal.targets.style: added',
        'elements.nodel-icon.signalBindings.signal.targets.tone: added',
        'elements.nodel-page.attributes.background-brightness: added',
        'elements.nodel-page.attributes.background-color: added',
        'elements.nodel-page.attributes.background-image-fit: added',
        'elements.nodel-page.attributes.background-image-position: added',
        'elements.nodel-page.attributes.background-image: added',
        'elements.nodel-page.attributes.background-pattern-scale: added',
        'elements.nodel-page.attributes.background-pattern-strength: added',
        'elements.nodel-page.attributes.background-pattern: added',
        ...addedTargets('palette', 'join', 'custom-color disabled label'),
        ...['segmented', 'select'].flatMap((name) => [
          ...addedTargets(name, 'join', 'disabled label options'),
          `elements.nodel-${name}.signalBindings.options-signal.defaultTarget: added`,
          ...addedTargets(name, 'options-signal', 'disabled label value')
        ]),
        ...addedTargets('stepper', 'join', 'disabled label'),
        ...addedTargets('toggle', 'join', 'disabled label'),
        'elements.nodel-topology: added'
      ].sort(),
      informational: [
        'elements.nodel-button.attributes.confirm-code-signal.description: changed',
        'elements.nodel-fader.attributes.compound-align.description: changed',
        'elements.nodel-fader.attributes.confirm-code-signal.description: changed',
        'elements.nodel-fader.attributes.live-interval.description: changed',
        'elements.nodel-fader.attributes.step.description: changed',
        'elements.nodel-icon.attributes.family.description: changed',
        'elements.nodel-icon.attributes.family.syntax: changed',
        'elements.nodel-icon.attributes.name.description: changed',
        'elements.nodel-icon.attributes.name.syntax: changed',
        'elements.nodel-icon.attributes.style.description: changed',
        'elements.nodel-icon.attributes.style.syntax: changed',
        'elements.nodel-icon.snippet: changed',
        'elements.nodel-pad.attributes.confirm-code-signal.description: changed',
        'elements.nodel-palette.attributes.confirm-code-signal.description: changed',
        'elements.nodel-segmented.attributes.confirm-code-signal.description: changed',
        'elements.nodel-segmented.attributes.options-signal.syntax: changed',
        'elements.nodel-select.attributes.confirm-code-signal.description: changed',
        'elements.nodel-select.attributes.options-signal.syntax: changed',
        'elements.nodel-shortcut.attributes.confirm-code-signal.description: changed',
        'elements.nodel-stepper.attributes.confirm-code-signal.description: changed',
        'elements.nodel-toggle.attributes.confirm-code-signal.description: changed'
      ],
      operational: []
    });
    expect(goldenSource).toBe(`${JSON.stringify(golden, null, 2)}\n`);
    expect(createHash('sha256').update(goldenSource).digest('hex')).toBe(reviewed.serializedSha256);
  });
});
