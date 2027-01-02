import { bindingInference } from './binding-inference';
import { buildComponentContracts } from './registry-base';
import { commonComponentAttributes } from './shared';
import type { ComponentContract } from './types';

export { historicalElementIndex, historicalElementOrder, rawNodelDocumentElements } from './registry-base';

export const componentContracts = buildComponentContracts(bindingInference);
export const componentContractCommonAttributes = commonComponentAttributes;

export function findComponentContract(name: string): ComponentContract | undefined {
  return componentContracts.find((element) => element.name === name);
}
