# JMC Admissions Center – setup guide

The Admissions Center lets a logged-in applicant see their applications (deals in the **Admissions Pipeline**) and upload the documents ticked in **`jmc_document_status`** on each application. Uploaded files are stored privately in File Manager at **Application Documents / {Deal Record ID}**.

## What's already built in HubSpot (portal 442067103)

| Item | Path |
|---|---|
| Template | `custom/content-mcp/pages/jmc-admissions.html` (templateId 415096426985) |
| Module – Admissions Header | `/custom/content-mcp/modules/jmc_admissions_header` |
| Module – Application List | `/custom/content-mcp/modules/jmc_application_list` |
| Module – Application Detail (status, details, documents, upload form) | `/custom/content-mcp/modules/jmc_application_detail` |

## What's in this repository

| Folder | What it holds | Where it lives in HubSpot |
|---|---|---|
| `modules/` | Admissions Header, Application List, Application Detail, and Site Base (fonts, colours, logo and sign-in page styling) | `custom/content-mcp/modules` |
| `page-templates/` | The Admissions Center page template and the signed-out page template | `custom/content-mcp/pages` |
| `system-templates/` | Sign-in, registration, password and other private content pages (section 6) | `jmc-system-templates` |
| `src/` | The document upload and advisor lookup functions | Developer project `jmc-admissions-center` |

The templates also use the site-wide **JMC Header** and **JMC Footer** modules (`jmc_header`, `jmc_footer`), which aren't in this repository. They need to exist in the portal already.

Uploading a module overwrites the live copy, and every page using it changes straight away. To upload one:
```bash
hs cms upload modules/jmc_application_detail.module custom/content-mcp/modules/jmc_application_detail.module
```

## The developer project

A HubSpot **developer project** (platform `2026.09`, Node 24) containing two public app functions. Design Manager serverless functions (`*.functions` folders, `/_hcms/api/…`) can no longer be created and stop running on 1 February 2027, so this uses the project format instead.

```
hsproject.json
src/app/app-hsmeta.json                        app definition (private, static auth)
src/app/functions/upload-document-hsmeta.json  endpoint: POST /hs/serverless/admissions/upload
src/app/functions/upload-document.js           the upload function
src/app/functions/advisors-hsmeta.json         endpoint: POST /hs/serverless/admissions/advisors
src/app/functions/advisors.js                  advisor-name lookup
src/app/functions/package.json                 no dependencies
```

What the function does on each upload:

1. Requires a logged-in Memberships contact (`context.contact.isLoggedIn`).
2. Confirms the deal is associated with that contact and is in the Admissions Pipeline.
3. Confirms the chosen document is ticked in `jmc_document_status` on that deal.
4. Checks the file is really a PDF, JPG or PNG (by content) and under 4 MB.
5. Saves it **privately** to `/Application Documents/{dealId}/` as "{Document} - {original name}".
6. Ticks the document in `jmc_documents_uploaded`.
7. Adds a timeline note with the file attached to the deal and contact.

