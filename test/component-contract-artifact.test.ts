// @vitest-environment node

import { componentContractDocument, serializeComponentContract, validateComponentContract } from '../src/component-contract';
import { componentContractCommonAttributes, componentContracts } from '../src/component-contract/browser';
// @ts-expect-error Release validators are intentionally plain Node ESM.
import { validateComponentContractArtifact } from '../scripts/component-contract-validator.mjs';

describe('component contract artifact validator parity', () => {
  it('accepts the canonical serialized document in both validation layers', () => {
    const source = serializeComponentContract('1.2.3');
    expect(validateComponentContract(componentContractDocument('1.2.3'))).toEqual([]);
    expect(validateComponentContractArtifact(source, '1.2.3')).toEqual(JSON.parse(source));
  });

  it('keeps all authoring metadata in the browser registry except tooling-only inference rules', () => {
    const { commonAttributes, elements } = structuredClone(componentContractDocument('1.2.3'));
    for (const attribute of commonAttributes) delete attribute.signalReference;
    for (const element of elements) {
      delete element.ownedChildActions;
      delete element.directionalActions;
      delete element.actionContexts;
      delete element.actionGuards;
      for (const attribute of element.attributes) delete attribute.signalReference;
      for (const binding of element.actionBindings) delete binding.payloads;
      for (const binding of element.signalBindings) {
        for (const target of binding.targets) delete target.payload;
      }
    }
    expect(componentContractCommonAttributes).toStrictEqual(commonAttributes);
    expect(componentContracts).toStrictEqual(elements);
  });

  it.each([
    ['invalid value type', (document: any) => { document.elements[0].attributes[0].valueType = 'anything'; }],
    ['nonnumeric constraints', (document: any) => { document.elements[0].attributes[0].numeric = { min: 1 }; }],
    ['invalid style', (document: any) => { document.styles.semanticClasses[0].description = ''; }],
    ['unexpected key', (document: any) => { document.elements[0].attributes[0].sourcePath = '/tmp/source.ts'; }]
  ])('rejects %s before serialization and at artifact boundaries', (_label, mutate) => {
    const document = structuredClone(componentContractDocument('1.2.3')) as any;
    mutate(document);
    expect(validateComponentContract(document)).not.toEqual([]);
    expect(() => validateComponentContractArtifact(JSON.stringify(document), '1.2.3')).toThrow(/Component contract/);
  });

  it.each([
    ['invalid default wrapper key', (document: any) => { const toggle = (document.elements as Array<{ name: string; signalBindings: Array<{ targets: Array<{ payload: Record<string, unknown> }> }> }>).find((item) => item.name === 'nodel-toggle'); const target = toggle?.signalBindings[0]?.targets[0]; if (target) target.payload.extra = true; }],
    ['empty unlessPresent', (document: any) => { const toggle = (document.elements as Array<{ name: string; signalBindings: Array<{ targets: Array<{ name: string; payload: Record<string, unknown> }> }> }>).find((item) => item.name === 'nodel-toggle'); const target = toggle?.signalBindings[0]?.targets.find((item) => item.name === 'state'); if (target) target.payload.unlessPresent = []; }],
    ['default wrapper dynamic target mismatch', (document: any) => {
      type ElementForMutation = { name: string; signalBindings?: Array<{ attribute: string; targets: Array<{ name: string; payload?: { kind: string; rule?: Record<string, unknown> } }> }> };
      const select = (document.elements as ElementForMutation[]).find((item) => item.name === 'nodel-select');
      const target = select?.signalBindings?.find((binding) => binding.attribute === 'signal')?.targets.find((item) => item.name === 'value');
      if (target?.payload?.kind === 'default' && target.payload.rule) target.payload.rule.dynamicTarget = 'label';
    }, /signalBindings\.signal\.targets\.value\.payload\.rule\.dynamicTarget: must reference an unaggregated array target/],
    ['default wrapper on action payload', (document: any) => { const toggle = (document.elements as Array<{ name: string; actionBindings: Array<{ payloads: Record<string, unknown> }> }>).find((item) => item.name === 'nodel-toggle'); const payloads = toggle?.actionBindings[0]?.payloads; if (payloads) payloads.toggle = { kind: 'default', rule: { kind: 'argument', attribute: 'on-arg' } }; }]
  ])('rejects %s consistently', (_label, mutate, expectedError?: RegExp) => {
    const document = structuredClone(componentContractDocument('1.2.3')) as any;
    mutate(document);
    const errors = validateComponentContract(document);
    expect(errors).not.toEqual([]);
    if (expectedError) expect(errors.join('\n')).toMatch(expectedError);
    expect(() => validateComponentContractArtifact(JSON.stringify(document), '1.2.3')).toThrow(/Component contract/);
  });
});
