/**
 * Every field and validation rule a request can fail on, compared with the
 * texts in Frontend/src/errors.ts (ch.78). Reads the decorators of the built
 * Backend (run `npm run build` first); it starts no server and opens no database.
 *
 *   node scripts/validation-text-audit.js [output.json]
 */
require('reflect-metadata');
const fs = require('fs');
const path = require('path');
const { getMetadataStorage } = require('class-validator');

const dist = path.join(__dirname, '..', 'dist');
const dtoFiles = [];
(function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith('.dto.js')) dtoFiles.push(full);
  }
})(dist);
if (dtoFiles.length === 0) throw new Error('No *.dto.js in dist; run npm run build first.');
dtoFiles.forEach((file) => require(file));

const fields = new Set();
const rules = new Set(['whitelistValidation']); // added by the ValidationPipe, not by a decorator
const storage = getMetadataStorage();
for (const list of storage.validationMetadatas.values()) {
  for (const m of list) {
    fields.add(m.propertyName);
    // @IsOptional (conditionalValidation) decides whether to check; it never fails.
    if (m.type === 'conditionalValidation') continue;
    if (m.type === 'customValidation') {
      if (!m.name) throw new Error(`Unnamed rule on ${m.propertyName}`);
      rules.add(m.name);
    } else rules.add(m.type);
  }
}

const source = fs.readFileSync(path.join(__dirname, '..', '..', 'Frontend', 'src', 'errors.ts'), 'utf8');
function keysOf(name) {
  const body = new RegExp(`const ${name}[^=]*= \\{([\\s\\S]*?)\\n\\};`).exec(source);
  if (!body) throw new Error(`${name} not found in errors.ts`);
  return new Set([...body[1].matchAll(/(?:^|[{,]\s*|\n\s*)([A-Za-z0-9_]+):\s*['"]/g)].map((m) => m[1]));
}
const fieldTexts = keysOf('FIELD_TEXT');
const ruleTexts = keysOf('RULE_TEXT');

const result = {
  dtoFiles: dtoFiles.length,
  fields: [...fields].sort(),
  rules: [...rules].sort(),
  fieldsWithoutText: [...fields].filter((f) => !fieldTexts.has(f)).sort(),
  rulesWithoutText: [...rules].filter((r) => !ruleTexts.has(r)).sort(),
  ruleTextsNeverUsed: [...ruleTexts].filter((r) => !rules.has(r)).sort(),
};
console.log(JSON.stringify(result, null, 1));
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(result, null, 1));
process.exitCode = result.fieldsWithoutText.length || result.rulesWithoutText.length ? 1 : 0;
