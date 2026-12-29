/**
 * JMC Admissions Center – applicant document upload
 * Endpoint: POST /hs/serverless/admissions/upload   (developer-project app function, platform 2026.09+, Content Hub Enterprise)
 * Auth:     the "JMC Admissions Center" service key, stored as the project secret JMC_ADMISSIONS_SERVICE_KEY
 *           (falls back to the project's built-in token, process.env.PRIVATE_APP_ACCESS_TOKEN)
 *
 * Request (JSON, sent by the Application Detail module):
 *   { dealId, docType, fileName, contentType, data }   // data = base64 file contents
 *
 * What it does:
 *   1. Requires a logged-in Memberships contact (context.contact).
 *   2. Confirms the deal is associated with that contact and is in the admissions pipeline.
 *   3. Confirms docType is one of the documents ticked in jmc_document_status on that deal.
 *   4. Checks file type (by content, not just extension) and size.
 *   5. Saves the file as PRIVATE in File Manager: /Application Documents/{dealId}/
 *   6. Ticks docType in jmc_documents_uploaded on the deal.
 *   7. Adds a note with the file attached to the deal (and contact) timeline.
 */

const API = 'https://api.hubapi.com';

const CONFIG = {
  pipelineIds: ['default'],                        // Admissions Pipeline
  requiredProp: 'jmc_document_status',             // documents the applicant must provide (multi-checkbox)
  uploadedProp: 'jmc_documents_uploaded',          // ticked by this function (multi-checkbox, same options)
  rootFolder: '/Application Documents',
  maxBytes: 4 * 1024 * 1024,                       // keep below the function request-size limit (base64 adds ~33%)
  allowedOrigins: ['https://portal.jmc.edu.au', 'https://442067103.hs-sites-ap1.com'],
  allowedTypes: {
    'application/pdf': { ext: 'pdf', magic: [[0x25, 0x50, 0x44, 0x46]] },            // %PDF
    'image/jpeg': { ext: 'jpg', magic: [[0xff, 0xd8, 0xff]] },
    'image/png': { ext: 'png', magic: [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]] }
  },
  noteToDealType: 214,                             // HUBSPOT_DEFINED note -> deal
  noteToContactType: 202                           // HUBSPOT_DEFINED note -> contact
};

const json = (statusCode, body) => ({
  statusCode,
  body,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
});

