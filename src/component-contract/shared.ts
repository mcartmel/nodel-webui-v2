import { visibilityPayload } from './binding-inference';
import { createCommonComponentAttributes } from './common-attributes';

export { visibilityPayload };

export const commonComponentAttributes = createCommonComponentAttributes({ kind: 'visibility', bindingAttributes: ['signal', 'signals'], payload: visibilityPayload });

export const visibilitySignalsDescription = ' Visibility may also be bound with SignalName[.path]:visibility in this same signals attribute.';
