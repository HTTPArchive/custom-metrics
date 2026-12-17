#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const {
  TOP_LEVEL_METRICS,
  normalizeType,
  extractCustomTypeName,
  cleanDescription
} = require('./lib/types.js');
const {
  getPrimaryTypedef
} = require('./lib/jsdoc-parser.js');
const {
  getAnnotatedMetricFiles
} = require('./lib/file-utils.js');

/**
 * Recursively renders schema properties down to basic types in markdown format.
 */
function renderProperties(properties, prefix = '', headingLevel = 3, typedefs = new Map(), visited = new Set()) {
  let mdx = '';
  const hashes = '#'.repeat(headingLevel);

  for (const prop of properties) {
    const rawType = prop.type || 'unknown';
    const customTypeName = extractCustomTypeName(rawType, typedefs);
    const isArray = rawType.includes('[]') || /Array</i.test(rawType);
    const normalizedType = normalizeType(rawType);

    const displayType = customTypeName
      ? (isArray ? 'array<object>' : 'object')
      : normalizedType;

    const fullPath = prefix ? `${prefix}.${prop.name}` : prop.name;

    mdx += `${hashes} \`${fullPath}\`\n\n`;
    mdx += `Type: \`${displayType}\`\n\n`;
    mdx += `${cleanDescription(prop.description)}\n\n`;

    if (customTypeName && typedefs.has(customTypeName) && !visited.has(customTypeName)) {
      const nestedTypedef = typedefs.get(customTypeName);
      const nextPrefix = isArray ? `${fullPath}[i]` : fullPath;
      const nextVisited = new Set(visited).add(customTypeName);
      mdx += renderProperties(nestedTypedef.properties, nextPrefix, headingLevel + 1, typedefs, nextVisited);
    }
  }

  return mdx;
}

/**
 * Generates Starlight-compliant MDX content from parsed JSDoc typedefs.
 */
function generateMDX(metricName, typedefs) {
  const primaryTypedef = getPrimaryTypedef(metricName, typedefs);
  const capitalizedName = metricName.charAt(0).toUpperCase() + metricName.slice(1);
  const isTopLevel = TOP_LEVEL_METRICS.has(metricName);

  const anchor = metricName.toLowerCase();
  const parentLink = isTopLevel
    ? `_Appears in: [\`custom_metrics\`](/docs/reference/structs/custom-metrics/) struct_\\\n_As: [\`${metricName}\`](/docs/reference/structs/custom-metrics/#${anchor})_`
    : `_Appears in: [\`custom_metrics.other\`](/docs/reference/custom-metrics/other/) struct_\\\n_As: [\`${metricName}\`](/docs/reference/custom-metrics/other/#${anchor})_`;

  let mdx = `---
title: ${capitalizedName} custom metric
description: Reference docs for the ${metricName} custom metric
---

${parentLink}

## Schema

`;

  mdx += renderProperties(primaryTypedef.properties, '', 3, typedefs);

  return mdx;
}

/**
 * Updates `other/index.mdx` so every documented `other` metric has a heading and subpage link.
 */
function updateOtherIndex(indexContent, otherMetrics) {
  if (!otherMetrics || otherMetrics.length === 0) {
    return indexContent;
  }

  const normalized = indexContent.replace(/\r\n/g, '\n');
  const headingRegex = /^### `([^`]+)`/gm;
  const matches = Array.from(normalized.matchAll(headingRegex));

  const preamble = matches.length > 0
    ? normalized.slice(0, matches[0].index)
    : normalized;

  const entries = matches.map((match, idx) => {
    const start = match.index;
    const end = idx + 1 < matches.length ? matches[idx + 1].index : normalized.length;
    return {
      name: match[1],
      block: normalized.slice(start, end).trimEnd()
    };
  });

  for (const { metricName, description } of otherMetrics) {
    const subpagePath = `/docs/reference/custom-metrics/other/${metricName}/`;
    const linkSentence = `See the [${metricName}](${subpagePath}) custom metric for more information.`;
    const existing = entries.find(entry => entry.name === metricName);

    if (existing) {
      if (!existing.block.includes(subpagePath)) {
        const trimmed = existing.block.trimEnd();
        const withPunctuation = /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
        existing.block = `${withPunctuation} ${linkSentence}`;
      }
      continue;
    }

    const collapsedDesc = (description || '').replace(/\s+/g, ' ').trim();
    const summary = collapsedDesc
      ? (/[.!?]$/.test(collapsedDesc) ? collapsedDesc : `${collapsedDesc}.`)
      : '';
    const body = summary ? `${summary} ${linkSentence}` : linkSentence;
    const block = `### \`${metricName}\`\n\n${body}`;

    const insertIdx = entries.findIndex(
      entry => entry.name.toLowerCase() > metricName.toLowerCase()
    );
    if (insertIdx === -1) {
      entries.push({ name: metricName, block });
    } else {
      entries.splice(insertIdx, 0, { name: metricName, block });
    }
  }

  if (entries.length === 0) {
    return `${preamble.trimEnd()}\n`;
  }

  return `${preamble.trimEnd()}\n\n${entries.map(entry => entry.block.trimEnd()).join('\n\n')}\n`;
}

// CLI execution
if (require.main === module) {
  const { validateMetric } = require('./validate-docs.js');
  const args = process.argv.slice(2);
  let outDir = path.join(__dirname, '../../httparchive.org/src/content/docs/docs/reference/custom-metrics');
  let explicitFiles = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out' && args[i + 1]) {
      outDir = path.resolve(args[i + 1]);
      i++;
    } else if (!args[i].startsWith('--')) {
      explicitFiles.push(path.resolve(args[i]));
    }
  }

  const targetFiles = explicitFiles.length > 0 ? explicitFiles : getAnnotatedMetricFiles();
  const otherMetrics = [];

  fs.mkdirSync(outDir, { recursive: true });

  for (const file of targetFiles) {
    const metricName = path.basename(file, '.js');
    console.log(`Generating docs for ${metricName}...`);

    const validation = validateMetric(file);
    if (!validation.valid) {
      console.error(`❌ Validation failed for ${file}. Docs generation aborted:`);
      for (const err of validation.errors) {
        console.error(`   - ${err}`);
      }
      process.exit(1);
    }

    const isTopLevel = TOP_LEVEL_METRICS.has(metricName);
    const targetDir = isTopLevel ? outDir : path.join(outDir, 'other');
    fs.mkdirSync(targetDir, { recursive: true });

    const mdxContent = generateMDX(metricName, validation.typedefs);
    const outFile = path.join(targetDir, `${metricName}.mdx`);
    fs.writeFileSync(outFile, mdxContent, 'utf8');
    console.log(`✅ Generated ${outFile}\n`);

    if (!isTopLevel) {
      const primaryTypedef = getPrimaryTypedef(metricName, validation.typedefs);
      otherMetrics.push({
        metricName,
        description: cleanDescription(primaryTypedef?.description)
      });
    }
  }

  if (otherMetrics.length > 0) {
    const otherIndexFile = path.join(outDir, 'other', 'index.mdx');
    if (fs.existsSync(otherIndexFile)) {
      const existingContent = fs.readFileSync(otherIndexFile, 'utf8');
      const updatedContent = updateOtherIndex(existingContent, otherMetrics);
      if (updatedContent !== existingContent) {
        fs.writeFileSync(otherIndexFile, updatedContent, 'utf8');
        console.log(`✅ Updated ${otherIndexFile}\n`);
      }
    }
  }
}

module.exports = {
  generateMDX,
  renderProperties,
  updateOtherIndex
};