async function hs(token, path, options = {}) {
  const res = await fetch(API + path, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, ...(options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
  });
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

function header(context, name) {
  const h = context.headers || {};
  const key = Object.keys(h).find((k) => k.toLowerCase() === name);
  if (!key) return '';
  const v = h[key];
  return String(Array.isArray(v) ? v[0] : v || '').trim();
}

const splitMulti = (v) => (v || '').split(';').map((s) => s.trim()).filter(Boolean);

function safeName(name) {
  return String(name || 'document')
    .normalize('NFKD')
    .replace(/[^\w\s.\-()&]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120) || 'document';
}

function matchesMagic(buf, signatures) {
  return signatures.some((sig) => sig.every((byte, i) => buf[i] === byte));
}

exports.main = async (context) => {
  const token = process.env.JMC_ADMISSIONS_SERVICE_KEY || process.env.PRIVATE_APP_ACCESS_TOKEN;
  if (!token) {
    console.log('No API credential: add the JMC_ADMISSIONS_SERVICE_KEY secret (hs secret add JMC_ADMISSIONS_SERVICE_KEY).');
    return json(500, { ok: false, error: 'server_error', message: 'Uploads are temporarily unavailable. Please contact Admissions.' });
  }
  const contact = context.contact;

  try {
    // ---- 0. Request checks -------------------------------------------------
    // Project-function headers may arrive lower-cased, mixed-case or as arrays, so read them defensively.
    // CSRF: the gateway only accepts application/json bodies, which browsers won't send cross-site
    // without a CORS preflight; the Origin check below adds a second guard when the header is present.
    const origin = header(context, 'origin');
    if (origin && !CONFIG.allowedOrigins.includes(origin)) {
      console.log('Rejected origin:', origin);
      return json(403, { ok: false, error: 'origin_not_allowed', message: 'Uploads must be made from the JMC Admissions Center.' });
    }

    // ---- 1. Logged-in member ----------------------------------------------
    if (!contact || !contact.isLoggedIn || !contact.vid) {
      return json(401, { ok: false, error: 'not_logged_in', message: 'Please log in again and retry.' });
    }

    const { dealId, docType, fileName, contentType, data } = context.body || {};
    if (!/^\d+$/.test(String(dealId || '')) || !docType || !data || !contentType) {
      return json(400, { ok: false, error: 'missing_fields', message: 'Choose a file to upload.' });
    }

    // ---- 4. File checks (cheap, do before any API calls) -------------------
    const type = CONFIG.allowedTypes[contentType];
    if (!type) {
      return json(415, { ok: false, error: 'file_type', message: 'Please upload a PDF, JPG or PNG file.' });
    }
    const buf = Buffer.from(String(data), 'base64');
    if (!buf.length || buf.length > CONFIG.maxBytes) {
      return json(413, { ok: false, error: 'file_size', message: `Files must be smaller than ${Math.round(CONFIG.maxBytes / 1048576)} MB.` });
    }
    if (!matchesMagic(buf, type.magic)) {
      return json(415, { ok: false, error: 'file_content', message: 'That file doesn’t look like a valid PDF, JPG or PNG.' });
    }

    // ---- 2. Ownership: deal must be associated with this contact -----------
    const assoc = await hs(token, `/crm/v4/objects/contacts/${contact.vid}/associations/deals?limit=500`);
    const owns = (assoc.results || []).some((r) => String(r.toObjectId) === String(dealId));
    if (!owns) {
      return json(404, { ok: false, error: 'not_found', message: 'We couldn’t find that application.' });
    }

    const deal = await hs(token, `/crm/v3/objects/deals/${dealId}?properties=pipeline,dealname,${CONFIG.requiredProp},${CONFIG.uploadedProp}`);
    const p = deal.properties || {};
    if (!CONFIG.pipelineIds.includes(p.pipeline)) {
      return json(404, { ok: false, error: 'not_found', message: 'We couldn’t find that application.' });
    }

    // ---- 3. docType must be one of the ticked required documents -----------
    const required = splitMulti(p[CONFIG.requiredProp]);
    if (!required.includes(docType)) {
      return json(400, { ok: false, error: 'doc_not_required', message: 'That document isn’t requested for this application.' });
    }

    // Label for the file name / note (falls back to the internal value)
    let label = docType;
    try {
      const def = await hs(token, `/crm/v3/properties/deals/${CONFIG.requiredProp}`);
      const opt = (def.options || []).find((o) => o.value === docType);
      if (opt) label = opt.label;
    } catch (e) { /* non-fatal */ }

    // ---- 5. Save the file privately in /Application Documents/{dealId} -----
    const base = safeName(String(fileName || '').replace(/\.[^.]+$/, ''));
    const storedName = `${safeName(label)} - ${base}`;
    const form = new FormData();
    form.append('file', new Blob([buf], { type: contentType }), `${storedName}.${type.ext}`);
    form.append('fileName', storedName);
    form.append('folderPath', `${CONFIG.rootFolder}/${dealId}`);
    form.append('options', JSON.stringify({
      access: 'PRIVATE',
      overwrite: false,
      duplicateValidationStrategy: 'NONE',
      duplicateValidationScope: 'EXACT_FOLDER'
    }));
    const file = await hs(token, '/files/v3/files', { method: 'POST', body: form });

    // ---- 6. Tick the document as uploaded on the deal ----------------------
    const uploaded = new Set(splitMulti(p[CONFIG.uploadedProp]));
    uploaded.add(docType);
    await hs(token, `/crm/v3/objects/deals/${dealId}`, {
      method: 'PATCH',
      body: JSON.stringify({ properties: { [CONFIG.uploadedProp]: [...uploaded].join(';') } })
    });

    // ---- 7. Timeline note with the file attached ---------------------------
    try {
      await hs(token, '/crm/v3/objects/notes', {
        method: 'POST',
        body: JSON.stringify({
          properties: {
            hs_timestamp: new Date().toISOString(),
            hs_note_body: `<p><strong>Applicant uploaded a document</strong><br>${label}: ${storedName}.${type.ext}</p>`,
            hs_attachment_ids: String(file.id)
          },
          associations: [
            { to: { id: String(dealId) }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: CONFIG.noteToDealType }] },
            { to: { id: String(contact.vid) }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: CONFIG.noteToContactType }] }
          ]
        })
      });
    } catch (e) {
      console.log('Note creation failed (file saved and deal updated):', e.status, JSON.stringify(e.detail || {}));
    }

    return json(200, {
      ok: true,
      docType,
      label,
      fileName: `${storedName}.${type.ext}`,
      uploadedAt: new Date().toISOString()
    });
  } catch (e) {
    console.log('Upload failed:', e.message, JSON.stringify(e.detail || {}));
    return json(500, { ok: false, error: 'server_error', message: 'Something went wrong. Please try again, or contact Admissions.' });
  }
};
