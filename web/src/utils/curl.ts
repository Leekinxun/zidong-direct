import {
  createDefaultAPIRequest,
  type APIKeyValue,
  type APIRequestDef,
  type HTTPMethod,
} from '../api/apiClient';

/**
 * Tokenize a shell command string (handles single/double quotes, backslash escapes, and multiline `\` continuations).
 */
function tokenizeShell(input: string): string[] {
  const normalized = input.replace(/\\\r?\n/g, ' ').trim();
  const tokens: string[] = [];
  let cur = '';
  let quote: '' | "'" | '"' = '';
  let inToken = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    if (quote === "'") {
      if (ch === "'") {
        quote = '';
      } else {
        cur += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < normalized.length) {
        const next = normalized[i + 1];
        if (next === '"' || next === '\\' || next === '$' || next === '`') {
          cur += next;
          i++;
          continue;
        }
      }
      if (ch === '"') {
        quote = '';
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < normalized.length) {
      cur += normalized[i + 1];
      i++;
      inToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(cur);
        cur = '';
        inToken = false;
      }
      continue;
    }
    cur += ch;
    inToken = true;
  }
  if (inToken) {
    tokens.push(cur);
  }
  return tokens;
}

const VALID_METHODS = new Set<HTTPMethod>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

export function parseCurlCommand(raw: string): APIRequestDef {
  const tokens = tokenizeShell(raw);
  if (tokens.length === 0) {
    throw new Error('请输入有效的 cURL 命令');
  }

  let start = 0;
  if (tokens[0].toLowerCase() === 'curl') {
    start = 1;
  }

  let method: HTTPMethod | '' = '';
  let url = '';
  const headers: APIKeyValue[] = [];
  const dataParts: string[] = [];
  const formParts: APIKeyValue[] = [];
  let isUrlEncoded = false;
  let insecureTls = false;
  let followRedirects = true;
  let basicAuth: { username: string; password: string } | null = null;
  let forceGet = false;

  for (let i = start; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === '-X' || tok === '--request') {
      const m = (tokens[++i] || '').toUpperCase() as HTTPMethod;
      if (VALID_METHODS.has(m)) method = m;
    } else if (tok === '-H' || tok === '--header') {
      const h = tokens[++i] || '';
      const idx = h.indexOf(':');
      if (idx > 0) {
        headers.push({
          key: h.slice(0, idx).trim(),
          value: h.slice(idx + 1).trim(),
          enabled: true,
        });
      }
    } else if (
      tok === '-d' ||
      tok === '--data' ||
      tok === '--data-raw' ||
      tok === '--data-binary' ||
      tok === '--data-ascii'
    ) {
      dataParts.push(tokens[++i] || '');
    } else if (tok === '--data-urlencode') {
      dataParts.push(tokens[++i] || '');
      isUrlEncoded = true;
    } else if (tok === '-F' || tok === '--form') {
      const f = tokens[++i] || '';
      const eq = f.indexOf('=');
      if (eq > 0) {
        formParts.push({ key: f.slice(0, eq), value: f.slice(eq + 1), enabled: true });
      }
    } else if (tok === '-u' || tok === '--user') {
      const cred = tokens[++i] || '';
      const colon = cred.indexOf(':');
      if (colon >= 0) {
        basicAuth = { username: cred.slice(0, colon), password: cred.slice(colon + 1) };
      } else {
        basicAuth = { username: cred, password: '' };
      }
    } else if (tok === '-A' || tok === '--user-agent') {
      headers.push({ key: 'User-Agent', value: tokens[++i] || '', enabled: true });
    } else if (tok === '-b' || tok === '--cookie') {
      headers.push({ key: 'Cookie', value: tokens[++i] || '', enabled: true });
    } else if (tok === '-k' || tok === '--insecure') {
      insecureTls = true;
    } else if (tok === '-L' || tok === '--location') {
      followRedirects = true;
    } else if (tok === '-G' || tok === '--get') {
      forceGet = true;
    } else if (tok === '--url') {
      url = tokens[++i] || '';
    } else if (tok === '-I' || tok === '--head') {
      method = 'HEAD';
    } else if (tok.startsWith('-')) {
      // Skip common value flags we don't map
      if (['-o', '--output', '-m', '--max-time', '--connect-timeout', '-e', '--referer', '-x', '--proxy'].includes(tok)) {
        i++;
      }
    } else if (!url) {
      url = tok;
    }
  }

  if (!url) {
    throw new Error('未能从 cURL 命令中识别出目标 URL');
  }

  // Extract query params from URL
  const params: APIKeyValue[] = [];
  let cleanUrl = url;
  const qIdx = url.indexOf('?');
  if (qIdx >= 0) {
    cleanUrl = url.slice(0, qIdx);
    const qs = url.slice(qIdx + 1);
    const sp = new URLSearchParams(qs);
    sp.forEach((v, k) => {
      params.push({ key: k, value: v, enabled: true });
    });
  }

  // Extract Bearer/Basic from Authorization header if present
  const auth = createDefaultAPIRequest().auth;
  if (basicAuth) {
    auth.type = 'basic';
    auth.username = basicAuth.username;
    auth.password = basicAuth.password;
  } else {
    const authHeaderIdx = headers.findIndex((h) => h.key.toLowerCase() === 'authorization');
    if (authHeaderIdx >= 0) {
      const val = headers[authHeaderIdx].value;
      if (/^bearer\s+/i.test(val)) {
        auth.type = 'bearer';
        auth.token = val.replace(/^bearer\s+/i, '').trim();
        headers.splice(authHeaderIdx, 1);
      }
    }
  }

  const ctHeader = headers.find((h) => h.key.toLowerCase() === 'content-type')?.value.toLowerCase() || '';
  const body = createDefaultAPIRequest().body;

  if (formParts.length > 0) {
    body.mode = 'formdata';
    body.formItems = formParts;
    if (!method) method = 'POST';
  } else if (dataParts.length > 0) {
    const joined = dataParts.join('&');
    if (forceGet) {
      const sp = new URLSearchParams(joined);
      sp.forEach((v, k) => params.push({ key: k, value: v, enabled: true }));
      if (!method) method = 'GET';
    } else {
      if (!method) method = 'POST';
      if (isUrlEncoded || ctHeader.includes('application/x-www-form-urlencoded')) {
        body.mode = 'urlencoded';
        const sp = new URLSearchParams(joined);
        body.formItems = [];
        sp.forEach((v, k) => body.formItems!.push({ key: k, value: v, enabled: true }));
      } else if (ctHeader.includes('json') || looksLikeJSON(joined)) {
        body.mode = 'json';
        body.rawType = 'json';
        try {
          body.raw = JSON.stringify(JSON.parse(joined), null, 2);
        } catch {
          body.raw = joined;
        }
      } else {
        body.mode = 'raw';
        body.rawType = ctHeader.includes('xml') ? 'xml' : ctHeader.includes('html') ? 'html' : 'text';
        body.raw = joined;
      }
    }
  }

  if (!method) {
    method = 'GET';
  }

  // Derive a readable name from URL path
  let reqName = 'cURL 请求';
  try {
    const u = new URL(cleanUrl.includes('://') ? cleanUrl : `http://${cleanUrl}`);
    const segs = u.pathname.split('/').filter(Boolean);
    reqName = segs.length > 0 ? `${method} /${segs.slice(-2).join('/')}` : `${method} ${u.host}`;
  } catch {
    reqName = `${method} ${cleanUrl.slice(0, 32)}`;
  }

  return createDefaultAPIRequest({
    name: reqName,
    method,
    url: cleanUrl,
    params,
    headers,
    auth,
    body,
    settings: {
      timeoutSec: 30,
      insecureTls,
      followRedirects,
      sshHostId: '',
    },
  });
}

