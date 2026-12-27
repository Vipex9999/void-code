# Security

## Reporting a problem

Please do not open a public issue for security problems.
Report them privately instead: [Security → Report a vulnerability](https://github.com/Vipex9999/void-code/security/advisories/new).
You will get an answer as soon as possible.

If the problem is in T3 Code itself and not in what Void Code adds, please report it to
[T3 Code](https://github.com/pingdotgg/t3code/security) as well.

## Supported versions

Only the [latest release](https://github.com/Vipex9999/void-code/releases/latest) gets fixes.
Updates arrive inside the app.

## Checking a download

The installer is not signed yet, see the [code signing policy](docs/CODE_SIGNING.md). Every release lists the SHA-256
checksums of its files in `SHA256SUMS`, and each release is built by the public
[release workflow](.github/workflows/release.yml) from this repository and the T3 Code version it names.
