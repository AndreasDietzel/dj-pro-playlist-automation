# Security and Privacy

This project is designed to avoid accidental exposure of personal financial/music metadata.

## Data handling
- Treat all playlist exports and reports as sensitive local data.
- Runtime/export folders are ignored via `.gitignore`.
- Database paths are redacted in CLI output (`$HOME` becomes `~`).

## Safe defaults
- `auto-sort-playlists` defaults to `--dry-run true`.
- DB write operations can be wrapped with app stop/start guards.
- Per-playlist rotating backups are created before DB writes.
- Full membership writes (`db-apply-full`) require explicit confirmation string.
- Membership sync runs in one DB transaction with integrity checks and rollback on failure.

## Secrets and personal info
- Do not store API tokens, passwords, or secret keys in CLI reports.
- CLI rejects suspicious sensitive key names in user-provided flags.
- Never commit local `MediaLibrary.db` copies or exported playlist JSON files.

## ISO 25010 focus
- Security: path validation, redaction, sensitive-key checks, least-surprise defaults.
- Reliability: transactional DB updates and guarded app lifecycle.
- Functional suitability: single/all playlist automation with filters and deterministic options.
- Maintainability: modular architecture (`sorter`, `djay-db`, `security`, `runtime`).
