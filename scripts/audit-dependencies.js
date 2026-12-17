const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const semver = require('semver');

const root = path.resolve(__dirname, '..');

function collectFindings(all, production, packages) {
  if (!all?.vulnerabilities || !production?.vulnerabilities) throw new Error('Invalid npm audit report');
  const findings = new Map();
  for (const [name, vulnerability] of Object.entries(all.vulnerabilities)) {
    const productionNodes = new Set(production.vulnerabilities[name]?.nodes || []);
    for (const advisory of vulnerability.via.filter((item) => typeof item === 'object' && item !== null)) {
      if (!advisory.source || !advisory.url || !semver.validRange(advisory.range, { loose: true })) {
        throw new Error(`Invalid advisory for ${name}`);
      }
      let matched = false;
      for (const node of vulnerability.nodes) {
        const version = packages[node]?.version;
        if (!semver.valid(version)) throw new Error(`Missing lockfile version for ${node}`);
        if (!semver.satisfies(version, advisory.range, { loose: true, includePrerelease: true })) continue;
        matched = true;
        const finding = {
          name, source: advisory.source, url: advisory.url, range: advisory.range,
          severity: advisory.severity, path: node, version,
          scope: productionNodes.has(node) ? 'production' : 'development',
        };
        findings.set(JSON.stringify(finding), finding);
      }
      if (!matched) throw new Error(`No matching lockfile instance for ${name} advisory ${advisory.source}`);
    }
  }
  return [...findings.values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function evaluateFindings(findings, policy, now = new Date()) {
  const problems = [];
  const deadline = Date.parse(`${policy.reviewBy}T23:59:59Z`);
  for (const finding of findings) {
    const label = `${finding.name} ${finding.version} ${finding.url} (${finding.scope}, ${finding.path})`;
    if (finding.severity === 'critical' || (finding.scope === 'production' && finding.severity === 'high')) {
      problems.push(`Unacceptable high/critical: ${label}`);
      continue;
    }
    const entry = policy.packages?.[finding.name];
    const advisory = entry?.advisories?.find((item) => item.source === finding.source
      && item.url === finding.url && item.range === finding.range && item.severity === finding.severity);
    const reviewed = advisory?.instances?.some((item) => item.path === finding.path
      && item.version === finding.version && item.scope === finding.scope);
    if (!reviewed || !entry.reason || !entry.mitigation) problems.push(`Unreviewed: ${label}`);
    else if (!Number.isFinite(deadline) || now.getTime() > deadline) problems.push(`Expired review: ${label}`);
  }
  return problems;
}

function readAudit(omitDev) {
  const npmCli = process.env.npm_execpath;
  if (!npmCli) throw new Error('Run this check with npm run security:audit');
  const args = [npmCli, 'audit', '--package-lock-only', '--json', '--no-fund', omitDev ? '--omit=dev' : '--include=dev'];
  const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 180000, maxBuffer: 32 * 1024 * 1024 });
  if (result.error || ![0, 1].includes(result.status)) throw new Error('npm audit failed or timed out');
  let report;
  try { report = JSON.parse(result.stdout); } catch { throw new Error('npm audit returned invalid JSON'); }
  if (!report.metadata?.vulnerabilities || report.error) throw new Error('npm audit could not reach the advisory registry');
  return report;
}

function main() {
  const all = readAudit(false);
  const production = readAudit(true);
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const findings = collectFindings(all, production, lock.packages);
  if (process.argv.includes('--inventory')) {
    console.log(JSON.stringify(findings, null, 2));
    return;
  }
  const policy = JSON.parse(fs.readFileSync(path.join(root, 'security', 'dependency-exceptions.json'), 'utf8'));
  const problems = evaluateFindings(findings, policy);
  console.log(`npm audit totals ${JSON.stringify(all.metadata.vulnerabilities)}; production ${JSON.stringify(production.metadata.vulnerabilities)}`);
  const advisories = new Map(findings.map((f) => [`${f.name}:${f.source}:${f.scope}`, f]));
  for (const f of advisories.values()) console.log(`${f.severity} ${f.name} ${f.scope} ${f.url}`);
  if (problems.length) {
    for (const problem of problems) console.error(problem);
    process.exitCode = 1;
  } else {
    console.log(findings.length === 0 ? 'No known vulnerabilities in the dependency lockfile.'
      : `All ${findings.length} affected package instances have current reviewed exceptions.`);
  }
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { collectFindings, evaluateFindings };
