//[webmcp]
// Uncomment the previous line for testing on webpagetest.org

/**
 * WebMCP adoption custom metrics evaluated on page crawl.
 * Returns `null` when no declarative WebMCP form, imperative WebMCP API
 * reference, or runtime WebMCP API is detected; when detected, omits empty
 * sections and false/zero fields to minimize storage on non-matching pages.
 * Measures declarative HTML form tool attributes, imperative JavaScript
 * references across legacy (`navigator.modelContext`), current
 * (`document.modelContext`), and upcoming (`window.toolManager`) surfaces,
 * and browser runtime API exposure (including Chrome Origin Trial sites).
 * See [WebMCP specification](https://webmachinelearning.github.io/webmcp/).
 *
 * @typedef {Object} WebmcpMetrics
 * @property {WebmcpDeclarativeData} [declarative] - Declarative WebMCP HTML form tool attributes observed in the rendered DOM (omitted when none are present).
 * @property {WebmcpImperativeData} [imperative] - Imperative WebMCP API references observed in JavaScript response bodies and executable inline scripts (omitted when none are present).
 * @property {WebmcpRuntimeData} [runtime] - Browser runtime WebMCP API presence observed in the crawl environment (omitted when none are present).
 */

/**
 * Declarative WebMCP HTML form metrics (only positive counts and non-empty lists are stored).
 *
 * @typedef {Object} WebmcpDeclarativeData
 * @property {integer} [form_count] - Number of `<form toolname>` elements in the rendered DOM.
 * @property {integer} [autosubmit_count] - Number of `<form toolname toolautosubmit>` elements in the rendered DOM.
 * @property {integer} [with_description_count] - Number of `<form toolname tooldescription>` elements in the rendered DOM.
 * @property {integer} [param_title_count] - Number of elements carrying a `toolparamtitle` attribute.
 * @property {integer} [param_description_count] - Number of elements carrying a `toolparamdescription` attribute.
 * @property {string[]} [tool_names] - Bounded unique list of declared `toolname` attribute values (up to 50 entries, truncated to 80 characters each).
 */

/**
 * Imperative WebMCP script reference metrics (only positive flags and counts are stored).
 *
 * @typedef {Object} WebmcpImperativeData
 * @property {boolean} [document_model_context] - Whether `document.modelContext` (including optional chaining or `in` checks) appears in page JavaScript.
 * @property {boolean} [navigator_model_context] - Whether `navigator.modelContext` (including optional chaining or `in` checks) appears in page JavaScript.
 * @property {boolean} [window_tool_manager] - Whether `window.toolManager` or `globalThis.toolManager` appears in page JavaScript.
 * @property {boolean} [register_tool] - Whether `.registerTool(` or `.provideContext(` appears in page JavaScript alongside a WebMCP surface reference.
 * @property {boolean} [tool_events] - Whether `ontoolactivated`, `ontoolcancel`, `toolactivated`, or `toolcancel` event listeners appear in page JavaScript.
 * @property {integer} [matching_script_count] - Number of JavaScript resources or inline scripts matching at least one WebMCP API pattern.
 */

/**
 * Browser runtime WebMCP API exposure metrics (only true flags are stored).
 *
 * @typedef {Object} WebmcpRuntimeData
 * @property {boolean} [has_document_model_context] - Whether `'modelContext' in document` is true in the crawl browser.
 * @property {boolean} [has_navigator_model_context] - Whether `'modelContext' in navigator` is true in the crawl browser.
 * @property {boolean} [has_window_tool_manager] - Whether `'toolManager' in window` is true in the crawl browser.
 */

const responseBodies = $WPT_BODIES;

const MAX_TOOL_NAMES = 50;
const MAX_TOOL_NAME_LEN = 80;

