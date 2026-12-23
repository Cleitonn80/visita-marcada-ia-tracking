#!/usr/bin/env node
// Verificação de segurança do repositório.
// Roda no CI e pode rodar local: npm run verify
// Falha se encontrar padrão de segredo, .dev.vars commitado ou token na página.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const problems = [];
const warnings = [];

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (["node_modules", ".wrangler", ".git", "dist", "coverage"].includes(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) walk(path, files);
    else files.push(path);
  }
  return files;
}

const secretPatterns = [
  { name: "token Meta (EAA...)", regex: /EAA[A-Za-z0-9]{30,}/ },
  { name: "chave privada", regex: /-----BEGIN (RSA |EC )?PRIVATE KEY-----/ },
  { name: "token GitHub", regex: /gh[pousr]_[A-Za-z0-9]{30,}/ },
  { name: "atribuição de secret com valor", regex: /(META_CAPI_ACCESS_TOKEN|KIWIFY_WEBHOOK_TOKEN|HOTMART_HOTTOK|EDUZZ_WEBHOOK_SECRET|SESSION_SECRET|ADMIN_PASSWORD|GA4_API_SECRET)\s*[:=]\s*["'][^"']{8,}["']/ },
];

for (const file of walk(".")) {
  if (file.endsWith("package-lock.json")) continue;
  const normalizedFile = file.replaceAll("\\", "/");
  let content;
  try {
    content = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  for (const pattern of secretPatterns) {
    // Fixtures de teste usam valores falsos de propósito; os demais padrões
    // (token real, chave privada) continuam valendo também nos testes.
    if (normalizedFile.startsWith("tests/") && pattern.name.startsWith("atribuição")) continue;
    if (pattern.regex.test(content)) problems.push(`${file}: possível ${pattern.name} no código`);
  }
  if (file.startsWith("public/") && /access_token|META_CAPI_ACCESS_TOKEN|KIWIFY_WEBHOOK_TOKEN|HOTMART_HOTTOK|EDUZZ_WEBHOOK_SECRET/.test(content)) {
    problems.push(`${file}: referência a token em arquivo público da página`);
  }
}

if (existsSync(".dev.vars")) {
  warnings.push(".dev.vars existe localmente (ok para dev, mas NUNCA commite). Confira o .gitignore.");
}
const gitignore = existsSync(".gitignore") ? readFileSync(".gitignore", "utf8") : "";
if (!gitignore.includes(".dev.vars")) problems.push(".gitignore não ignora .dev.vars");

const wrangler = existsSync("wrangler.jsonc") ? readFileSync("wrangler.jsonc", "utf8") : "";
if (wrangler.includes("REPLACE_AFTER_D1_CREATE")) {
  warnings.push("wrangler.jsonc ainda tem REPLACE_AFTER_D1_CREATE: crie o D1 e preencha o database_id (veja o README).");
}
if (wrangler.includes('"META_PIXEL_ID": "000000000000000"')) {
  warnings.push("Pixel ainda é o de exemplo: edite META_PIXEL_ID no wrangler.jsonc e pixelId no public/config.js.");
}

for (const warning of warnings) console.log(`⚠ ${warning}`);
if (problems.length) {
  console.error("\n✗ Problemas de segurança encontrados:");
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log("✓ Verificação de segurança aprovada: nenhum segredo encontrado no repositório.");
