'use strict';

const { generateMDX, updateOtherIndex } = require('../bin/generate-docs.js');

const SAMPLE_OTHER_INDEX = `---
title: Other custom metric
description: Reference docs for the other custom metric
---

_Appears in: [\`custom_metrics\`](/docs/reference/structs/custom-metrics/) struct_\\
_As: [\`other\`](/docs/reference/structs/custom-metrics/#other)_

## Schema

### \`ads\`

Advertising technology and usage. See the [ads](/docs/reference/custom-metrics/other/ads/) custom metric for more information.

### \`almanac\`

Metrics defined in the early versions of Web Almanac crawls.

### \`lib-detector-version\`

Libraries detector version.

### \`localstorage_size\`

Size of local storage.
`;

describe('updateOtherIndex', () => {
  test('inserts a new other metric alphabetically with JSDoc description and subpage link', () => {
    const updated = updateOtherIndex(SAMPLE_OTHER_INDEX, [
      {
        metricName: 'llms_txt_validation',
        description: "Validation result for a site's `/llms.txt` file."
      }
    ]);

    const libIdx = updated.indexOf('### `lib-detector-version`');
    const llmsIdx = updated.indexOf('### `llms_txt_validation`');
    const localStorageIdx = updated.indexOf('### `localstorage_size`');

    expect(llmsIdx).toBeGreaterThan(libIdx);
    expect(localStorageIdx).toBeGreaterThan(llmsIdx);
    expect(updated).toContain(
      "Validation result for a site's `/llms.txt` file. See the [llms_txt_validation](/docs/reference/custom-metrics/other/llms_txt_validation/) custom metric for more information."
    );
  });

  test('preserves existing entries with links and is idempotent', () => {
    const metrics = [
      {
        metricName: 'ads',
        description: 'Some different description'
      },
      {
        metricName: 'llms_txt_validation',
        description: "Validation result for a site's `/llms.txt` file."
      }
    ];

    const firstPass = updateOtherIndex(SAMPLE_OTHER_INDEX, metrics);
    const secondPass = updateOtherIndex(firstPass, metrics);

    expect(firstPass).toContain(
      'Advertising technology and usage. See the [ads](/docs/reference/custom-metrics/other/ads/) custom metric for more information.'
    );
    expect(firstPass).not.toContain('Some different description');
    expect(secondPass).toBe(firstPass);
  });

  test('appends subpage link to an existing entry that lacks one', () => {
    const updated = updateOtherIndex(SAMPLE_OTHER_INDEX, [
      {
        metricName: 'almanac',
        description: 'Ignored when entry already exists'
      }
    ]);

    expect(updated).toContain(
      'Metrics defined in the early versions of Web Almanac crawls. See the [almanac](/docs/reference/custom-metrics/other/almanac/) custom metric for more information.'
    );
  });

  test('falls back to link sentence when description is empty', () => {
    const updated = updateOtherIndex(SAMPLE_OTHER_INDEX, [
      {
        metricName: 'llms_txt_validation',
        description: ''
      }
    ]);

    expect(updated).toContain(
      '### `llms_txt_validation`\n\nSee the [llms_txt_validation](/docs/reference/custom-metrics/other/llms_txt_validation/) custom metric for more information.'
    );
  });
});

describe('generateMDX', () => {
  test('emits lowercase hash anchors in parentLink', () => {
    const typedefs = new Map([
      [
        'MyCustomMetrics',
        {
          name: 'MyCustomMetrics',
          description: 'Test metric.',
          properties: [
            { name: 'ok', type: 'boolean', description: 'Whether it succeeded.' }
          ]
        }
      ]
    ]);

    const mdx = generateMDX('MyCustom', typedefs);
    expect(mdx).toContain(
      '_As: [`MyCustom`](/docs/reference/custom-metrics/other/#mycustom)_'
    );
  });
});
