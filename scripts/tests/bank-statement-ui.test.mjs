import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
test('Excel upload requires preview and warns against automatic cashflow classification', () => {
  const module = { exports: {} }
  const source = readFileSync('src/components/BankStatementImport.tsx', 'utf8')
  new Function('require', 'module', 'exports', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText)(require, module, module.exports)
  const React = require('react')
  const html = require('react-dom/server').renderToStaticMarkup(React.createElement(module.exports.default, { onImported() {} }))
  assert.match(html, /Preview Excel statement/)
  assert.match(html, /Nothing is written until you confirm/)
  assert.match(html, /accept="\.xlsx"/)
  assert.match(source, /!!preview.conflicts.length/)
  assert.match(source, /previewToken/)
  assert.match(readFileSync('src/components/Finance.tsx', 'utf8'), /isUnreviewedBankEvidence\(t\)\) continue/g)
  assert.match(readFileSync('src/components/OctoberReconciliation.tsx', 'utf8'), /BankStatementImport onImported/)
})
