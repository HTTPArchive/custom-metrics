//[webmcp]
// Uncomment the previous line for testing on webpagetest.org

/**
 * WebMCP adoption custom metrics evaluated on page crawl.
 * Measures declarative HTML form tool attributes, imperative JavaScript
 * references across legacy (`navigator.modelContext`), current
 * (`document.modelContext`), and upcoming (`window.toolManager`) surfaces,
 * and browser runtime API exposure (including Chrome Origin Trial sites).
 * See [WebMCP specification](https://webmachinelearning.github.io/webmcp/).
 *
 * @typedef {Object} WebmcpMetrics
 * @property {boolean} detected - Whether any declarative WebMCP form, imperative WebMCP API reference, or runtime WebMCP API was detected on the page.
 * @property {WebmcpDeclarativeData} declarative - Declarative WebMCP HTML form tool attributes observed in the rendered DOM.
 * @property {WebmcpImperativeData} imperative - Imperative WebMCP API references observed in JavaScript response bodies and executable inline scripts.
 * @property {WebmcpRuntimeData} runtime - Browser runtime WebMCP API presence observed in the crawl environment (such as Origin Trial enabled pages).
 */

/**
 * Declarative WebMCP HTML form metrics.
 *
 * @typedef {Object} WebmcpDeclarativeData
 * @property {integer} form_count - Number of `<form toolname>` elements in the rendered DOM.
 * @property {integer} autosubmit_count - Number of `<form toolname toolautosubmit>` elements in the rendered DOM.
 * @property {integer} with_description_count - Number of `<form toolname tooldescription>` elements in the rendered DOM.
 * @property {integer} param_title_count - Number of elements carrying a `toolparamtitle` attribute.
 * @property {integer} param_description_count - Number of elements carrying a `toolparamdescription` attribute.
 * @property {string[]} tool_names - Bounded unique list of declared `toolname` attribute values (up to 50 entries, truncated to 80 characters each).
 */

/**
 * Imperative WebMCP script reference metrics.
 *
 * @typedef {Object} WebmcpImperativeData
 * @property {boolean} document_model_context - Whether `document.modelContext` (including optional chaining or `in` checks) appears in page JavaScript.
 * @property {boolean} navigator_model_context - Whether `navigator.modelContext` (including optional chaining or `in` checks) appears in page JavaScript.
 * @property {boolean} window_tool_manager - Whether `window.toolManager` or `globalThis.toolManager` appears in page JavaScript.
 * @property {boolean} register_tool - Whether `.registerTool(` or `.provideContext(` appears in page JavaScript alongside a WebMCP surface reference.
 * @property {boolean} tool_events - Whether `ontoolactivated`, `ontoolcancel`, `toolactivated`, or `toolcancel` event listeners appear in page JavaScript.
 * @property {integer} matching_script_count - Number of JavaScript resources or inline scripts matching at least one WebMCP API pattern.
 */

/**
 * Browser runtime WebMCP API exposure metrics.
 *
 * @typedef {Object} WebmcpRuntimeData
 * @property {boolean} has_document_model_context - Whether `'modelContext' in document` is true in the crawl browser.
 * @property {boolean} has_navigator_model_context - Whether `'modelContext' in navigator` is true in the crawl browser.
 * @property {boolean} has_window_tool_manager - Whether `'toolManager' in window` is true in the crawl browser.
 */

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
 * Checks whether a `$WPT_BODIES` entry is a JavaScript response (avoiding HTML prose false positives).
 *
 * @param {Object} entry - A `$WPT_BODIES` HAR response entry.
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
 * @returns {WebmcpDeclarativeData} Declarative WebMCP counts and bounded tool names.
 */
function collectDeclarative() {
  const forms = Array.from(document.querySelectorAll('form[toolname]'));
  const seenNames = new Set();
  for (const form of forms) {
    const raw = (form.getAttribute('toolname') || '').trim();
    if (raw && seenNames.size < MAX_TOOL_NAMES) {
      seenNames.add(raw.slice(0, MAX_TOOL_NAME_LEN));
    }
  }
  return {
    form_count: forms.length,
    autosubmit_count: document.querySelectorAll('form[toolname][toolautosubmit]').length,
    with_description_count: document.querySelectorAll('form[toolname][tooldescription]').length,
    param_title_count: document.querySelectorAll('[toolparamtitle]').length,
    param_description_count: document.querySelectorAll('[toolparamdescription]').length,
    tool_names: Array.from(seenNames),
  };
}

/**
 * Collects imperative WebMCP API references from `$WPT_BODIES` scripts and executable inline `<script>` tags.
 *
 * @returns {WebmcpImperativeData} Imperative WebMCP reference flags and matching script count.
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

  if (typeof $WPT_BODIES !== 'undefined' && Array.isArray($WPT_BODIES)) {
    for (const entry of $WPT_BODIES) {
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
  const register_tool = hasAnySurface && saw_register_call;

  return {
    document_model_context,
    navigator_model_context,
    window_tool_manager,
    register_tool,
    tool_events,
    matching_script_count,
  };
}

/**
 * Inspects browser runtime WebMCP API presence (such as Chrome Origin Trial enabled pages).
 *
 * @returns {WebmcpRuntimeData} Runtime availability flags.
 */
function collectRuntime() {
  return {
    has_document_model_context: typeof document !== 'undefined' && 'modelContext' in document,
    has_navigator_model_context: typeof navigator !== 'undefined' && 'modelContext' in navigator,
    has_window_tool_manager: typeof window !== 'undefined' && 'toolManager' in window,
  };
}

const declarative = collectDeclarative();
const imperative = collectImperative();
const runtime = collectRuntime();
const detected =
  declarative.form_count > 0 ||
  imperative.document_model_context ||
  imperative.navigator_model_context ||
  imperative.window_tool_manager ||
  imperative.tool_events ||
  runtime.has_document_model_context ||
  runtime.has_navigator_model_context ||
  runtime.has_window_tool_manager;

return JSON.stringify({
  detected,
  declarative,
  imperative,
  runtime,
});
