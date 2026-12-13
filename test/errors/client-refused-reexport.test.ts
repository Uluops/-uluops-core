/**
 * sdk-core 0.24.0 (core 0.61.0): ClientRefusedError and its guard are re-exported as sdk-core's own
 * values, from both the errors module and the package root, so a consumer of @uluops/core sees the
 * same class the SDKs throw (one sdk-core in the tree).
 */
import { describe, it, expect } from 'vitest';
import * as sdkCore from '@uluops/sdk-core/errors';
import * as opsSdk from '@uluops/ops-sdk/errors';
import * as registrySdk from '@uluops/registry-sdk/errors';
import * as errors from '../../src/errors/index.js';
import * as root from '../../src/index.js';

describe('ClientRefusedError re-export', () => {
  it('is the single sdk-core class across core, ops-sdk and registry-sdk', () => {
    for (const m of [errors, root, opsSdk, registrySdk]) {
      expect(m.ClientRefusedError).toBe(sdkCore.ClientRefusedError);
      expect(m.isClientRefusedError).toBe(sdkCore.isClientRefusedError);
    }
  });

  it('is still caught as a ValidationError', () => {
    const e = new errors.ClientRefusedError('refused');
    expect(errors.isValidationError(e)).toBe(true);
    expect(e.code).toBe('CLIENT_REFUSED');
  });
});
