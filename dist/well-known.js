//[well-known]
// Uncomment the previous line for testing on webpagetest.org

// README! Instructions for adding a new custom metric for the Web Almanac.
//
// 1. Refer for instructions for adding a custom metric in almanac.js.
// 2. This file has a special case where a custom metric uses 'fetch' and in that case we need to return a promise that resolves to JSON
// 3. Test your change by following the instructions at https://github.com/HTTPArchive/almanac.httparchive.org/issues/33#issuecomment-502288773.
// 4. Submit a PR to update this file.

function fetchWithTimeout(url) {
  var controller = new AbortController();
  setTimeout(() => { controller.abort() }, 5000);
  return fetch(url, { signal: controller.signal });
}

function parseResponse(url, parser) {
  return fetchWithTimeout(url)
    .then(request => {
      let resultObj = {};
      if (!request.redirected && request.status === 200) {
        resultObj['found'] = true;
        if (parser) {
          let promise = parser(request);
          if (promise) {
            return promise
              .then(data => {
                resultObj['data'] = data;
                return [url, resultObj];
              })
              .catch(error => {
                return [url, { 'error': error.message }];
              });
          } else {
            resultObj['error'] = 'parser did not return a promise';
            return [url, resultObj];
          }
        } else {
          return [url, resultObj];
        }
      } else {
        resultObj['found'] = false;
        return [url, resultObj];
      }
    })
    .catch(error => {
      return [url, { 'error': error.message }];
    });
}

// Summarises the `entries` array of an Agentic Resource Discovery (ARD) manifest.
// Shared by the /.well-known/ai-catalog.json and /.well-known/ard.json entries below.
function summarizeArdEntries(data) {
  const summary = {
    entries_count: 0,
    entry_types: []
  };
  if (data && Array.isArray(data.entries)) {
    summary.entries_count = data.entries.length;
    summary.entry_types = [...new Set(data.entries
      .map(e => e && typeof e.type === 'string' ? e.type : null)
      .filter(Boolean))].slice(0, 20);
  }
  return summary;
}

// JWK members that only appear in private keys (RFC 7518 §6.2.2, §6.3.2, §6.4; RFC 8037 §2).
const PRIVATE_JWK_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'];

// Well-known alg/crv pairs (RFC 7518 §3.4, RFC 8037 §3.1).
const ALG_FOR_CRV = { 'P-256': 'ES256', 'P-384': 'ES384', 'P-521': 'ES512', 'Ed25519': 'EdDSA' };

