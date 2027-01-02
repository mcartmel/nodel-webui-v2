import { createCommonComponentAttributes } from './common-attributes';
import { buildComponentContracts } from './registry-base';
import type { ComponentContract } from './types';

// Use this entry point for editor assistance and the catalogue. Inference
// rules belong in the published contract, not the browser's static imports.
export const componentContracts = buildComponentContracts();
export const componentContractCommonAttributes = createCommonComponentAttributes();

export function findComponentContract(name: string): ComponentContract | undefined {
  return componentContracts.find((element) => element.name === name);
}
