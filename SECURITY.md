# Security policy

AegisQR is a security-focused reference project. If you find a vulnerability, please open a private
security advisory on GitHub (Security tab > Report a vulnerability) rather than a public issue.
Include steps to reproduce and the commit you tested. This is a personal portfolio project: expect a
best-effort response, not an SLA.

Never commit real secrets, customer data or payment payloads. `.env` is git-ignored; CI runs gitleaks.
