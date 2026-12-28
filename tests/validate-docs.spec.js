'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { extractReturnKeysAndNested } = require('../bin/lib/ast-extractor.js');
const { validateMetric } = require('../bin/validate-docs.js');

function withTempMetricFile(code, fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-metrics-test-'));
  const filePath = path.join(tmpDir, 'sample_metric.js');
  fs.writeFileSync(filePath, code, 'utf8');
  try {
    return fn(filePath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe('extractReturnKeysAndNested', () => {
  test('unions inferred types across branches regardless of order', () => {
    const code = `
      return fetch('/llms.txt').then(response => {
        if (response.ok) {
          return JSON.stringify({ valid: true, message: "ok" });
        }
        return JSON.stringify({ valid: false, message: response.status });
      });
    `;

    const { propertyTypes } = extractReturnKeysAndNested(code);
    assert.equal(propertyTypes.valid, 'boolean');
    assert.equal(propertyTypes.message, 'string|integer');
  });

  test('extracts property types from .catch() callbacks without adding catch-only keys to returnedKeys', () => {
    const code = `
      return fetch('/llms.txt')
        .then(response => JSON.stringify({ valid: true, message: "ok" }))
        .catch(() => JSON.stringify({ valid: false, message: 500, catchOnly: true }));
    `;

    const { returnedKeys, propertyTypes } = extractReturnKeysAndNested(code);
    assert.ok(returnedKeys.includes('valid'));
    assert.ok(returnedKeys.includes('message'));
    assert.ok(!returnedKeys.includes('catchOnly'));
    assert.equal(propertyTypes.message, 'integer|string');
  });
});

describe('validateMetric', () => {
  test('fails when JSDoc documents string but a later branch assigns integer', () => {
    const code = `
      /**
       * @typedef {Object} SampleMetricMetrics
       * @property {boolean} valid - Whether valid.
       * @property {string} [message] - Status message.
       */
      return fetch('/llms.txt').then(response => {
        if (response.ok) {
          return JSON.stringify({ valid: true, message: "ok" });
        }
        return JSON.stringify({ valid: false, message: response.status });
      });
    `;

    const result = withTempMetricFile(code, validateMetric);
    assert.equal(result.valid, false);
    assert.ok(
      result.errors.some(err => err.includes('Type mismatch for property "message"') && err.includes('string|integer'))
    );
  });

  test('fails when JSDoc documents string but .catch() assigns integer', () => {
    const code = `
      /**
       * @typedef {Object} SampleMetricMetrics
       * @property {boolean} valid - Whether valid.
       * @property {string} [message] - Status message.
       */
      return fetch('/llms.txt')
        .then(() => JSON.stringify({ valid: true, message: "ok" }))
        .catch(() => JSON.stringify({ valid: false, message: 500 }));
    `;

    const result = withTempMetricFile(code, validateMetric);
    assert.equal(result.valid, false);
    assert.ok(
      result.errors.some(err => err.includes('Type mismatch for property "message"') && err.includes('integer|string'))
    );
  });

  test('passes when all branches coerce message to string', () => {
    const code = `
      /**
       * @typedef {Object} SampleMetricMetrics
       * @property {boolean} valid - Whether valid.
       * @property {string} [message] - Status message.
       */
      return fetch('/llms.txt')
        .then(response => {
          if (response.ok) {
            return JSON.stringify({ valid: true, message: "ok" });
          }
          return JSON.stringify({ valid: false, message: String(response.status) });
        })
        .catch(error => JSON.stringify({ valid: false, message: error.message }));
    `;

    const result = withTempMetricFile(code, validateMetric);
    assert.equal(result.valid, true, `Unexpected errors: ${result.errors.join('; ')}`);
  });
});
