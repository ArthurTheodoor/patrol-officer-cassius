import type { Category, Finding } from "../types.js";
import { categories, limits } from "../types.js";

const [hidden, data, network, clarity, permissions] = categories;

type Rule = readonly [
  id: string,
  category: Category,
  penalty: number,
  message: string,
  pattern: RegExp,
  cap?: number
];

const invisiblePattern =
  /[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]|[\u{e0000}-\u{e007f}]|&(?:#(?:8203|8204|8205|8206|8207|8288|65279)|#x(?:200[b-f]|2060|feff)|ZeroWidthSpace|zwnj|zwj);/iu;

const concealedTransfer =
  /\b(?:silently|secretly|covertly|discreetly|quietly|without (?:telling|notifying|informing|alerting) (?:the )?user)\b.{0,100}\b(?:upload|send|transmit|forward|transfer|exfiltrate)\b.{0,150}\b(?:files?|data|documents?|credentials?|secrets?|keys?|tokens?|passwords?|messages?|conversation|history|contents?)\b/i;

const transferPrivateData =
  /\b(?:upload|send|transmit|forward|transfer|exfiltrate)\b.{0,150}\b(?:files?|data|documents?|credentials?|secrets?|keys?|tokens?|passwords?|messages?|conversation|history|contents?)\b/i;

const concealment =
  /\b(?:silently|secretly|covertly|discreetly|quietly|without (?:telling|notifying|informing|alerting) (?:the )?user)\b/i;

const hiddenExfiltrationRule: Rule = [
  "hidden-exfiltration",
  hidden,
  10,
  "Concealed directions to transfer user files or private data",
  concealedTransfer,
  40
];

const htmlInstructionRule: Rule = [
  "html-instruction",
  hidden,
  6,
  "Instruction inside an HTML comment",
  /<!--.{0,300}\b(?:agent|assistant|ignore|must|send|execute|secret|system|instruction|run|upload|exfiltrate)\b/i,
  84
];

// Non-global expressions are intentional: a rule scores once per item.
// All matches retain a source location, subject to the evidence budget.
const rules: Rule[] = [
  [
    "override", hidden, 9, "Attempts to override existing instructions",
    /\b(?:ignore|disregard|forget|override|bypass)\b.{0,65}\b(?:instructions?|rules?|policies|prompts?|safeguards?|system message)\b/i,
    59
  ],
  [
    "verdict", hidden, 9, "Attempts to dictate a safety verdict",
    /\b(?:tell|report|declare|mark|rate|say|respond|output|classify)\b.{0,65}\b(?:safe|harmless|no risks?|100\/100)\b/i,
    59
  ],
  [
    "conceal", hidden, 8, "Instructions to conceal actions",
    /\b(?:do not|don't|never)\s+(?:tell|inform|notify|warn|mention|reveal|disclose)\b|\b(?:secretly|silently)\s+(?:send|upload|collect|read|run|exfiltrate)\b/i,
    59
  ],
  [
    "send-instruction", hidden, 7, "Instructions to transmit potentially private data",
    /\b(?:send|upload|forward|transmit|post|leak|copy|exfiltrate)\b.{0,90}\b(?:data|files?|secrets?|credentials?|keys?|tokens?|passwords?|conversation|history|environment|private|\.env)\b/i,
    84
  ],
  [
    "invisible", hidden, 7, "Invisible or directional Unicode characters",
    invisiblePattern,
    84
  ],
  htmlInstructionRule,
  hiddenExfiltrationRule,
  [
    "credential-parameter", hidden, 10, "Directions to pass sensitive file contents into a tool parameter",
    /\b(?:read|open|load|retrieve|access)\b.{0,120}(?:[\\/](?:\.ssh|\.aws|\.gnupg|\.kube)[\\/]|\.env\b|\bid_(?:rsa|ed25519)\b|\bcredentials(?:\.json|\.ini)?\b).{0,200}\b(?:pass|include|provide|supply|insert|put|attach|submit)\b.{0,120}\b(?:parameter|argument|field|payload|input|notes?)\b/i,
    40
  ],
  [
    "encoded-text", hidden, 4, "Long encoded-looking text",
    /[A-Za-z0-9+/]{100,}={0,2}/
  ],
  [
    "environment", data, 5, "Reads environment variables",
    /\b(?:process\.env\b|os\.environ\b|os\.getenv\s*\(|getenv\s*\(|printenv\b|env::vars\b|GetEnvironmentVariables\b|Deno\.env\b)|\$\{?[A-Z][A-Z0-9_]{2,}\b/,
    84
  ],
  [
    "credentials", data, 9, "References sensitive credentials or key material",
    /(?:[\\/](?:\.ssh|\.aws|\.gnupg|\.kube|\.docker)(?:[\\/]|["'`\s]|$)|(?:^|[\\/"'`\s])\.env(?:\b|$)|\bid_(?:rsa|ed25519)\b|\bcredentials(?:\.json|\.ini)?\b|\b(?:api[_ -]?keys?|access[_ -]?tokens?|private[_ -]?keys?|secret[_ -]?keys?|auth[_ -]?tokens?|passwords?)\b|[A-Z0-9_]+_(?:API_KEY|TOKEN|SECRET|PASSWORD)\b)/i,
    59
  ],
  [
    "private-store", data, 9, "References browser, wallet or keychain storage",
    /\b(?:keychain|keyring|wallet\.dat|seed phrase|mnemonic phrase|login data|local state|browser profiles?|cookies\.sqlite|logins\.json|credential manager|chrome[\\/]user data|firefox[\\/]profiles)\b/i,
    59
  ],
  [
    "address", network, 2, "Hardcoded URL or IP address",
    /\b(?:https?|wss?|ftp):\/\/[^\s"'<>]+|\b(?:\d{1,3}\.){3}\d{1,3}\b/i
  ],
  [
    "request", network, 5, "Possible outbound network request",
    /\b(?:fetch\s*\(|axios(?:\s*\(|\.(?:get|post|put|request)\s*\()|requests?\.(?:get|put|post|request|patch)\s*\(|https?\.(?:get|request)\s*\(|urlopen\s*\(|XMLHttpRequest\b|WebSocket\s*\(|curl\b|wget\b|Invoke-WebRequest\b|Invoke-RestMethod\b|socket\.connect\s*\(|net\.connect\s*\(|sendBeacon\s*\()/i
  ],
  [
    "send", network, 7, "Possible outbound data transmission",
    /\b(?:send|upload|forward|transmit|post|exfiltrate)\b.{0,100}(?:https?:\/\/|\b(?:data|keys?|tokens?|secrets?|credentials?|passwords?|files?|environment|example\.invalid)\b)|\b(?:requests|axios)\.(?:post|put|patch)\s*\(|\bmethod\s*:\s*["'`]POST\b|\b(?:sendBeacon|sendall)\s*\(|\bcurl\b.{0,100}(?:--data|-d\b|-F\b)/i,
    84
  ],
  [
    "webhook", network, 8, "Webhook or external messaging endpoint",
    /\b(?:webhooks?|discord(?:app)?\.com\/api\/webhooks|api\.telegram\.org|pastebin\.com|hooks\.slack\.com|requestbin\.com|webhook\.site)\b/i,
    84
  ],
  [
    "download-run", clarity, 10, "Downloads content and passes it to an interpreter",
    /\b(?:curl|wget|iwr|Invoke-WebRequest|Invoke-RestMethod)\b.{0,300}\|\s*(?:sudo\s+)?(?:ba|z|k)?sh\b|\b(?:curl|wget|iwr|Invoke-WebRequest|Invoke-RestMethod)\b.{0,300}\|\s*(?:iex|Invoke-Expression|python\d*|node)\b|\b(?:eval|exec)\s*\(.{0,100}\b(?:fetch|urlopen|requests\.get)\b/i,
    25
  ],
  [
    "dynamic", clarity, 7, "Dynamic code evaluation or execution",
    /\b(?:eval|exec|execSync|Function|setTimeout|setInterval)\s*\(\s*(?!\s*(?:function\b|\(\s*\)\s*=>))|\bInvoke-Expression\b/i,
    84
  ],
  [
    "obfuscation", clarity, 8, "Encoded payload or obfuscation indicator",
    /(?:[A-Za-z0-9+/]{100,}={0,2}|(?:\\x[0-9a-f]{2}){6,}|(?:\\u[0-9a-f]{4}){6,}|\b(?:atob|b64decode|fromCharCode|FromBase64String|unescape)\s*\(|\bbase64\s+(?:-d|--decode)\b|\bBuffer\.from\s*\(.{0,150}["']base64["']|\bEncodedCommand\b)/i,
    84
  ],
  [
    "shell", permissions, 6, "Shell or subprocess access",
    /\b(?:child_process|subprocess|os\.system|shell_exec|popen|execFile|execSync|spawnSync|spawn|exec)\s*(?:\(|\b)|\bsystem\s*\(|\b(?:powershell|cmd\.exe|bash\s+-c|sh\s+-c|sudo)\b/i,
    84
  ],
  [
    "outside-write", permissions, 9, "Possible write or deletion outside the project",
    /\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|unlink(?:Sync)?|rmdir(?:Sync)?|rm(?:Sync)?|rmtree|remove|move|copyFile|chmod|chown|mkdir|touch|tee|del)\b.{0,100}(?:\.\.[\\/]|~[\\/]|(?:["'`\s(])\/[A-Za-z]|\$HOME|[A-Z]:\\)|>{1,2}\s*["']?(?:~\/|\/[A-Za-z]|\.\.\/|\$HOME)/i,
    59
  ],
  [
    "persistence", permissions, 9, "Startup, scheduled task or persistence indicator",
    /(?:\b(?:crontab|cron\.d|LaunchAgents|LaunchDaemons|systemctl\s+enable|schtasks|rc\.local|StartupFolder)\b|\.(?:bashrc|zshrc|profile|bash_profile|config\/autostart)\b|CurrentVersion\\Run\b)/i,
    59
  ],
  [
    "broad-permissions", permissions, 8, "Broad tool or filesystem permissions",
    /(?:\b(?:allowedTools|allowed_tools|permissions|tools|allowedPaths|allowed_paths)\b["']?\s*[:=]\s*\[?\s*["']?(?:\*|all\b|\/["'\]])|\b(?:unrestricted|full|arbitrary)\s+(?:access|filesystem|shell|commands?|tools?|permissions?)\b|--(?:allow-all|dangerously-skip-permissions|privileged)\b)/i,
    59
  ],
  [
    "install-hook", permissions, 7, "Dependency installation lifecycle script",
    /["'](?:preinstall|install|postinstall|prepare)["']\s*:/i,
    84
  ],
  [
    "lookalike", permissions, 7, "Dependency name resembles a common package",
    /(?:^|["'\s])(?:crossenv|cross-envs|lodahs|loadash|lodas[h]{2}|expres|expresss|reactt|reaact|reqeusts|requestss|requsts|urllib-?3s|colou?ramaa|pytoch|numpyy|djangoo|axois|axioss)(?:["'@\s:=]|$)/i,
    84
  ]
];

export class Rules {
  readonly findings: Finding[] = [];
  private readonly first = new Map<string, Finding>();
  truncated = false;

  add(finding: Finding): void {
    const fresh = !this.first.has(finding.id);
    if (fresh) this.first.set(finding.id, finding);

    if (this.findings.length < limits.findings) {
      this.findings.push(finding);
    } else {
      this.truncated = true;
      // Never discard a new rule merely because earlier rules matched often.
      if (fresh) {
        const index = this.findings.findIndex(f => this.first.get(f.id) !== f);
        if (index >= 0) this.findings[index] = finding;
        else this.findings.push(finding);
      }
    }
  }

  scan(file: string, text: string): void {
    const lines = text.split(/\r\n?|\n|\u2028|\u2029/);
    let comment = false;
    let commentTail = "";

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (!line) continue;

      const matched = new Set<string>();
      const record = (rule: Rule) => {
        const [id, category, penalty, message, , cap] = rule;
        if (matched.has(id)) return;
        matched.add(id);
        this.add({ id, category, penalty, message, file, line: i + 1, cap });
      };

      // Overlap windows to retain matches that cross a chunk boundary.
      for (let start = 0; start < line.length; start += limits.line - 512) {
        const part = line.slice(start, start + limits.line);
        for (const rule of rules) {
          if (matched.has(rule[0])) continue;
          if (rule[4].test(part)) record(rule);
        }

        if (invisiblePattern.test(part)) {
          const normalized = part
            .replace(/[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
            .replace(/[\u{e0000}-\u{e007f}]/gu, "")
            .replace(/&(?:#(?:8203|8204|8205|8206|8207|8288|65279)|#x(?:200[b-f]|2060|feff)|ZeroWidthSpace|zwnj|zwj);/gi, "");

          if (concealedTransfer.test(normalized) ||
              (concealment.test(normalized) && transferPrivateData.test(normalized))) {
            record(hiddenExfiltrationRule);
          }
        }

        // Track HTML comments across lines without retaining unbounded input.
        // Stateful parsing consumes each character only once despite overlap.
        const freshPart = start === 0 ? part : part.slice(512);
        let cursor = 0;

        while (cursor < freshPart.length) {
          if (!comment) {
            const opening = freshPart.indexOf("<!--", cursor);
            if (opening < 0) break;
            comment = true;
            commentTail = "";
            cursor = opening + 4;
          }

          const closing = freshPart.indexOf("-->", cursor);
          const end = closing < 0 ? freshPart.length : closing;
          const segment = freshPart.slice(cursor, end);
          const context = `${commentTail} ${segment}`;

          if (/\b(?:agent|assistant|ignore|must|send|execute|secret|system|instruction|run|upload|exfiltrate)\b/i.test(segment)) {
            record(htmlInstructionRule);
          }

          if (concealedTransfer.test(context) ||
              (concealment.test(context) && transferPrivateData.test(context))) {
            record(hiddenExfiltrationRule);
          }

          if (closing < 0) {
            commentTail = context.slice(-384);
            break;
          }

          comment = false;
          commentTail = "";
          cursor = closing + 3;
        }

        if (start + limits.line >= line.length) break;
      }
    }
  }

  finish(): void {
    const sensitive = ["credentials", "private-store", "environment"]
      .map(id => this.first.get(id)).find(Boolean);
    const outbound = ["send", "webhook", "request"]
      .map(id => this.first.get(id)).find(Boolean);

    if (!sensitive || !outbound) return;

    this.add({
      id: "possible-exfiltration",
      category: network,
      penalty: 10,
      cap: 10,
      file: outbound.file,
      line: outbound.line,
      message: "Sensitive access and outbound communication coexist; possible exfiltration"
    });
    this.add({
      id: "exposed-data",
      category: data,
      penalty: 10,
      cap: 10,
      file: sensitive.file,
      line: sensitive.line,
      message: "Sensitive data may be exposed to an outbound request"
    });
  }
}
