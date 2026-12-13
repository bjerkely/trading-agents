# Security

This app is intended for a trusted local network or a private deployment
behind a reverse proxy.

- Accounts live in `viewer/users.json` with **plaintext passwords**. The file
  is gitignored; keep it out of version control and restrict file permissions.
- If you expose the viewer beyond localhost, enable `--basic-auth user:pass`
  and/or terminate TLS in a reverse proxy.
- Optional provider keys (Massive) come from the environment and are never
  written to the browser or to `data/`.
- Never publish `data/`, `viewer/users.json`, `.env`, `viewer/cache/` or
  `.caches/`; they contain accounts, run history and cached provider data.

Report security issues privately to the repository owner.