It also rejects requests from other websites: the endpoint only accepts JSON bodies (which browsers won't send cross-site without a CORS preflight), and it checks the Origin header when present.

**Advisors function.** `hubspot_owner_id` and `application_collaborator` store user IDs, and HubL can't turn those into names on a live page. The Application Detail module calls `POST /hs/serverless/admissions/advisors` with the deal ID. The function checks that the contact is logged in and owns that deal. It then returns names only, never IDs or email addresses, and only for the properties listed in `CONFIG.advisorProps` in `advisors.js`. If you point the module at a different property, add it to that list too.

## Brand styling

The pages use the **JMC: The Creative Academy** brand (Round 2 design).

- **Where the styles live:** the shared CSS (colours, type, buttons, header, footer) is in two places that must stay identical: `modules/jmc_site_base.module/module.html`, for the sign-in and signed-out pages, and `page-templates/jmc-admissions.html`. The styles for sign-in pages follow it in the first file, and the Admissions Center styles follow it in the second. Upload styles for documents are in the Application Detail module.
- **Header and footer:** the JMC Header and JMC Footer modules take their colours, type and logo from that shared CSS, so on these pages they show the new brand without being changed themselves. Pages built on other templates aren't affected.
- **Colours:** set as variables at the top of the shared CSS. Main buttons are blue `#304CE6`, the header Apply button is PANTONE 806 C (`#FF3EB5` on screen) with white text, and "action needed" items are orange `#FF9C33` with dark text.
- **Fonts:** Inter Tight and IBM Plex Mono (Google Fonts) stand in for Stabil Grotesk and MD System Mono. The brand fonts are already first in the font lists, so once they're licensed, adding their `@font-face` rules is enough.
- **Logo:** the `jmc-logo` symbol, in the same two files, was traced from the supplied PNG. Replace its paths with the official SVG artwork when it's available.

## 1. CRM properties (HubSpot admin)

1. **Create** a deal property **`jmc_documents_uploaded`** – *Multiple checkboxes*, with **exactly the same option values** as `jmc_document_status`. The function ticks these.
2. *(Optional)* **Create** **`jmc_documents_verified`** – *Multiple checkboxes*, same options, ticked by staff once a document is checked. Then set **Verified documents property** to `jmc_documents_verified` on the Application Detail module.
3. *(Recommended)* Rename the **label** of `jmc_document_status` from "Received Documents" to **"Required Documents"** (the internal name doesn't change).
4. Replace the placeholder options "Document 1/2/3" with the real document names in all three properties, keeping the option **values** identical.

## 2. API access – the "JMC Admissions Center" service key

The function authenticates with the **JMC Admissions Center** service key (Settings → Integrations → Service Keys). Make sure the key has these scopes:

- `crm.objects.deals.read`, `crm.objects.deals.write`
- `crm.objects.contacts.read`, `crm.objects.contacts.write` (reading the applicant's deals; associating the timeline note)
- `crm.schemas.deals.read` (document option labels)
- `files` (saving uploads to File Manager)
- `crm.objects.users.read` (advisor names). `crm.objects.owners.read` isn't needed on the key: if the key can't read owners, the advisors function uses the app's own token, which has that scope.

The key is stored as a project secret named `JMC_ADMISSIONS_SERVICE_KEY` (step 3) – never in code or in this folder.

*Alternative:* if you'd rather not manage a key, delete the secret and the function falls back to the project's built-in token, which gets the scopes listed under `requiredScopes` in `src/app/app-hsmeta.json` (HubSpot's recommended option for project functions).

## 3. Deploy (developer, HubSpot CLI)

Run these from this folder.

```bash
npm install -g @hubspot/cli@latest
```
```bash
hs account auth
```
Add the service key as a secret (paste the key when prompted):
```bash
hs secret add JMC_ADMISSIONS_SERVICE_KEY
```
Upload and deploy the project:
```bash
hs project upload
```
Install the app in the portal (needed once, and again after any scope change):
```bash
hs project install-app
```

If the CLI rejects `src/app/app-hsmeta.json`, generate a fresh app with `hs project create --project-base app --distribution private --auth static --platform-version 2026.09 --features app-function-endpoint`, then copy in the `src/app/functions/` folder and the `requiredScopes` list.

The endpoint is then live at `https://portal.jmc.edu.au/hs/serverless/admissions/upload` (already set as the default **Upload endpoint** on the Application Detail module). Function logs are in the app's **Logs** tab (`hs project open`).

## 4. Private content (HubSpot admin)

1. Settings → Content → **Private content**: turn it on for `portal.jmc.edu.au` and style the login / registration / password-reset pages.
2. Create an **active list**: contacts with an associated deal in **Admissions Pipeline** (e.g. "Admissions Center – applicants").
3. On both Admissions pages → Settings → **Audience access** → *Private – registration required* → choose that list. HubSpot emails a registration link to contacts as they join the list.

## 5. Test (with a test contact)

1. Create a test contact and a test deal in Admissions Pipeline, associated with each other. Tick two options in `jmc_document_status`.
2. Register / log in as the test contact and open `/admissions` – the card shows "Action needed" and "2 document(s) still needed".
3. Open the application and upload a PDF for one document – its status changes to "Uploaded – awaiting review".
4. In HubSpot: File Manager → `Application Documents / {deal ID}` holds the file (private); the deal has the document ticked in `jmc_documents_uploaded` and a timeline note with the attachment.
5. Change `?id=` in the URL to another deal ID – the page must say "We couldn't find that application."
6. Try a `.txt` file renamed to `.pdf` – it must be rejected.

## Things to confirm during testing

- **Upload size:** the function accepts up to 4 MB (`maxBytes` in `upload-document.js` and **Maximum file size** on the module). HubSpot doesn't publish a request-size limit for project functions, so test a ~4 MB PDF; raise or lower both settings together.
- **Time limit:** project functions have 15 seconds per request, which is ample for one upload.
- **Allowed origins:** `allowedOrigins` in `upload-document.js` and `advisors.js` lists `portal.jmc.edu.au` and the preview domain. Add any other domain the pages are served on.
- **Endpoint paths are account-wide:** if another project later uses `admissions/upload`, the most recently deployed one wins.

## 6. Private content page templates

All designs use the JMC header and footer plus the **JMC Site Base** module (`/custom/content-mcp/modules/jmc_site_base`, already in HubSpot) for fonts, colours and the logo. Template types and working parts (magic link, resend button, redirect handling) match HubSpot's own defaults in `@hubspot/cmsdefaultsystempages/templates/membership/`.

`system-templates/`:

| File | templateType | Private Content → Pages |
|---|---|---|
| `membership-login.html` | `membership_login_page` | Sign in page |
| `membership-register.html` | `membership_register_page` | Registration page |
| `membership-reset-password-request.html` | `membership_reset_request_page` | Request password reset page |
| `membership-reset-password.html` | `membership_reset_page` | Create new password page |
| `sign-out.html` | `membership_logout_page` | Sign out page |
| `access-denied.html` | `error_page` | Access denied page |
| `passwordless-auth-confirmation.html` | `membership_passwordless_auth_confirmation_page` | Password-less authentication confirmation page (includes HubSpot's resend module) |
| `magic-link-interstitial.html` | `membership_magic_link_interstitial_page` | Magic link interstitial page (button uses `membership_passwordless_auth_link`) |
| `self-registration-verification.html` | `membership_self_register_verification_page` | Self-registration verification page |
| `self-registration-confirmation.html` | `membership_self_register_confirmation_page` | Self-registration confirmation page |
| `password-prompt.html` | `password_prompt_page` | Password prompt (Settings → Content → System pages) |

Upload (overwrites earlier copies of the same names):
```bash
hs cms upload system-templates jmc-system-templates
```
Then choose each "JMC – …" template under Settings → Content → Private Content → *choose the domain* → **Pages** tab.

"After someone signs out" is a **destination**, not a template: select the published page **Admissions Center – Signed out** (`/admissions/signed-out`) under Destinations.

### Clean-up
- `jmc-system-templates/signed-out.html` (an earlier upload) is no longer used and can be deleted.
- The page templates in `custom/content-mcp/pages/` named jmc-member-sign-in, -registration, -reset-request, -new-password, jmc-password-prompt, -access-denied and -sign-out are unused and can be deleted. Keep `jmc-member-signed-out.html` – the signed-out page uses it.

**Email limit:** HubSpot sends at most five membership emails per contact per day (password-less links count; they expire after 15 minutes).