const DOCUMENT_MODEL_CONTEXT_RE = /\bdocument\s*\??\.\s*modelContext\b|['"]modelContext['"]\s+in\s+document\b/;
const NAVIGATOR_MODEL_CONTEXT_RE = /\bnavigator\s*\??\.\s*modelContext\b|['"]modelContext['"]\s+in\s+navigator\b/;
const WINDOW_TOOL_MANAGER_RE = /\b(?:window|globalThis)\s*\??\.\s*toolManager\b|['"]toolManager['"]\s+in\s+(?:window|globalThis)\b/;
const REGISTER_TOOL_RE = /\.(?:registerTool|provideContext)\s*\(/;
const TOOL_EVENTS_RE = /\b(?:ontoolactivated|ontoolcancel)\b|addEventListener\s*\(\s*['"]tool(?:activated|cancel)['"]/;

const NON_EXECUTABLE_SCRIPT_TYPES = new Set([
  'application/json',
  'application/ld+json',
  'importmap',
  'speculationrules',
  'text/plain',
  'text/template',
  'text/html',
]);

/**
 * Checks whether a response-body entry is a JavaScript response (avoiding HTML prose false positives).
 *
 * @param {Object} entry - A HAR response-body entry.
 * @returns {boolean} True when the response is a JavaScript resource with a string body.
 */
function isJavaScriptBody(entry) {
  if (!entry || typeof entry.response_body !== 'string' || entry.response_body.length === 0) {
    return false;
  }
  if (entry.type === 'Script') {
    return true;
  }
  const headers = entry.response_headers || {};
  const rawCt = headers['content-type'] || headers['Content-Type'] || '';
  const mimeType = String(rawCt).split(';')[0].trim().toLowerCase();
  const url = String(entry.url || '');
  return /\.m?js(?:$|[?#])/.test(url) && mimeType.endsWith('script');
}

/**
 * Collects declarative WebMCP HTML form attributes from the rendered DOM.
 *
 * @returns {WebmcpDeclarativeData|undefined} Positive declarative counts and tool names, or `undefined` when absent.
 */
function collectDeclarative() {
  const forms = Array.from(document.querySelectorAll('form[toolname]'));
  const form_count = forms.length;
  const param_title_count = document.querySelectorAll('[toolparamtitle]').length;
  const param_description_count = document.querySelectorAll('[toolparamdescription]').length;

  if (!form_count && !param_title_count && !param_description_count) {
    return undefined;
  }

  const seenNames = new Set();
  for (const form of forms) {
    const raw = (form.getAttribute('toolname') || '').trim();
    if (raw && seenNames.size < MAX_TOOL_NAMES) {
      seenNames.add(raw.slice(0, MAX_TOOL_NAME_LEN));
    }
  }

  const data = {};
  if (form_count > 0) {
    data.form_count = form_count;
    const autosubmit_count = document.querySelectorAll('form[toolname][toolautosubmit]').length;
    const with_description_count = document.querySelectorAll('form[toolname][tooldescription]').length;
    if (autosubmit_count > 0) data.autosubmit_count = autosubmit_count;
    if (with_description_count > 0) data.with_description_count = with_description_count;
  }
  if (param_title_count > 0) data.param_title_count = param_title_count;
  if (param_description_count > 0) data.param_description_count = param_description_count;
  if (seenNames.size > 0) data.tool_names = Array.from(seenNames);
  return data;
}

/**
 * Collects imperative WebMCP API references from script response bodies and executable inline `<script>` tags.
 *
 * @returns {WebmcpImperativeData|undefined} Positive imperative reference flags and count, or `undefined` when absent.
 */
function collectImperative() {
  let document_model_context = false;
  let navigator_model_context = false;
  let window_tool_manager = false;
  let saw_register_call = false;
  let tool_events = false;
  let matching_script_count = 0;

  const scanScriptText = (text) => {
    if (!text) return;
    const hasDoc = DOCUMENT_MODEL_CONTEXT_RE.test(text);
    const hasNav = NAVIGATOR_MODEL_CONTEXT_RE.test(text);
    const hasTm = WINDOW_TOOL_MANAGER_RE.test(text);
    const hasEvents = TOOL_EVENTS_RE.test(text);
    const hasSurface = hasDoc || hasNav || hasTm;

    if (hasDoc) document_model_context = true;
    if (hasNav) navigator_model_context = true;
    if (hasTm) window_tool_manager = true;
    if (REGISTER_TOOL_RE.test(text)) saw_register_call = true;
    if (hasEvents) tool_events = true;
    if (hasSurface || hasEvents) {
      matching_script_count += 1;
    }
  };

  if (Array.isArray(responseBodies)) {
    for (const entry of responseBodies) {
      if (isJavaScriptBody(entry)) {
        scanScriptText(entry.response_body);
      }
    }
  }

  const inlineScripts = document.querySelectorAll('script:not([src])');
  for (const script of inlineScripts) {
    const typeAttr = (script.getAttribute('type') || '').trim().toLowerCase();
    if (typeAttr && NON_EXECUTABLE_SCRIPT_TYPES.has(typeAttr)) {
      continue;
    }
    scanScriptText(script.textContent || '');
  }

  const hasAnySurface = document_model_context || navigator_model_context || window_tool_manager;
  if (!hasAnySurface && !tool_events) {
    return undefined;
  }

  const data = {};
  if (document_model_context) data.document_model_context = true;
  if (navigator_model_context) data.navigator_model_context = true;
  if (window_tool_manager) data.window_tool_manager = true;
  if (hasAnySurface && saw_register_call) data.register_tool = true;
  if (tool_events) data.tool_events = true;
  if (matching_script_count > 0) data.matching_script_count = matching_script_count;
  return data;
}

/**
 * Inspects browser runtime WebMCP API presence (such as Chrome Origin Trial enabled pages).
 *
 * @returns {WebmcpRuntimeData|undefined} True runtime availability flags, or `undefined` when absent.
 */
function collectRuntime() {
  const has_document_model_context = typeof document !== 'undefined' && 'modelContext' in document;
  const has_navigator_model_context = typeof navigator !== 'undefined' && 'modelContext' in navigator;
  const has_window_tool_manager = typeof window !== 'undefined' && 'toolManager' in window;

  if (!has_document_model_context && !has_navigator_model_context && !has_window_tool_manager) {
    return undefined;
  }

  const data = {};
  if (has_document_model_context) data.has_document_model_context = true;
  if (has_navigator_model_context) data.has_navigator_model_context = true;
  if (has_window_tool_manager) data.has_window_tool_manager = true;
  return data;
}

const declarative = collectDeclarative();
const imperative = collectImperative();
const runtime = collectRuntime();

if (!declarative && !imperative && !runtime) {
  return null;
}

return JSON.stringify({
  declarative,
  imperative,
  runtime,
});
