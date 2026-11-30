## Deploying

Two Vercel projects deploy from `main` (account `suwubham`):

| Project | Root | Domain |
|---------|------|--------|
| `moneo-site` | `apps/site` | https://moneo.shubhamshakya.com.np |
| `moneo-app` | `apps/app` | https://app.moneo.shubhamshakya.com.np |

- `moneo-app` runs in Singapore (`sin1`, set in `apps/app/vercel.json`) next to its Neon database (`aws-ap-southeast-1`, added through the Vercel marketplace, a branch per preview).
- Each `vercel.json` skips the build when nothing in that app or `packages/` changed.
- DNS lives in Cloudflare: both names are CNAMEs to `cname.vercel-dns.com` with the proxy off, so Vercel issues the certificates.
- `moneo-app` env: the Clerk keys, `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, `APP_GOOGLE_CREDENTIALS_JSON`, `APP_ENVIRONMENT`, `APP_PRODUCTION_DB_HOST`, `APP_AI_*`, and both URLs. `moneo-site` env: both URLs.

Add the `DATABASE_URL_UNPOOLED` secret to the GitHub `production` environment for `migrate.yml`.

Before launch, legal and compliance must review the privacy page and the landing copy about data handling.

