import { copyFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const target = new URL('../public/measurement-ocr/runtime/', import.meta.url)
mkdirSync(target, { recursive: true })
copyFileSync(join(dirname(require.resolve('tesseract.js/package.json')), 'dist/worker.min.js'), new URL('worker.min.js', target))
copyFileSync(join(dirname(require.resolve('tesseract.js-core/package.json')), 'tesseract-core-lstm.wasm.js'), new URL('core.wasm.js', target))
copyFileSync(join(dirname(require.resolve('tesseract.js/package.json')), 'LICENSE.md'), new URL('LICENSE-tesseract-js.txt', target))
copyFileSync(join(dirname(require.resolve('tesseract.js-core/package.json')), 'LICENSE'), new URL('LICENSE-tesseract-core.txt', target))
console.log('Prepared same-origin measurement OCR runtime')
