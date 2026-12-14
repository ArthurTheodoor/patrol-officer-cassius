# Security policy

## Reporting a vulnerability

Please report security vulnerabilities privately through GitHub's private vulnerability reporting feature:

https://github.com/ArthurTheodoor/patrol-officer-cassius/security/advisories/new

Do not publish an unresolved vulnerability, sensitive target contents, authentication credentials or private keys in a public issue.

Include, where possible:

- The affected Cassius version or Git commit.
- Your Node.js version and operating system.
- A description of the security impact.
- Minimal reproduction steps using inert test data.
- Expected and observed behavior.
- Suggested mitigations, if available.

Use dummy credentials, reserved example domains and non-executable fixtures.

## Scope

Security reports are welcome for:

- Unexpected execution or installation of inspected content.
- Archive traversal, unsafe link handling or filesystem boundary violations.
- Unauthorized local access through the MCP server.
- API key disclosure or unintended transmission of inspected data.
- AI review running without explicit opt-in.
- Provider redirect handling or authentication sent to unintended endpoints.
- Prompt injection that compromises the inspection or report.
- Manipulation that removes deterministic findings or lowers assessed risk.
- Resource exhaustion or bypasses of inspection limits.
- Vulnerabilities in Cassius's own source, build or distribution process.

Ordinary false positives, missing detection patterns and feature requests can generally be reported through public GitHub issues using sanitized examples.

## Responsible testing

Test only systems and content you own or are authorized to assess.

Do not test against other users' data or accounts. Do not submit real malicious payloads, live credentials or private repositories.

## Limitations

Cassius is a static inspection tool, not a sandbox or a guarantee of safety.

A SAFE verdict does not establish that software is safe. Cassius can miss threats and produce false alarms.
