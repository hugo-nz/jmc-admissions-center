/**
 * JMC Admissions Center – advisor names for an application
 * Endpoint: POST /hs/serverless/admissions/advisors   (developer-project app function, platform 2026.09+)
 * Auth:     the "JMC Admissions Center" service key (project secret JMC_ADMISSIONS_SERVICE_KEY);
 *           name lookups also try the project's built-in token, so the key
 *           doesn't need the owners scope.
 *
 * Request (JSON): { dealId }
 * Response:       { ok: true, advisors: { <property>: ["First Last", ...], ... } }
 *
 * Only the logged-in applicant's own application can be read, and only the advisor
 * properties listed in CONFIG.advisorProps are returned – as names, never IDs or emails.
 */

const API = 'https://api.hubapi.com';

const CONFIG = {
  pipelineIds: ['default'],
  advisorProps: ['hubspot_owner_id', 'application_collaborator', 'hs_all_collaborator_owner_ids'],
  allowedOrigins: ['https://portal.jmc.edu.au', 'https://442067103.hs-sites-ap1.com']
};

const json = (statusCode, body) => ({
  statusCode,
  body,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
});

function header(context, name) {
  const h = context.headers || {};
  const key = Object.keys(h).find((k) => k.toLowerCase() === name);
  if (!key) return '';
  const v = h[key];
  return String(Array.isArray(v) ? v[0] : v || '').trim();
}

async function hs(token, path, body) {
  const opts = { headers: { Authorization: `Bearer ${token}` } };
  if (body) {
    opts.method = 'POST';
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(API + path, opts);
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error(`HubSpot API ${res.status} on ${path}`);
    err.status = res.status;
    err.detail = data;
    throw err;
  }
  return data;
}

const splitIds = (v) => String(v || '').split(';').map((s) => s.trim()).filter((s) => /^\d+$/.test(s));

const fullName = (o) => [o.firstName || o.firstname, o.lastName || o.lastname].filter(Boolean).join(' ').trim();

const userName = (p) => {
  const n = [p.hs_given_name, p.hs_family_name].filter(Boolean).join(' ').trim();
  if (n) return n;
  const c = String(p.hs_searchable_calculated_name || '').trim();
  return c && !c.includes('@') ? c : ''; // never return an email address
};

const USER_PROPS = ['hs_given_name', 'hs_family_name', 'hs_searchable_calculated_name'];

// Owner/user ID -> display name. Tries each credential in turn (service key first,
// then the app's own token) and several lookups, because the advisor properties
// store owner IDs and different scopes unlock different APIs:
//   - Owners API (crm.objects.owners.read)
//   - Users object search by owner ID, then by record ID (crm.objects.users.read)
async function lookupName(tokens, id, cache) {
  if (cache.has(id)) return cache.get(id);
  const attempts = [
    async (t) => fullName(await hs(t, `/crm/v3/owners/${id}?idProperty=id`)),
    async (t) => {
      const r = await hs(t, '/crm/v3/objects/users/search', {
        filterGroups: [{ filters: [{ propertyName: 'hubspot_owner_id', operator: 'EQ', value: id }] }],
        properties: USER_PROPS,
        limit: 1
      });
      return userName(((r.results || [])[0] || {}).properties || {});
    },
    async (t) => fullName(await hs(t, `/crm/v3/owners/${id}?idProperty=userId`)),
    async (t) => userName((await hs(t, `/crm/v3/objects/users/${id}?properties=${USER_PROPS.join(',')}`)).properties || {})
  ];
  let name = '';
  outer: for (const t of tokens) {
    for (const attempt of attempts) {
      try {
        name = await attempt(t);
        if (name) break outer;
      } catch (e) {
        if (e.status && e.status !== 404) console.log('Advisor lookup:', e.message, JSON.stringify(e.detail || {}).slice(0, 200));
      }
    }
  }
  if (!name) console.log('Advisor lookup: no name found for ID', id);
  cache.set(id, name);
  return name;
}

exports.main = async (context) => {
  const token = process.env.JMC_ADMISSIONS_SERVICE_KEY || process.env.PRIVATE_APP_ACCESS_TOKEN;
  const tokens = [process.env.JMC_ADMISSIONS_SERVICE_KEY, process.env.PRIVATE_APP_ACCESS_TOKEN].filter((t, i, a) => t && a.indexOf(t) === i);
  if (!token) {
    console.log('No API credential: add the JMC_ADMISSIONS_SERVICE_KEY secret.');
    return json(500, { ok: false, error: 'server_error' });
  }
  try {
    const origin = header(context, 'origin');
    if (origin && !CONFIG.allowedOrigins.includes(origin)) {
      return json(403, { ok: false, error: 'origin_not_allowed' });
    }
    const contact = context.contact;
    if (!contact || !contact.isLoggedIn || !contact.vid) {
      return json(401, { ok: false, error: 'not_logged_in' });
    }
    const dealId = String((context.body || {}).dealId || '');
    if (!/^\d+$/.test(dealId)) return json(400, { ok: false, error: 'bad_request' });

    const assoc = await hs(token, `/crm/v4/objects/contacts/${contact.vid}/associations/deals?limit=500`);
    if (!(assoc.results || []).some((r) => String(r.toObjectId) === dealId)) {
      return json(404, { ok: false, error: 'not_found' });
    }
    const deal = await hs(token, `/crm/v3/objects/deals/${dealId}?properties=pipeline,${CONFIG.advisorProps.join(',')}`);
    const p = deal.properties || {};
    if (!CONFIG.pipelineIds.includes(p.pipeline)) return json(404, { ok: false, error: 'not_found' });

    const cache = new Map();
    const advisors = {};
    for (const prop of CONFIG.advisorProps) {
      const names = [];
      for (const id of splitIds(p[prop])) {
        const n = await lookupName(tokens, id, cache);
        if (n && !names.includes(n)) names.push(n);
      }
      advisors[prop] = names;
    }
    return json(200, { ok: true, advisors });
  } catch (e) {
    console.log('Advisors failed:', e.message, JSON.stringify(e.detail || {}).slice(0, 300));
    return json(500, { ok: false, error: 'server_error' });
  }
};
