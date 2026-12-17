//[llms-txt-valid]

const fetchWithTimeout = (url) => {
  var controller = new AbortController();
  setTimeout(() => {controller.abort()}, 5000);
  return fetch(url, {signal: controller.signal});
}

/**
 * Validation result for a site's `/llms.txt` file.
 *
 * @typedef {Object} LlmsTxtValidationMetrics
 * @property {boolean} valid - Whether `/llms.txt` returned a 2xx response with a valid text or markdown Content-Type.
 * @property {string|integer} [message] - Additional failure detail: HTTP status code on non-2xx responses, or the raw Content-Type header on invalid MIME types.
 * @property {string} [error] - Error or warning reason when validation fails, markdown syntax is malformed, or the fetch throws.
 */

return fetchWithTimeout('/llms.txt')
  .then(response => {
    if (!response.ok) return JSON.stringify({valid: false, message: response.status, error: "Non OK status code"});
    const ct = response.headers.get('Content-Type') || '';
    const mimeType = ct.split(/[;,]/)[0].trim().toLowerCase();
    const validMimeTypes = ['text/plain', 'text/markdown', 'text/x-markdown'];
    if (!validMimeTypes.includes(mimeType)) return JSON.stringify({valid: false, message: ct, error: "Invalid content type"});
    return response.text().then(text => {
      const m = s => (text.match(new RegExp(`\\${s}`,'g'))||[]).length;
      if (m('[')!==m(']')||m('(')!==m(')')) return JSON.stringify({valid: true, error: "Invalid markdown: Unmatched braces"});
      if ((text.match(/```/g)||[]).length %2) return JSON.stringify({valid: true, error: "Invalid markdown: Uneven code fences"});
      return JSON.stringify({valid: true});
    });
  })
  .catch(error => {
    return JSON.stringify({valid: false, error: error.message});
  });