function looksLikeJSON(str: string): boolean {
  const s = str.trim();
  return (s.startsWith('{') && s.endsWith('}')) || (s.startsWith('[') && s.endsWith(']'));
}

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function applyVars(str: string, vars?: Record<string, string>): string {
  if (!vars || !str.includes('{{')) return str;
  return str.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m));
}

export function generateCurlCommand(req: APIRequestDef, vars?: Record<string, string>): string {
  const method = (req.method || 'GET').toUpperCase();
  let url = applyVars(req.url || '', vars).trim();
  const enabledParams = (req.params || []).filter((p) => p.enabled && p.key.trim());
  const queryParts: string[] = [];
  for (const p of enabledParams) {
    queryParts.push(
      `${encodeURIComponent(applyVars(p.key.trim(), vars))}=${encodeURIComponent(applyVars(p.value, vars))}`,
    );
  }
  if (req.auth?.type === 'apikey' && req.auth.apiKeyIn === 'query' && req.auth.apiKeyName) {
    queryParts.push(
      `${encodeURIComponent(applyVars(req.auth.apiKeyName, vars))}=${encodeURIComponent(applyVars(req.auth.apiKeyValue || '', vars))}`,
    );
  }
  if (queryParts.length > 0) {
    url += (url.includes('?') ? '&' : '?') + queryParts.join('&');
  }

  const lines: string[] = [`curl -X ${method} ${shellQuote(url || 'http://localhost')}`];
  if (req.settings?.insecureTls) {
    lines[0] += ' -k';
  }
  if (req.settings?.followRedirects) {
    lines[0] += ' -L';
  }

  let hasContentType = false;
  let hasAuthHeader = false;
  for (const h of req.headers || []) {
    if (!h.enabled || !h.key.trim()) continue;
    const k = applyVars(h.key.trim(), vars);
    const v = applyVars(h.value, vars);
    if (k.toLowerCase() === 'content-type') hasContentType = true;
    if (k.toLowerCase() === 'authorization') hasAuthHeader = true;
    lines.push(`  -H ${shellQuote(`${k}: ${v}`)}`);
  }

  if (req.auth?.type === 'bearer' && req.auth.token && !hasAuthHeader) {
    lines.push(`  -H ${shellQuote(`Authorization: Bearer ${applyVars(req.auth.token, vars)}`)}`);
  } else if (req.auth?.type === 'basic' && (req.auth.username || req.auth.password) && !hasAuthHeader) {
    lines.push(
      `  -u ${shellQuote(`${applyVars(req.auth.username || '', vars)}:${applyVars(req.auth.password || '', vars)}`)}`,
    );
  } else if (req.auth?.type === 'apikey' && req.auth.apiKeyIn !== 'query' && req.auth.apiKeyName) {
    lines.push(
      `  -H ${shellQuote(`${applyVars(req.auth.apiKeyName, vars)}: ${applyVars(req.auth.apiKeyValue || '', vars)}`)}`,
    );
  }

  const mode = req.body?.mode || 'none';
  if (mode === 'json' || mode === 'raw') {
    if (mode === 'json' && !hasContentType) {
      lines.push(`  -H 'Content-Type: application/json'`);
    }
    const raw = applyVars(req.body.raw || '', vars);
    if (raw) {
      lines.push(`  --data-raw ${shellQuote(raw)}`);
    }
  } else if (mode === 'urlencoded') {
    if (!hasContentType) {
      lines.push(`  -H 'Content-Type: application/x-www-form-urlencoded'`);
    }
    for (const item of req.body.formItems || []) {
      if (!item.enabled || !item.key.trim()) continue;
      lines.push(
        `  --data-urlencode ${shellQuote(`${applyVars(item.key.trim(), vars)}=${applyVars(item.value, vars)}`)}`,
      );
    }
  } else if (mode === 'formdata') {
    for (const item of req.body.formItems || []) {
      if (!item.enabled || !item.key.trim()) continue;
      lines.push(`  -F ${shellQuote(`${applyVars(item.key.trim(), vars)}=${applyVars(item.value, vars)}`)}`);
    }
  }

  return lines.join(' \\\n');
}