function base64url(bytes) {
  let binary = '';
  bytes.forEach(b => { binary += String.fromCharCode(b); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// JWK SHA-256 Thumbprint (RFC 7638 §3.2; RFC 8037 Appendix A.3 for OKP).
// Resolves to null when the key type is unknown, members are missing,
// or WebCrypto is unavailable (for example on plain-HTTP pages).
function jwkThumbprint(key) {
  let members = null;
  if (key.kty === 'OKP') {
    members = { crv: key.crv, kty: key.kty, x: key.x };
  } else if (key.kty === 'EC') {
    members = { crv: key.crv, kty: key.kty, x: key.x, y: key.y };
  } else if (key.kty === 'RSA') {
    members = { e: key.e, kty: key.kty, n: key.n };
  }
  if (!members || Object.values(members).some(v => typeof v !== 'string')) {
    return Promise.resolve(null);
  }
  if (!(globalThis.crypto && globalThis.crypto.subtle)) {
    return Promise.resolve(null);
  }
  // Members above are already in lexicographic order, as RFC 7638 requires.
  return globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(members)))
    .then(buf => base64url(new Uint8Array(buf)))
    .catch(() => null);
}

// Summarises a JWK array: types, curves and algorithms, plus hygiene checks
// shared by the Web Bot Auth key directory and UCP profile keys.
function summarizeJwks(keys) {
  const valid = Array.isArray(keys) ? keys.filter(k => k && typeof k === 'object') : [];
  const now = Math.floor(Date.now() / 1000);
  const summary = {
    keys_count: Array.isArray(keys) ? keys.length : 0,
    key_types: [...new Set(valid.map(k => typeof k.kty === 'string' ? k.kty : null).filter(Boolean))].slice(0, 20),
    curves: [...new Set(valid.map(k => typeof k.crv === 'string' ? k.crv : null).filter(Boolean))].slice(0, 20),
    algorithms: [...new Set(valid.map(k => typeof k.alg === 'string' ? k.alg : null).filter(Boolean))].slice(0, 20),
    // Keys that expose private key material. Any value above 0 is a key leak.
    private_material_count: valid.filter(k => PRIVATE_JWK_MEMBERS.some(m => m in k)).length,
    // Keys whose alg contradicts their curve, e.g. ES256 on Ed25519.
    alg_crv_mismatch_count: valid.filter(k => typeof k.alg === 'string' && ALG_FOR_CRV[k.crv] && ALG_FOR_CRV[k.crv] !== k.alg).length,
    expired_count: valid.filter(k => typeof k.exp === 'number' && k.exp < now).length,
    not_yet_valid_count: valid.filter(k => typeof k.nbf === 'number' && k.nbf > now).length,
    kid_count: valid.filter(k => typeof k.kid === 'string').length,
    kid_thumbprint_checked: 0,
    kid_thumbprint_match_count: 0
  };
  const withKid = valid.filter(k => typeof k.kid === 'string').slice(0, 20);
  return Promise.all(withKid.map(k => jwkThumbprint(k).then(tp => ({ kid: k.kid, tp }))))
    .then(results => {
      results.forEach(r => {
        if (r.tp !== null) {
          summary.kid_thumbprint_checked++;
          if (r.tp === r.kid) {
            summary.kid_thumbprint_match_count++;
          }
        }
      });
      return summary;
    });
}

// Seconds from a Cache-Control max-age directive, or null.
function maxAge(cacheControl) {
  const match = /(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/i.exec(cacheControl || '');
  return match ? parseInt(match[1], 10) : null;
}

function parseResponseWithRedirects(url, parser) {
  return fetchWithTimeout(url)
    .then(request => {
      let resultObj = {
        found: request.status === 200
      };

      if (parser) {
        let promise = parser(request);
        if (promise) {
          return promise
            .then(data => {
              resultObj['data'] = data;
              return [url, resultObj];
            })
            .catch(error => {
              return [url, { 'error': error.message }];
            });
        } else {
          resultObj['error'] = 'parser did not return a promise';
          return [url, resultObj];
        }
      } else {
        return [url, resultObj];
      }
    })
    .catch(error => {
      return [url, { 'error': error.message }];
    });
}

return Promise.all([
  // ecommerce
  parseResponse('/.well-known/assetlinks.json', r => {
    return r.json().then(data => {
      let hasDeepLinking = false;
      let hasCredentialSharing = false;
      data.forEach(statement => {
        if (statement.relation.includes('delegate_permission/common.handle_all_urls')) {
          hasDeepLinking = true;
        }
        if (statement.relation.includes('delegate_permission/common.get_login_creds')) {
          hasCredentialSharing = true;
        }
      });
      return {
        deep_linking: hasDeepLinking,
        credential_sharing: hasCredentialSharing
      };
    });
  }),
  // Apple App Site Association
  parseResponse('/.well-known/apple-app-site-association', r => {
    return r.json().then(data => {
      let hasAppLinks = false;
      let hasWebCredentials = false;
      if (data.applinks) {
        hasAppLinks = true;
      }
      if (data.webcredentials) {
        hasWebCredentials = true;
      }
      return {
        app_links: hasAppLinks,
        web_credentials: hasWebCredentials
      };
    });
  }),
  // Privacy Sandbox
  parseResponse('/.well-known/related-website-set.json', r => {
    return r.text().then(text => {
      let result = {
        primary: null,
        associatedSites: null
      };
      try {
        let data = JSON.parse(text);
        result.primary = data.primary || null;
        result.associatedSites = data.associatedSites || null;
      } catch (e) {
        // Failed to parse JSON, result will contain default values.
      }
      return result;
    });
  }),
  parseResponse('/.well-known/privacy-sandbox-attestations.json'), //Attestation File
  // privacy
  parseResponse('/.well-known/gpc.json', r => {
    return r.text().then(text => {
      let data = {
        'gpc': null
      };
      let gpc_data = JSON.parse(text);
      if (typeof gpc_data.gpc == 'boolean') {
        data.gpc = gpc_data.gpc;
      }
      return data;
    });
  }),
  // FedCM
  parseResponse('/.well-known/web-identity', r => {
    return r.text().then(text => {
      let result = {
        provider_urls: [],
        accounts_endpoint: null,
        login_url: null
      };
      try {
        let data = JSON.parse(text);
        result.provider_urls = Array.isArray(data.provider_urls) && data.provider_urls.length > 0 ? data.provider_urls : [];
        result.accounts_endpoint = data.accounts_endpoint || null;
        result.login_url = data.login_url || null;
      } catch (e) {
        // Failed to parse JSON
      }
      return result;
    });
  }),
  // Passkey
  parseResponse('/.well-known/passkey-endpoints', r => {
    return r.text().then(text => {
      let result = {
        enroll: null,
        manage: null
      };
      try {
        let data = JSON.parse(text);
        result.enroll = data.enroll || null;
        result.manage = data.manage || null;
      } catch (e) {
        // Failed to parse JSON
      }
      return result;
    });
  }),
  // Related Origin Requests
  parseResponse('/.well-known/webauthn', r => {
    return r.text().then(text => {
      let result = {
        origins: []
      };
      try {
        let data = JSON.parse(text);
        result.origins = Array.isArray(data.origins) && data.origins.length > 0 ? data.origins : [];
      } catch (e) {
        // Failed to parse JSON
      }
      return result;
    });
  }),
  // UCP - https://ucp.dev/schemas/profile.json
  // Since UCP #566 (July 2026) signing keys are published in the top-level `keys`
  // JWK Set. `signing_keys` is the earlier field name and is kept for comparison.
  parseResponse('/.well-known/ucp', r => {
    return r.text().then(text => {
      let result = {
        has_ucp: false,
        version: null,
        version_is_date: false,
        supported_versions: [],
        content_type: r.headers.get('content-type'),
        has_payment_handlers: false,
        payment_handlers: [],
        services: [],
        transports: [],
        capabilities: [],
        signing_keys_count: 0,
        keys_count: 0,
        keys: null
      };
      let keys = null;
      try {
        const data = JSON.parse(text);
        if (data.ucp) {
          result.has_ucp = true;
          result.version = data.ucp.version || null;
          result.version_is_date = typeof result.version === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(result.version);

          const supportedVersions = data.ucp.supported_versions;
          if (supportedVersions && typeof supportedVersions === 'object' && !Array.isArray(supportedVersions)) {
            result.supported_versions = Object.keys(supportedVersions).slice(0, 20);
          }
          if (data.ucp.payment_handlers && Object.keys(data.ucp.payment_handlers).length > 0) {
            result.has_payment_handlers = true;
            if (!Array.isArray(data.ucp.payment_handlers)) {
              result.payment_handlers = Object.keys(data.ucp.payment_handlers).slice(0, 20);
            }
          }
          const services = data.ucp.services;
          if (services && typeof services === 'object' && !Array.isArray(services)) {
            result.services = Object.keys(services).slice(0, 20);
            result.transports = [...new Set(Object.values(services)
              .flatMap(bindings => Array.isArray(bindings) ? bindings : [])
              .map(b => b && typeof b.transport === 'string' ? b.transport : null)
              .filter(Boolean))].slice(0, 10);
          }
          const capabilities = data.ucp.capabilities;
          if (capabilities && typeof capabilities === 'object') {
            result.capabilities = (Array.isArray(capabilities)
              ? capabilities.map(c => c && typeof c.name === 'string' ? c.name : null).filter(Boolean)
              : Object.keys(capabilities)).slice(0, 100);
          }
        }
        if (Array.isArray(data?.payment?.handlers) && data.payment.handlers.length > 0) {
          result.has_payment_handlers = true;
        }
        if (Array.isArray(data.signing_keys)) {
          result.signing_keys_count = data.signing_keys.length;
        }
        if (Array.isArray(data.keys)) {
          result.keys_count = data.keys.length;
          keys = data.keys;
        }
      } catch (e) {
        // Failed to parse JSON
      }
      if (!keys) {
        return result;
      }
      return summarizeJwks(keys).then(summary => {
        delete summary.keys_count;
        result.keys = summary;
        return result;
      });
    });
  }),
  // Email Verification Protocol (EVP) - https://github.com/WICG/email-verification
  parseResponse('/.well-known/email-verification', r => {
    return r.text().then(text => {
      let result = {
        issuance_endpoint: null,
        signing_alg_values_supported: []
      };
      try {
        const data = JSON.parse(text);
        result.issuance_endpoint = data.issuance_endpoint || null;
        result.signing_alg_values_supported = Array.isArray(data.signing_alg_values_supported) ? data.signing_alg_values_supported : [];
      } catch (e) {
        // Failed to parse JSON
      }
      return result;
    });
  }),
  // HTTP Message Signatures Directory - https://datatracker.ietf.org/doc/html/draft-ietf-webbotauth-httpsig-protocol
  // Media type and kid rules: §5.5 and §5.5.1. Directory response signature: Appendix B.1.
  parseResponse('/.well-known/http-message-signatures-directory', r => {
    const contentType = r.headers.get('content-type');
    const signatureInput = r.headers.get('signature-input') || '';
    const response = {
      content_type: contentType,
      media_type_ok: /^application\/http-message-signatures-directory\+json\s*(;|$)/i.test(contentType || ''),
      cache_max_age: maxAge(r.headers.get('cache-control')),
      has_signature: r.headers.has('signature'),
      has_signature_input: r.headers.has('signature-input'),
      directory_tag: /;\s*tag\s*=\s*"http-message-signatures-directory"/i.test(signatureInput),
      has_content_digest: r.headers.has('content-digest')
    };
    return r.text().then(text => {
      let result = {
        keys_count: 0,
        key_types: [],
        curves: [],
        algorithms: []
      };
      let keys = null;
      try {
        const data = JSON.parse(text);
        if (Array.isArray(data.keys)) {
          keys = data.keys;
        }
      } catch (e) {
        // Failed to parse JSON
      }
      if (!keys) {
        return Object.assign(result, response);
      }
      return summarizeJwks(keys).then(summary => Object.assign(result, summary, response));
    });
  }),
  // Well Known DID Configuration - https://identity.foundation/well-known-did-configuration/resources/did-configuration/
  parseResponse('/.well-known/did-configuration.json', r => {
    return r.text().then(text => {
      let result = {
        has_context: false,
        linked_dids_count: 0,
        proof_formats: [],
        did_methods: []
      };
      try {
        const data = JSON.parse(text);
        result.has_context = Boolean(data['@context']);
        if (Array.isArray(data.linked_dids)) {
          result.linked_dids_count = data.linked_dids.length;
          result.proof_formats = [...new Set(data.linked_dids
            .map(entry => {
              if (typeof entry === 'string') {
                return 'jwt';
              }
              if (entry && typeof entry === 'object') {
                return 'ldp';
              }
              return null;
            })
            .filter(Boolean))].slice(0, 20);
          result.did_methods = [...new Set(data.linked_dids
            .map(entry => {
              const did = entry && typeof entry === 'object'
                ? (entry.issuer || entry.credentialSubject?.id)
                : null;
              if (typeof did === 'string' && did.startsWith('did:')) {
                const parts = did.split(':');
                return parts.length >= 2 ? 'did:' + parts[1] : null;
              }
              return null;
            })
            .filter(Boolean))].slice(0, 20);
        }
      } catch (e) {
        // Failed to parse JSON
      }
      return result;
    });
  }),
  // OAuth 2.0 Authorization Server Metadata - https://datatracker.ietf.org/doc/html/rfc8414
  parseResponse('/.well-known/oauth-authorization-server', r => {
    return r.text().then(text => {
      let result = {
        issuer: null,
        authorization_endpoint: null,
        token_endpoint: null,
        jwks_uri: null,
        registration_endpoint: null,
        response_types_supported: [],
        grant_types_supported: [],
        code_challenge_methods_supported: [],
        scopes_count: 0
      };
      try {
        const data = JSON.parse(text);
        result.issuer = data.issuer || null;
        result.authorization_endpoint = data.authorization_endpoint || null;
        result.token_endpoint = data.token_endpoint || null;
        result.jwks_uri = data.jwks_uri || null;
        result.registration_endpoint = data.registration_endpoint || null;
        result.response_types_supported = Array.isArray(data.response_types_supported) ? data.response_types_supported.slice(0, 20) : [];
        result.grant_types_supported = Array.isArray(data.grant_types_supported) ? data.grant_types_supported.slice(0, 20) : [];
        result.code_challenge_methods_supported = Array.isArray(data.code_challenge_methods_supported) ? data.code_challenge_methods_supported.slice(0, 20) : [];
        if (Array.isArray(data.scopes_supported)) {
          result.scopes_count = data.scopes_supported.length;
        }
      } catch (e) {
        // Failed to parse JSON
      }
      return result;
    });
  }),
  // Personal Agent Protocol (Poppy) - https://personalagentprotocol.org/docs/spec
  parseResponse('/.well-known/poppy.json', r => {
    return r.text().then(text => {
      let result = {
        protocol_version: null,
        has_organization: false,
        has_auth: false,
        auth_methods: [],
        has_agent: false,
        apis_count: 0,
        api_types: [],
        has_web: false,
        has_browser_session_endpoint: false
      };
      try {
        const data = JSON.parse(text);
        result.protocol_version = typeof data.protocol_version === 'string' ? data.protocol_version : null;
        result.has_organization = Boolean(data.organization && typeof data.organization === 'object' && !Array.isArray(data.organization));
        if (data.auth && typeof data.auth === 'object' && !Array.isArray(data.auth)) {
          result.has_auth = true;
          result.auth_methods = ['direct', 'device', 'mediated'].filter(m => Boolean(data.auth[m] && typeof data.auth[m] === 'object'));
        }
        result.has_agent = Array.isArray(data?.agent?.protocols) && data.agent.protocols.length > 0;
        if (Array.isArray(data.apis)) {
          result.apis_count = data.apis.length;
          result.api_types = [...new Set(data.apis
            .map(a => a && typeof a.type === 'string' ? a.type : null)
            .filter(Boolean))].slice(0, 20);
        }
        if (data.web && typeof data.web === 'object' && !Array.isArray(data.web)) {
          result.has_web = true;
          result.has_browser_session_endpoint = typeof data.web.browser_session_endpoint === 'string' && data.web.browser_session_endpoint.length > 0;
        }
      } catch (e) {
        // Failed to parse JSON
      }
      return result;
    });
  }),
  parseResponse('/robots.txt', r => {
    return r.text().then(text => {
      let data = { 'matched_disallows': {} };
      let keywords = [
        'login',
        'log-in',
        'signin',
        'sign-in',
        'admin',
        'auth',
        'sso',
        'account'
      ]
      let currUserAgent = null;
      for (let line of text.split('\n')) {
        if (line.toLowerCase().startsWith('user-agent: ')) {
          currUserAgent = line.substring(12);
        } else if (line.toLowerCase().startsWith('disallow: ')) {
          let path = line.substring(10);
          if (keywords.some(s => path.includes(s))) {
            if (data['matched_disallows'][currUserAgent] === undefined) {
              data['matched_disallows'][currUserAgent] = [];
            }
            data['matched_disallows'][currUserAgent].push(path);
          }
        }
      }
      return data;
    });
  }),
  // Agentic Resource Discovery (ARD) - checked by Lighthouse's agentic-browsing category.
  // Resolution follows Lighthouse's ARD gatherer (core/gather/gatherers/agentic/ard.js):
  // <link rel="ai-catalog"> in the document wins, otherwise /.well-known/ai-catalog.json.
  // Keyed by the well-known path either way; `catalog_url` is added only when the
  // link points somewhere other than the default location.
  (() => {
    const wellKnownUrl = '/.well-known/ai-catalog.json';
    let catalogUrl = null;
    try {
      const link = document.querySelector('link[rel~="ai-catalog" i]');
      if (link && link.href) {
        const target = new URL(link.href, location.href);
        if (target.origin !== location.origin || target.pathname !== wellKnownUrl) {
          catalogUrl = target.href;
        }
      }
    } catch (e) {
      // No usable link, fall back to the well-known path.
    }
    return parseResponse(catalogUrl || wellKnownUrl, r => {
      return r.text().then(text => {
        let result = {
          spec_version: null,
          has_host: false,
          entries_count: 0,
          entry_types: []
        };
        try {
          const data = JSON.parse(text);
          result.spec_version = typeof data.specVersion === 'string' ? data.specVersion : null;
          result.has_host = !!(data.host && typeof data.host === 'object');
          Object.assign(result, summarizeArdEntries(data));
        } catch (e) {
          // Failed to parse JSON, result will contain default values.
        }
        return result;
      });
    }).then(([, resultObj]) => {
      if (catalogUrl) {
        resultObj.catalog_url = catalogUrl;
      }
      return [wellKnownUrl, resultObj];
    });
  })(),
  // ARD v0.91 canonical path (ards-project/ard-spec, spec/ard.md section 5.1): consumers
  // MUST fetch /.well-known/ard.json and MUST honour rel="ard"; ai-catalog.json above is
  // the predecessor. The v0.91 manifest only requires `entries`, so only those are recorded.
  (() => {
    const wellKnownUrl = '/.well-known/ard.json';
    let catalogUrl = null;
    try {
      const link = document.querySelector('link[rel~="ard" i]');
      if (link && link.href) {
        const target = new URL(link.href, location.href);
        if (target.origin !== location.origin || target.pathname !== wellKnownUrl) {
          catalogUrl = target.href;
        }
      }
    } catch (e) {
      // No usable link, fall back to the well-known path.
    }
    return parseResponse(catalogUrl || wellKnownUrl, r => {
      return r.text().then(text => {
        let result = summarizeArdEntries(null);
        try {
          result = summarizeArdEntries(JSON.parse(text));
        } catch (e) {
          // Failed to parse JSON, result will contain default values.
        }
        return result;
      });
    }).then(([, resultObj]) => {
      if (catalogUrl) {
        resultObj.catalog_url = catalogUrl;
      }
      return [wellKnownUrl, resultObj];
    });
  })(),
  parseResponseWithRedirects('/.well-known/security.txt', r => {
    let data = {
      status: r.status,
      redirected: r.redirected,
      url: r.url,
      content_type: r.headers.get("content-type")
    };

    return r.text().then(text => {
      // Abort if final status is not okay (e.g., 404 or 500)
      if (!r.ok) {
        return data;
      }
      data['signed'] = false;
      if (text.startsWith('-----BEGIN PGP SIGNED MESSAGE-----')) {
        data['signed'] = true;
      }
      data['contact'] = [];
      data['expires'] = [];
      data['encryption'] = [];
      data['acknowledgments'] = [];
      data['preferred_languages'] = [];
      data['canonical'] = [];
      data['policy'] = [];
      data['hiring'] = [];
      data['csaf'] = [];
      data['other'] = []; // [(name, value)]
      for (let line of text.split('\n')) {
        if (line.startsWith('Contact: ')) {
          data['contact'].push(line.substring(9).trim());
        } else if (line.startsWith('Expires: ')) {
          data['expires'].push(line.substring(9).trim());
        } else if (line.startsWith('Encryption: ')) {
          data['encryption'].push(line.substring(12).trim());
        } else if (line.startsWith('Acknowledgments: ')) {
          data['acknowledgments'].push(line.substring(17).trim());
        } else if (line.startsWith('Preferred-Languages: ')) {
          data['preferred_languages'].push(line.substring(21).trim());
        } else if (line.startsWith('Canonical: ')) {
          data['canonical'].push(line.substring(11).trim());
        } else if (line.startsWith('Policy: ')) {
          data['policy'].push(line.substring(8).trim());
        } else if (line.startsWith('Hiring: ')) {
          data['hiring'].push(line.substring(8).trim());
        } else if (line.startsWith('CSAF: ')) {
          data['csaf'].push(line.substring(6).trim());
        } else {
          if (!line.startsWith('#')) {
            let [name, value] = line.split(': ');
            if (name && value) {
              data['other'].push([name.trim(), value.trim()]);
            }
          }
        }
      }
      // Required fields exist
      data['all_required_exist'] = (data['contact'].length && data['expires'].length) > 0;
      // Fields that are only allowed once do not occur twice
      data['only_one_requirement_broken'] = false;
      for (let field of ['expires', 'preferred_languages']) {
        if (data[field].length > 1) {
          data['only_one_requirement_broken'] = true;
        }
      }
      // Valid: Required fields exist and only one requirement is not broken. Does not check value content at the moment (e.g., if expires is a valid ISO 8601 date).
      data['valid'] = data['all_required_exist'] && (!data['only_one_requirement_broken'])
      // Delete empty fields for storage optimization
      for (let key in data) {
        if (Array.isArray(data[key]) && data[key].length === 0) {
          delete data[key];
        }
      }
      return data;
    });
  }),
  parseResponseWithRedirects('/.well-known/change-password', r => {
    return Promise.resolve({
      status: r.status,
      redirected: r.redirected,
      url: r.url
    });
  }),
  // NodeInfo - https://nodeinfo.diaspora.software/
  parseResponse('/.well-known/nodeinfo'),
  // WebFinger - RFC 7033 requires the `resource` query parameter, so a compliant
  // server answers 400 to the bare path. A 400 therefore means the endpoint
  // exists; treat 200 and 400 as "found".
  fetchWithTimeout('/.well-known/webfinger')
    .then(request => {
      const found = !request.redirected && (request.status === 200 || request.status === 400);
      return ['/.well-known/webfinger', {
        found: found,
        data: { status: request.status }
      }];
    })
    .catch(error => {
      return ['/.well-known/webfinger', { error: error.message }];
    }),
  // OAuth 2.0 Protected Resource Metadata - RFC 9728
  parseResponseWithRedirects('/.well-known/oauth-protected-resource'),
  // OpenID Provider Metadata - OpenID Connect Discovery 1.0
  parseResponseWithRedirects('/.well-known/openid-configuration'),
  // Traffic Advice - https://github.com/WICG/traffic-advice
  parseResponse('/.well-known/traffic-advice'),
  // A2A Agent Card (required + strongly recommended fields)
  parseResponse('/.well-known/agent-card.json', r => {
    return r.text().then(text => {
      let result = {
        url: null,
        preferredTransport: null,
        protocolVersion: null,
        name: null,
        description: null
      };
      try {
        let data = JSON.parse(text);
        result.url = data.url || null;
        result.preferredTransport = data.preferredTransport || null;
        result.protocolVersion = data.protocolVersion || null;
        result.name = data.name || null;
        result.description = data.description || null;
      } catch (e) {
        // Failed to parse JSON
      }
      return result;
    });
  }),
  parseResponseWithRedirects('/.well-known/resource-that-should-not-exist-whose-status-code-should-not-be-200/', r => {
    return Promise.resolve({
      status: r.status,
      redirected: r.redirected,
      url: r.url
    });
  })
]).then((all_data) => {
  return JSON.stringify(Object.fromEntries(all_data));
}).catch(error => {
  return JSON.stringify({ message: error.message, error: error });
});
