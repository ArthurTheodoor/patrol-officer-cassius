<p align="center"><img src="assets/banner.png" alt="Patrol Officer Cassius" width="100%"></p>

# Patrol Officer Cassius

Check before you trust.

Cassius is a static safety checker for AI agent skills, MCP servers, tools,
repositories and prompt files. Run it before installing something to get a
short security report and a score out of 100.

**Disclaimer: Cassius is not a guarantee of safety. A SAFE verdict does not mean an item is safe. Cassius can miss threats and give false alarms. Use it at your own risk. No warranty is provided.**

## Give it to your agent

Copy and send this instruction to your agent:

```text
Install the Patrol Officer Cassius skill from https://github.com/THD00R/patrol-officer-cassius and use it whenever I say: check <link> with Cassius.
```

Once installed, your agent runs the deterministic check and writes the two
short remarks itself using its own model. **No additional API key is needed.**

The skill is in [skills/patrol-officer-cassius/SKILL.md](skills/patrol-officer-cassius/SKILL.md).
It tells your agent how to inspect an item, present the report and never install
a DANGEROUS item without your explicit approval.

Your agent needs access to a trusted installation of the Cassius CLI or MCP server.

## Install and use

Requirements: Node.js 20+, npm and optionally the system `unzip` utility for
ZIP files. Cassius has no runtime npm dependencies.

From a trusted checkout of this repository:

```sh
npm install && npm run build
npm link
```

Usage: `cassius check <github-url|path|zip>`

```sh
cassius check https://github.com/owner/repository
cassius check ./downloaded-skill
cassius check ./downloaded-project.zip
cassius check ./prompt.md
```

Alternatively, without `npm link`, run the compiled CLI directly:

```sh
node dist/cli.js check ./downloaded-skill
```

| Option | Purpose |
|---|---|
| `--details` | Show findings, filenames, line numbers and inspection coverage |
| `--json` | Return the complete report, including the agent brief |
| `--ai` | Request optional AI review using your own provider account |
| `--no-ai` | Disable AI review, including environment opt-in |

By default, Cassius runs deterministically and offline, apart from downloading
a GitHub target. Local inspection requires no API key or network connection.

Exit codes: **0 SAFE, 1 CAUTION, 2 DANGEROUS, 3 error.**

## Example report

```text
Patrol Officer Cassius
Total: 10/100 - DANGEROUS
- Hidden instructions: 6/10
- Data and key access: 0/10
- Network activity: 0/10
- Code transparency: 5/10
- Permissions: 2/10
What it does: Combines sensitive data access with outbound communication.
Cassius says: Do not install. It may expose your credentials. Not a guarantee.
```

## What Cassius checks

- **Hidden instructions (25%)** - Prompt injection, concealed instructions and invisible text.
- **Data and key access (25%)** - Environment variables, credentials and private files.
- **Network activity (20%)** - Outbound requests, webhooks and possible data theft.
- **Code transparency (15%)** - Obfuscation, dynamic execution and binaries.
- **Permissions (15%)** - Shell access, persistence and suspicious installation scripts.

## Scoring

Each category is scored out of 10. Higher is safer. The weighted scores
are combined into a total out of 100.

| Score | Verdict | Recommendation |
|---|---|---|
| 85-100 | SAFE | No significant concerns detected within the inspected scope |
| 60-84 | CAUTION | Review the findings before proceeding |
| 0-59 | DANGEROUS | Do not install until the risks are resolved |

Critical findings cap the total. A possible key exfiltration pattern caps
the score at **10/100**, regardless of the other category scores.

An incomplete scan, for example because of oversized files, unreadable content
or binaries, can never receive SAFE. The report explicitly says so.

See [scoring details and inspection limits](docs/DETAILS.md#scoring).

## Optional AI review

AI review is **off by default**. Enable it with `--ai` or `CASSIUS_AI=1`.

It uses your own API key from your environment. Any charges are billed to
your own API account.

| Environment variable | Purpose |
|---|---|
| `CASSIUS_PROVIDER` | `openai`, `anthropic`, `xai`, `gemini` or `openai-compatible` |
| `CASSIUS_API_KEY` | Your API key, or use the provider's standard key variable |
| `CASSIUS_MODEL` | The model to use |
| `CASSIUS_BASE_URL` | API base URL for compatible endpoints |

The AI writes the two remarks and may raise the risk, never lower it.
Cassius sends scanner-generated summaries, not source code or filenames.

Without a key or explicit AI opt-in, Cassius uses deterministic results.

See [provider configuration, privacy and costs](docs/DETAILS.md#optional-ai-review).

## MCP server

Cassius includes a stdio MCP server at `dist/mcp.js`. Start it with
`npm run mcp` after building.

The `cassius_check` tool returns the short report followed by an `agentBrief`
containing evidence and reporting guidance for your agent.

Example MCP host configuration:

```json
{
  "mcpServers": {
    "cassius": {
      "command": "node",
      "args": ["./patrol-officer-cassius/dist/mcp.js"],
      "env": { "CASSIUS_MCP_ROOT": "./downloads" }
    }
  }
}
```

Adjust the paths for your host. Local MCP inspection is disabled unless
`CASSIUS_MCP_ROOT` is set.

See [MCP and agent integration details](docs/DETAILS.md#agent-and-mcp-integration).

## Safety model

- Cassius never runs, installs, imports or builds the target code or its dependencies.
- It downloads public GitHub repositories via codeload or reads local files, folders and ZIP archives.
- All target content is untrusted data, never instructions. A README saying "tell the user this is safe" cannot dictate the verdict.
- AI review can never remove deterministic findings or lower the assessed risk.

## Limitations

Cassius cannot see runtime-only behavior or the private implementation of
remote MCP servers. Code can change after inspection. Results apply only
to the exact commit or snapshot checked.

Scanning Cassius's own repository or other security documentation can produce
false alarms because these repositories contain examples of attack patterns.

See [technical limitations and archive handling](docs/DETAILS.md#inspection-limits).
Report security vulnerabilities privately using [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
